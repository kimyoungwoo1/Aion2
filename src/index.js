import { getCustomHomeworkData, customHomeworkApi } from "./homework-custom-api.js";
import { lookupOfficialCharacter, OfficialAionLookupError } from "./aion-api.js";
import { handleAdminApi, adminAuthorized } from "./admin-api.js"; // AION2_ADMIN_AUDIT_V1
import { withAudit } from "./audit-log.js";
import { handleInquiriesApi } from "./inquiries-api.js"; // AION2_INQUIRIES_V1
import { handleNotMeterSync, NOTMETER_SYNC_PATH, hasNotMeterPilot } from "./notmeter-pilot-api.js";
import { estimatedOd1, OD1_INPUT_MAX, OD2_INPUT_MAX } from "../public/od-recovery.js";
const encoder = new TextEncoder();
const SESSION_AGE = 7 * 24 * 60 * 60;
const JSON_LIMIT = 8192;

// 한국 서버명 ↔ API 서버 ID (게임 클라이언트 서버명 테이블 기준)
// 이 목록은 데이터베이스에 있는 서버 ID를 바꾸지 않습니다.
// 새 서버가 추가되면 아래 배열에 ID/이름/진영을 추가하세요.
const AION2_SERVERS = Object.freeze([
  // 천족: 1001 ~ 1021
  { id: 1001, name: '시엘', faction: '천족' },
  { id: 1002, name: '네자칸', faction: '천족' },
  { id: 1003, name: '바이젤', faction: '천족' },
  { id: 1004, name: '카이시넬', faction: '천족' },
  { id: 1005, name: '유스티엘', faction: '천족' },
  { id: 1006, name: '아리엘', faction: '천족' },
  { id: 1007, name: '프레기온', faction: '천족' },
  { id: 1008, name: '메스람타에다', faction: '천족' },
  { id: 1009, name: '히타니에', faction: '천족' },
  { id: 1010, name: '나니아', faction: '천족' },
  { id: 1011, name: '타하바타', faction: '천족' },
  { id: 1012, name: '루터스', faction: '천족' },
  { id: 1013, name: '페르노스', faction: '천족' },
  { id: 1014, name: '다미누', faction: '천족' },
  { id: 1015, name: '카사카', faction: '천족' },
  { id: 1016, name: '바카르마', faction: '천족' },
  { id: 1017, name: '챈가룽', faction: '천족' },
  { id: 1018, name: '코치룽', faction: '천족' },
  { id: 1019, name: '이슈타르', faction: '천족' },
  { id: 1020, name: '티아마트', faction: '천족' },
  { id: 1021, name: '포에타', faction: '천족' },
  // 마족: 2001 ~ 2021
  { id: 2001, name: '이스라펠', faction: '마족' },
  { id: 2002, name: '지켈', faction: '마족' },
  { id: 2003, name: '트리니엘', faction: '마족' },
  { id: 2004, name: '루미엘', faction: '마족' },
  { id: 2005, name: '마르쿠탄', faction: '마족' },
  { id: 2006, name: '아스펠', faction: '마족' },
  { id: 2007, name: '에레슈키갈', faction: '마족' },
  { id: 2008, name: '브리트라', faction: '마족' },
  { id: 2009, name: '네몬', faction: '마족' },
  { id: 2010, name: '하달', faction: '마족' },
  { id: 2011, name: '루드라', faction: '마족' },
  { id: 2012, name: '울고른', faction: '마족' },
  { id: 2013, name: '무닌', faction: '마족' },
  { id: 2014, name: '오다르', faction: '마족' },
  { id: 2015, name: '젠카카', faction: '마족' },
  { id: 2016, name: '크로메데', faction: '마족' },
  { id: 2017, name: '콰이링', faction: '마족' },
  { id: 2018, name: '바바룽', faction: '마족' },
  { id: 2019, name: '파프니르', faction: '마족' },
  { id: 2020, name: '인드나흐', faction: '마족' },
  { id: 2021, name: '이스할겐', faction: '마족' }
]);
const AION2_SERVER_IDS = new Set(AION2_SERVERS.map(s => s.id));


function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers
    }
  });
}

function hex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256(text) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return new Uint8Array(hash);
}

async function tokenHash(token) {
  return hex(await sha256(token));
}

async function sameCode(received, configured) {
  const a = await sha256(received);
  const b = await sha256(configured);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

function getCookie(request, key) {
  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${key}=([^;]*)`));
  return match ? match[1] : '';
}

function sessionCookie(request, value, maxAge) {
  const hostname = new URL(request.url).hostname;
  const secure = hostname === 'localhost' || hostname === '127.0.0.1' ? '' : '; Secure';
  return `aion2_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

async function currentUser(request, env) {
  const token = getCookie(request, 'aion2_session');
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  return await env.DB.prepare(
    'SELECT nickname FROM sessions WHERE token_hash = ? AND expires_at > ?'
  ).bind(await tokenHash(token), Math.floor(Date.now() / 1000)).first();
}

async function readJson(request) {
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
    throw new Error('JSON 요청만 허용됩니다.');
  }
  const length = Number(request.headers.get('Content-Length') || 0);
  if (length > JSON_LIMIT) throw new Error('요청 크기 초과');
  const raw = await request.text();
  if (encoder.encode(raw).length > JSON_LIMIT) throw new Error('요청 크기 초과');
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new Error('잘못된 JSON 데이터');
  }
}

function validLabel(value, max = 40) {
  return typeof value === 'string' && value.trim().length >= 1 &&
    value.trim().length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}

function parseCharacterInput(body) {
  const characterName = typeof body.characterName === 'string' ? body.characterName.trim() : '';
  const serverId = Number(body.serverId);
  if (!validLabel(characterName, 30) || !Number.isSafeInteger(serverId) ||
      !AION2_SERVER_IDS.has(serverId)) return null;
  return { characterName, serverId };
}

class LookupError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

// 기존 API 엔드포인트/DB 구조는 유지하고 조회 구현만 공식 API 직접 호출로 교체합니다.
async function lookupCharacter(_env, characterName, serverId) {
  try {
    return await lookupOfficialCharacter(characterName, serverId);
  } catch (error) {
    if (error instanceof OfficialAionLookupError) {
      throw new LookupError(error.message, error.status);
    }
    console.error('Official character lookup unexpected error:', error?.message);
    throw new LookupError('공식 캐릭터 조회 중 오류가 발생했습니다.');
  }
}


// 성역별 고정 참여 명단과 주차별 가능 여부는 서로 분리한다.
// 4·3성역의 같은 닉네임은 동일한 주차의 한 일정 레코드를 읽으므로, 다른 성역에서 다시 저장할 필요가 없다.
// 2성역은 독립적이다. 일정 비고는 4·3성역에서 공통 저장하고, 캐릭터별 파티 비고는 성역별로 보관한다.
const SANCTUARIES = new Set(['4', '3', '2']);
const STATUS_VALUES = new Set(['', 'yes', 'am', 'pm', 'no']); // 'no'는 기존 저장 데이터 호환용
const MARK_VALUES = new Set(['','1','2','3','4','5','star','skull','moon']);
const EMPTY_WEEK = JSON.stringify(Array(7).fill(''));
function validWednesday(value) {
  if (typeof value !== 'string' || !/^20[2-3]\d-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && date.getUTCDay() === 3;
}
function formatSanctuaryRow(row) {
  let statuses;
  try { statuses = JSON.parse(row.statuses); }
  catch { statuses = []; }
  if (!Array.isArray(statuses) || statuses.length !== 7) statuses = Array(7).fill('');
  return {
    nickname: row.nickname,
    statuses: statuses.map(s => STATUS_VALUES.has(s) ? s : ''),
    note: row.note || '',
    updatedBy: row.updated_by || '',
    updatedAt: row.updated_at || 0
  };
}

async function sanctuaryMember(env, sanctuary, nickname) {
  return env.DB.prepare('SELECT nickname FROM sanctuary_members WHERE sanctuary = ? AND nickname = ?')
    .bind(sanctuary, nickname).first();
}

// 한국시간 수요일 05:00을 기준으로 새로운 주를 시작합니다.
// UTC+4로 날짜를 계산하면 수요일 00:00~04:59 KST에는 지난 주를 유지합니다.
// AION2_SANCTUARY_MONDAY_RESET_KEEP_WED_TUE_V2
// Sanctuary's stored key is still a Wednesday (seven columns: Wed..Tue),
// but it switches at Monday 00:00 KST instead of Wednesday 05:00.
// Mon/Tue point at the upcoming Wednesday, so Wednesday itself does NOT reset again.
function currentSanctuaryWeekStart(timestamp = Date.now()) {
  const korea = new Date(timestamp + 9 * 60 * 60 * 1000);
  const daysSinceMonday = (korea.getUTCDay() + 6) % 7;
  korea.setUTCDate(korea.getUTCDate() - daysSinceMonday + 2);
  return korea.toISOString().slice(0, 10);
}

function currentWeekStart(timestamp = Date.now()) {
  const korea = new Date(timestamp + 4 * 60 * 60 * 1000);
  const utcDay = korea.getUTCDay();
  korea.setUTCDate(korea.getUTCDate() - (utcDay + 4) % 7);
  return korea.toISOString().slice(0, 10);
}

// 어비스회랑은 수요일/토요일 오후 9시(KST)에만 초기화한다.
// KST 21:00은 UTC 12:00이므로 UTC 시간에서 12시간을 뺀 날짜로
// 마지막 수요일 또는 토요일의 리셋 기간 식별자(yyyy-mm-dd)를 계산한다.
function abyssResetPeriod(timestamp = Date.now()) {
  const effective = new Date(timestamp - 12 * 60 * 60 * 1000);
  const day = effective.getUTCDay();
  const back = [1, 2, 3, 0, 1, 2, 0][day];
  effective.setUTCDate(effective.getUTCDate() - back);
  return effective.toISOString().slice(0, 10);
}

// 조회/저장에서도 이전 기간 데이터를 정리해 Cron 지연 중에도 정확히 초기화한다.
// 고정 명단, 캐릭터, 포스 및 파티 편성은 삭제하지 않는다.
async function cleanOldWeeklyData(env, week = currentWeekStart(), abyssPeriod = abyssResetPeriod(), sanctuaryWeek = currentSanctuaryWeekStart()) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sanctuary_shared_availability WHERE week_start < ?').bind(sanctuaryWeek),
    env.DB.prepare('DELETE FROM sanctuary_shared_schedule_notes WHERE week_start < ?').bind(sanctuaryWeek),
    env.DB.prepare('DELETE FROM sanctuary_schedules WHERE week_start < ?').bind(sanctuaryWeek),
    env.DB.prepare("DELETE FROM homework_progress WHERE task_key <> 'abyss' AND week_start < ?").bind(week),
    env.DB.prepare("DELETE FROM homework_progress WHERE task_key = 'abyss' AND week_start <> ?").bind(abyssPeriod),
    env.DB.prepare("DELETE FROM homework_custom_count_progress WHERE week_start <> ?").bind(week)
  ]);
}

// 전 캐릭터 전투력 갱신: 06:00/18:00 KST에 시작하며, 5분마다 이어서 처리합니다.
// Cloudflare Free 플랜의 50개 외부 subrequest 제한을 위해 한 번에 18명(공식 API 검색+상세 = 36요청)만 조회합니다.
const POWER_REFRESH_CRON = '*/5 9,21 * * *'; // UTC 09:00=18:00 KST, UTC 21:00=익일 06:00 KST
const POWER_REFRESH_BATCH_SIZE = 18;
const POWER_REFRESH_CONCURRENCY = 3;

function powerRefreshSlot(scheduledTime) {
  const when = new Date(scheduledTime);
  if (![9, 21].includes(when.getUTCHours())) return null;
  const koreaDate = new Date(scheduledTime + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return `${koreaDate}-${when.getUTCHours() === 9 ? '18' : '06'}`;
}

async function recentPowerRefresh(env) {
  const [last, active] = await Promise.all([
    env.DB.prepare(`SELECT slot,finished_at,total_count,success_count,failed_count,status
      FROM character_power_refresh_runs WHERE status IN ('complete','partial')
      ORDER BY finished_at DESC LIMIT 1`).first(),
    env.DB.prepare(`SELECT slot,started_at,total_count,success_count,failed_count,status
      FROM character_power_refresh_runs WHERE status='running'
      ORDER BY started_at DESC LIMIT 1`).first()
  ]);
  return { last: last || null, active: active || null };
}

// 하나의 slot에 대해 실행 중인 상태를 D1에 유지하여 재호출/재시작시 중복 수행하지 않습니다.
export async function refreshAllCharactersOnSchedule(env, scheduledTime) {
  const slot = powerRefreshSlot(scheduledTime);
  if (!slot) return { skipped: true };
  const now = Math.floor(Date.now() / 1000);
  let run = await env.DB.prepare(`SELECT * FROM character_power_refresh_runs WHERE slot=?`).bind(slot).first();
  if (!run) {
    const summary = await env.DB.prepare('SELECT COUNT(*) AS total,COALESCE(MAX(id),0) AS max_id FROM characters').first();
    await env.DB.prepare(`INSERT OR IGNORE INTO character_power_refresh_runs
      (slot,started_at,finished_at,total_count,max_character_id,last_character_id,success_count,failed_count,status)
      VALUES(?,?,NULL,?,?,0,0,0,'running')`)
      .bind(slot, now, Number(summary?.total||0), Number(summary?.max_id||0)).run();
    run = await env.DB.prepare('SELECT * FROM character_power_refresh_runs WHERE slot=?').bind(slot).first();
  }
  if (run.status !== 'running') return { slot, status: run.status, alreadyCompleted: true };

  const rows = await env.DB.prepare(`SELECT id,character_name,server_id FROM characters
    WHERE id > ? AND id <= ? ORDER BY id LIMIT ?`)
    .bind(run.last_character_id,run.max_character_id,POWER_REFRESH_BATCH_SIZE).all();
  const batch = rows.results || [];
  let success = 0, failed = 0;
  // 최대 3개의 캐릭터를 병렬 조회해 공식 API 요청 폭주를 방지합니다.
  for (let i = 0; i < batch.length; i += POWER_REFRESH_CONCURRENCY) {
    const slice = batch.slice(i, i + POWER_REFRESH_CONCURRENCY);
    await Promise.all(slice.map(async character => {
      try {
        const info = await lookupCharacter(env, character.character_name, Number(character.server_id));
        const syncedAt = Math.floor(Date.now() / 1000);
        await env.DB.prepare(`UPDATE characters SET class_name=?,item_level=?,naddol_k=?,synced_at=? WHERE id=?`)
          .bind(info.className,info.itemLevel,info.naddolK,syncedAt,character.id).run();
        success++;
      } catch (err) {
        failed++;
        console.warn(`Automatic character refresh failed [${slot}] id=${character.id}: ${err?.message || err}`);
        // 실패해도 기존 캐릭터의 저장값과 개별 갱신 시각을 보존합니다.
      }
    }));
  }
  const cursor = batch.length ? batch[batch.length - 1].id : run.last_character_id;
  // 삭제된 캐릭터 때문에 전체 건수가 달라져도 마지막 ID까지 탐색하면 종료합니다.
  const remaining = await env.DB.prepare(`SELECT id FROM characters
    WHERE id>? AND id<=? ORDER BY id LIMIT 1`).bind(cursor,run.max_character_id).first();
  const done = !remaining;
  const status = done ? (Number(run.failed_count)+failed > 0 ? 'partial' : 'complete') : 'running';
  const finishedAt = done ? Math.floor(Date.now() / 1000) : null;
  await env.DB.prepare(`UPDATE character_power_refresh_runs
    SET last_character_id=?,success_count=success_count+?,failed_count=failed_count+?,
        status=?,finished_at=? WHERE slot=? AND status='running'`)
    .bind(cursor,success,failed,status,finishedAt,slot).run();
  console.log(`Character refresh [${slot}] status=${status} cursor=${cursor} success=${success} failed=${failed}`);
  return { slot,status,success,failed,finishedAt };
}

const HOMEWORK_TASKS = Object.freeze([
  { key: 'abyss', label: '어비스회랑' },
  { key: 'awakening', label: '각성전' },
  { key: 'rudra', label: '루드라' },
  { key: 'invasion', label: '침식' },
  { key: 'muspel', label: '무스펠' },
  { key: 'deltras', label: '델트라스' },
  { key: 'trial', label: '시련' },
  { key: 'craft', label: '\uC624\uB4DC\uAD6C\uB9E4&\uC81C\uC791' }
]);
const HOMEWORK_KEYS = new Set(HOMEWORK_TASKS.map(x => x.key));
function odResponse(row, now) {
  const currentOd1 = estimatedOd1(row?.od1,row?.od1_updated_at,row?.od1_membership ?? 0,now);
  return json({success:true,persistent:true,
    od1:currentOd1,od1Base:row?.od1 ?? null,
    od1UpdatedAt:row?.od1_updated_at ?? null,od1Membership:row?.od1_membership ?? 0,
    od2:row?.od2 ?? null,odTotal:(currentOd1||0)+(row?.od2||0)});
}

// 현재 로그인 세션의 닉네임만 사용한다. 클라이언트가 보내는 닉네임은 신뢰하지 않는다.
// 주의: 공용 접속 코드 로그인은 닉네임 자체의 소유권을 증명하지 못한다.
async function homeworkApi(request, env, path, user, now, readOnly = false) {
  // A test request must never reach any production homework mutation.
  if (readOnly && (request.method !== 'GET' || path !== '/api/homework')) return json({error:'읽기 전용 테스트입니다.'},405);
  // AION2_HOMEWORK_CUSTOM_COLUMNS_V1: separate owner-scoped persistent tasks.
  if (path === '/api/homework/custom-task' ||
      path === '/api/homework/custom-progress' ||
      path === '/api/homework/custom-count' ||
      path === '/api/homework/task-order') {
    return customHomeworkApi(request,env,path,user.nickname,now,currentWeekStart());
  }

  const method = request.method;
  const nickname = user.nickname;

  if (method === 'GET' && path === '/api/homework') {
    const week = currentWeekStart();
    const abyssPeriod = abyssResetPeriod();
    if (!readOnly) await cleanOldWeeklyData(env, week, abyssPeriod);
    const rows = await env.DB.prepare(`
      SELECT c.id,c.character_name,c.server_id,c.class_name,c.item_level,c.naddol_k,
             od.od1,od.od2,od.od1_updated_at,od.od1_membership,clr.color AS row_color,h.task_key
      FROM characters c
      LEFT JOIN homework_od_balances od ON od.character_id=c.id
      LEFT JOIN homework_character_row_colors clr ON clr.character_id=c.id
      LEFT JOIN homework_progress h ON h.character_id=c.id AND h.completed=1
        AND ((h.task_key='abyss' AND h.week_start=?)
          OR (h.task_key<>'abyss' AND h.week_start=?))
      WHERE c.owner_name = ?
      ORDER BY c.character_name COLLATE NOCASE,h.task_key
      LIMIT 2000
    `).bind(abyssPeriod,week,nickname).all();
    const characters = [];
    const byId = new Map();
    for (const row of rows.results) {
      if (!byId.has(row.id)) {
        const character = {id:row.id,name:row.character_name,serverId:row.server_id,
          className:row.class_name,itemLevel:row.item_level,naddolK:row.naddol_k,
          od1:estimatedOd1(row.od1,row.od1_updated_at,row.od1_membership ?? 0,now),
          od1Base:row.od1,od1UpdatedAt:row.od1_updated_at,od1Membership:row.od1_membership ?? 0,
          od2:row.od2,rowColor:row.row_color || '',completed:[]};
        byId.set(row.id,character);
        characters.push(character);
      }
      if (row.task_key && HOMEWORK_KEYS.has(row.task_key)) byId.get(row.id).completed.push(row.task_key);
    }
    // 숙제와 별개로 보관하는 닉네임별 수동 정렬. 주간 초기화에 포함하지 않는다.
    const storedOrder = await env.DB.prepare(
      'SELECT character_ids FROM homework_character_order WHERE owner_name=?'
    ).bind(nickname).first();
    let order = [];
    if (storedOrder) {
      try {
        const parsed = JSON.parse(storedOrder.character_ids);
        if (Array.isArray(parsed)) order = parsed.filter(Number.isSafeInteger);
      } catch { /* 예전 잘못된 순서 데이터가 있으면 자동 정렬로 대체 */ }
    }
    const custom = await getCustomHomeworkData(env,nickname,characters,week,now,readOnly);
    return json({weekStart:week,tasks:HOMEWORK_TASKS,characters,order,...custom});
  }

  if (method === 'POST' && path === '/api/homework/row-color') {
    const body = await readJson(request);
    const characterId = body.characterId, color = body.color;
    if (!Number.isSafeInteger(characterId) || characterId < 1 ||
        typeof color !== 'string' || (color !== '' && !/^#[0-9a-fA-F]{6}$/.test(color))) {
      return json({error:'캐릭터 또는 색상이 올바르지 않습니다.'},400);
    }
    const owned = await env.DB.prepare('SELECT id FROM characters WHERE id=? AND owner_name=?')
      .bind(characterId,nickname).first();
    if (!owned) return json({error:'해당 캐릭터를 수정할 수 없습니다.'},403);
    if (color) {
      await env.DB.prepare(`INSERT INTO homework_character_row_colors(character_id,color,updated_at)
        VALUES(?,?,?) ON CONFLICT(character_id)
        DO UPDATE SET color=excluded.color,updated_at=excluded.updated_at`)
        .bind(characterId,color.toLowerCase(),now).run();
    } else {
      await env.DB.prepare('DELETE FROM homework_character_row_colors WHERE character_id=?')
        .bind(characterId).run();
    }
    return json({success:true,color:color.toLowerCase()});
  }

  // AION2_HOMEWORK_MANUAL_RESET_V1: completed tasks only; other data is untouched.
  if (method === 'POST' && path === '/api/homework/reset') {
    const body = await readJson(request);
    if (body.confirm !== true) {
      return json({error:'초기화 확인이 필요합니다.'},400);
    }
    // The nickname is obtained from the authenticated server-side session.
    // Do not accept user-supplied nicknames or character IDs for bulk reset.
    const week = currentWeekStart();
    const abyssPeriod = abyssResetPeriod();
    const results = await env.DB.batch([
      env.DB.prepare(`DELETE FROM homework_progress
        WHERE character_id IN (SELECT id FROM characters WHERE owner_name = ?)
          AND ((task_key = 'abyss' AND week_start = ?)
            OR (task_key <> 'abyss' AND week_start = ?))`).bind(nickname, abyssPeriod, week),
      env.DB.prepare(`DELETE FROM homework_custom_progress
        WHERE character_id IN (SELECT id FROM characters WHERE owner_name = ?)
          AND task_id IN (SELECT id FROM homework_custom_tasks WHERE owner_name = ?)`).bind(nickname,nickname),
      // Daily dungeon is a toggle now; its completion rows were cleared above.
      // Refill counts for nightmare and Shuggo are intentionally preserved.
    ]);
    const resetCount = results.reduce((sum,result) => sum + Number(result.meta?.changes ?? 0),0);
    return json({success:true,weekStart:week,resetCount});
  }

  if (method === 'POST' && path === '/api/homework/order') {
    const body = await readJson(request);
    const ids = body.characterIds;
    if (!Array.isArray(ids) || ids.length > 300 ||
        ids.some(id => !Number.isSafeInteger(id) || id < 1) ||
        new Set(ids).size !== ids.length) {
      return json({error:'캐릭터 정렬 목록이 올바르지 않습니다.'},400);
    }
    // 모든 캐릭터가 현재 로그인 닉네임 소유인지, 빠짐/추가가 없는지 검증한다.
    const ownedRows = await env.DB.prepare(
      'SELECT id FROM characters WHERE owner_name=? ORDER BY id LIMIT 301'
    ).bind(nickname).all();
    const ownedIds = new Set(ownedRows.results.map(row => Number(row.id)));
    if (ownedIds.size !== ids.length || ids.some(id => !ownedIds.has(id))) {
      return json({error:'현재 로그인 닉네임의 캐릭터만 정렬할 수 있습니다. 새로고침 후 다시 시도해 주세요.'},403);
    }
    await env.DB.prepare(`INSERT INTO homework_character_order(owner_name,character_ids,updated_at)
      VALUES(?,?,?) ON CONFLICT(owner_name)
      DO UPDATE SET character_ids=excluded.character_ids,updated_at=excluded.updated_at`)
      .bind(nickname,JSON.stringify(ids),now).run();
    return json({success:true,characterIds:ids});
  }

  if (method === 'POST' && path === '/api/homework/od/membership') {
    const body = await readJson(request);
    const characterId = Number(body.characterId);
    const membership = body.membership;
    if (!Number.isSafeInteger(characterId) || characterId < 1 ||
        ![0,1].includes(membership)) {
      return json({error:'멤버십 설정을 확인해 주세요.'},400);
    }
    const owner = await env.DB.prepare('SELECT id FROM characters WHERE id=? AND owner_name=?')
      .bind(characterId,nickname).first();
    if (!owner) return json({error:'현재 로그인 닉네임의 캐릭터만 수정할 수 있습니다.'},403);
    const previous = await env.DB.prepare(
      'SELECT od1,od1_updated_at,od1_membership FROM homework_od_balances WHERE character_id=?'
    ).bind(characterId).first();
    // Accrue any recovery under the previous subscription before starting the new rate.
    const current = previous ? estimatedOd1(previous.od1,previous.od1_updated_at,previous.od1_membership ?? 0,now) : null;
    const newBaseline = (current === null || membership === null) ? null : now;
    await env.DB.prepare(`INSERT INTO homework_od_balances
      (character_id,od1,od1_updated_at,od1_membership,updated_at)
      VALUES(?,?,?,?,?)
      ON CONFLICT(character_id) DO UPDATE SET
      od1=excluded.od1,od1_updated_at=excluded.od1_updated_at,
      od1_membership=excluded.od1_membership,updated_at=excluded.updated_at`)
      .bind(characterId,current,newBaseline,membership,now).run();
    const updated = await env.DB.prepare(
      'SELECT od1,od2,od1_updated_at,od1_membership FROM homework_od_balances WHERE character_id=?'
    ).bind(characterId).first();
    return odResponse(updated,now);
  }

  if (method === 'POST' && path === '/api/homework/od') {
    const body = await readJson(request);
    const characterId = Number(body.characterId);
    const field = body.field;
    const value = body.value;
    if (!Number.isSafeInteger(characterId) || characterId < 1 ||
        !['od1','od2'].includes(field) ||
        (value !== null && (!Number.isSafeInteger(value) || value < 0))) {
      return json({error:'오드 수량은 0 이상의 정수로 입력해 주세요.'},400);
    }
    const maxValue = field === 'od1' ? OD1_INPUT_MAX : OD2_INPUT_MAX;
    if (value !== null && value > maxValue) {
      return json({error:`${field === 'od1' ? '오드1' : '오드2'}은(는) 최대 ${maxValue.toLocaleString('ko-KR')}까지만 입력할 수 있습니다.`},400);
    }
    const owner = await env.DB.prepare('SELECT id FROM characters WHERE id=? AND owner_name=?')
      .bind(characterId,nickname).first();
    if (!owner) return json({error:'현재 로그인 닉네임의 캐릭터만 수정할 수 있습니다.'},403);
    if (field === 'od1') {
      // Manual input is a fresh snapshot, so old recovery must not be replayed.
      await env.DB.prepare(`INSERT INTO homework_od_balances(character_id,od1,od1_updated_at,od1_membership,updated_at)
        VALUES(?,?,?,0,?) ON CONFLICT(character_id) DO UPDATE SET
          od1=excluded.od1,od1_updated_at=excluded.od1_updated_at,
          od1_membership=COALESCE(homework_od_balances.od1_membership,0),updated_at=excluded.updated_at`)
        .bind(characterId,value,value === null ? null : now,now).run();
    } else {
      // Recharge od2 is manual-only, and editing it never resets od1's recovery timer.
      await env.DB.prepare(`INSERT INTO homework_od_balances(character_id,od2,updated_at)
        VALUES(?,?,?) ON CONFLICT(character_id) DO UPDATE SET
          od2=excluded.od2,updated_at=excluded.updated_at`)
        .bind(characterId,value,now).run();
    }
    const updated = await env.DB.prepare(
      'SELECT od1,od2,od1_updated_at,od1_membership FROM homework_od_balances WHERE character_id=?'
    ).bind(characterId).first();
    return odResponse(updated,now);
  }

  if (method === 'POST' && path === '/api/homework') {
    const body = await readJson(request);
    const characterId = Number(body.characterId);
    if (!Number.isSafeInteger(characterId) || characterId <= 0 || !HOMEWORK_KEYS.has(body.taskKey) ||
        typeof body.completed !== 'boolean') return json({error:'숙제 입력 값을 확인하세요.'},400);
    const week = currentWeekStart();
    const abyssPeriod = abyssResetPeriod();
    await cleanOldWeeklyData(env, week, abyssPeriod);
    const recordWeek = body.taskKey === 'abyss' ? abyssPeriod : week;
    // 서버 측 소유자 검증: 남의 characterId로 요청을 조작해도 변경되지 않는다.
    const character = await env.DB.prepare('SELECT id FROM characters WHERE id=? AND owner_name=?')
      .bind(characterId,nickname).first();
    if (!character) return json({error:'현재 로그인 닉네임의 캐릭터만 수정할 수 있습니다.'},403);
    if (body.completed) {
      await env.DB.prepare(`INSERT INTO homework_progress(week_start,character_id,task_key,completed,updated_at)
        SELECT ?,id,?,1,? FROM characters WHERE id=? AND owner_name=?
        ON CONFLICT(week_start,character_id,task_key) DO UPDATE SET completed=1,updated_at=excluded.updated_at`)
        .bind(recordWeek,body.taskKey,now,characterId,nickname).run();
    } else {
      await env.DB.prepare(`DELETE FROM homework_progress WHERE week_start=? AND character_id=?
          AND task_key=? AND EXISTS(SELECT 1 FROM characters WHERE id=? AND owner_name=?)`)
        .bind(recordWeek,characterId,body.taskKey,characterId,nickname).run();
    }
    return json({success:true,weekStart:week});
  }

  return json({error:'지원하지 않는 숙제 API입니다.'},404);
}

async function api(request, env, path) {
  const method = request.method;
  const now = Math.floor(Date.now() / 1000);

  if (method === 'POST' && path === '/api/login') {
    const body = await readJson(request);
    if (!validLabel(body.nickname, 30) || typeof body.accessCode !== 'string' ||
        body.accessCode.length < 1 || body.accessCode.length > 256) {
      return json({ error: '닉네임과 접속 코드를 확인하세요.' }, 400);
    }
    // 기존 운영 사이트의 짧은 공용 코드도 유지. 보안을 위해 긴 코드 권장.
    if (typeof env.ACCESS_CODE !== 'string' || env.ACCESS_CODE.length < 1) {
      return json({ error: '서버 접속 코드가 설정되지 않았습니다.' }, 503);
    }
    if (!(await sameCode(body.accessCode, env.ACCESS_CODE))) {
      return json({ error: '접속 코드가 올바르지 않습니다.' }, 401);
    }
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    await env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run();
    await env.DB.prepare(
      'INSERT INTO sessions (token_hash, nickname, created_at, expires_at) VALUES (?, ?, ?, ?)'
    ).bind(await tokenHash(token), body.nickname.trim(), now, now + SESSION_AGE).run();
    const response = json({ nickname: body.nickname.trim() }, 200, {
      'Set-Cookie': sessionCookie(request, token, SESSION_AGE)
    });
    return response;
  }

  if (method === 'POST' && path === '/api/logout') {
    const token = getCookie(request, 'aion2_session');
    if (/^[0-9a-f]{64}$/.test(token)) {
      await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
        .bind(await tokenHash(token)).run();
    }
    const response = json({ success: true }, 200, {
      'Set-Cookie': sessionCookie(request, '', 0)
    });
    return response;
  }

  const user = await currentUser(request, env);
  if (!user) return json({ error: '접속 코드 인증이 필요합니다.' }, 401);

  if (method === 'GET' && path === '/api/me') {
    return json({ nickname: user.nickname });
  }

  if (method === 'GET' && path === '/api/servers') {
    return json({ servers: AION2_SERVERS });
  }

  // AION2_COMPACT_EDITABLE_SERVER_MATCHES_V1
  // 21 Korean server matchings are site data, not a code deployment.
  // Existing shared-code login is reused: every authenticated nickname can edit.
  if (path === '/api/content-schedule/matches') {
    if (method === 'GET') {
      const record = await env.DB.prepare(
        'SELECT payload_json,updated_by,updated_at,revision FROM content_schedule_server_matches WHERE id=1'
      ).first();
      return json(record ? {
        config: JSON.parse(record.payload_json), updatedBy: record.updated_by,
        updatedAt: record.updated_at, revision: record.revision
      } : {config:null,revision:0});
    }
    if (method !== 'POST') return json({error:'허용되지 않은 요청입니다.'},405);
    const body = await readJson(request);
    const dateValid = str => {
      if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
      const date = new Date(str + 'T00:00:00Z');
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === str;
    };
    const {startDate,endDate,rows} = body;
    const revision = body.revision;
    if (!dateValid(startDate) || !dateValid(endDate) || startDate > endDate ||
        !Array.isArray(rows) || rows.length !== 21 ||
        !Number.isSafeInteger(revision) || revision < 0) {
      return json({error:'적용 날짜, 21개 서버 매칭 또는 수정 버전을 확인하세요.'},400);
    }
    const seen = new Set();
    const normalized = [];
    for (const item of rows) {
      const num = item && item.number;
      const group = item && item.group;
      const west = item && typeof item.west === 'string' ? item.west.trim() : '';
      const east = item && typeof item.east === 'string' ? item.east.trim() : '';
      if (!Number.isSafeInteger(num) || num < 1 || num > 21 || seen.has(num) ||
          group !== ((num - 1) % 3) + 1 || !validLabel(west,40) || !validLabel(east,40)) {
        return json({error:'매칭 번호는 1~21을 한 번씩, 올바른 그룹과 서부·동부 서버명을 입력하세요.'},400);
      }
      seen.add(num);
      normalized.push({number:num,group,west,east});
    }
    normalized.sort((a,b) => a.number-b.number);
    const config = JSON.stringify({startDate,endDate,rows:normalized});
    const updatedAt = Math.floor(Date.now()/1000);
    const saved = await env.DB.prepare(`
      INSERT INTO content_schedule_server_matches(id,payload_json,updated_by,updated_at,revision)
      VALUES (1,?,?,?,1)
      ON CONFLICT(id) DO UPDATE SET
        payload_json=excluded.payload_json,updated_by=excluded.updated_by,
        updated_at=excluded.updated_at,revision=content_schedule_server_matches.revision+1
      WHERE content_schedule_server_matches.revision=?
    `).bind(config,user.nickname,updatedAt,revision).run();
    if (!saved.meta.changes) return json({error:'다른 사용자가 먼저 수정했습니다. 새로고침 후 다시 수정해 주세요.'},409);
    return json({success:true,config:JSON.parse(config),updatedAt,updatedBy:user.nickname,revision:revision+1});
  }

  if (path === '/api/inquiries' || path.startsWith('/api/inquiries/')) {
    return handleInquiriesApi(request, env, path, user, json, readJson);
  }

  // AION2_ADMIN_AUDIT_V1: gated by a separate admin secret and session cookie.
  if (path === '/api/admin/homework-test') {
    if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD === env.ACCESS_CODE ||
        !hasNotMeterPilot(env,user.nickname) || !(await adminAuthorized(request,env,user))) {
      return json({error:'존재하지 않는 메뉴입니다.'},404);
    }
    if (method !== 'GET') return json({error:'읽기 전용 테스트입니다.'},405);
    return homeworkApi(request,env,'/api/homework',user,now,true);
  }
  if (path.startsWith('/api/admin/')) {
    return handleAdminApi(request, env, path, user, json, readJson);
  }

  if (path.startsWith('/api/homework')) return homeworkApi(request, env, path, user, now);


  // 이번 주 일정을 입력하지 않은 사람도 고정 명단에서 항상 보이게 한다.
  if (path === '/api/sanctuary' && method === 'GET') {
    const url = new URL(request.url);
    const sanctuary = url.searchParams.get('sanctuary');
    const weekStart = url.searchParams.get('weekStart');
    if (!SANCTUARIES.has(sanctuary) || !validWednesday(weekStart) || weekStart !== currentSanctuaryWeekStart()) {
      return json({ error: '성역 또는 주차가 올바르지 않습니다. 이번 주 일정만 관리할 수 있습니다.' }, 400);
    }
    await cleanOldWeeklyData(env);
    let rows;
    if (sanctuary === '4' || sanctuary === '3') {
      // 공통 닉네임은 동일한 shared 레코드를 조회한다.
      rows = await env.DB.prepare(
        'SELECT m.nickname, COALESCE(shared.statuses, ?) AS statuses, ' +
        "COALESCE(shared_note.note, '') AS note, COALESCE(shared.updated_by, shared_note.updated_by, '') AS updated_by, " +
        'COALESCE(shared.updated_at, shared_note.updated_at, 0) AS updated_at ' +
        'FROM sanctuary_members m ' +
        'LEFT JOIN sanctuary_shared_availability shared ' +
        'ON shared.week_start = ? AND shared.nickname = m.nickname ' +
        'LEFT JOIN sanctuary_shared_schedule_notes shared_note ' +
        'ON shared_note.week_start = ? AND shared_note.nickname = m.nickname ' +
        'WHERE m.sanctuary = ? ORDER BY m.nickname COLLATE NOCASE LIMIT 300'
      ).bind(EMPTY_WEEK, weekStart, weekStart, sanctuary).all();
    } else {
      rows = await env.DB.prepare(
        'SELECT m.nickname, COALESCE(local.statuses, ?) AS statuses, ' +
        "COALESCE(local.note, '') AS note, COALESCE(local.updated_by, '') AS updated_by, " +
        'COALESCE(local.updated_at, 0) AS updated_at ' +
        'FROM sanctuary_members m LEFT JOIN sanctuary_schedules local ' +
        'ON local.sanctuary = m.sanctuary AND local.week_start = ? AND local.nickname = m.nickname ' +
        'WHERE m.sanctuary = ? ORDER BY m.nickname COLLATE NOCASE LIMIT 300'
      ).bind(EMPTY_WEEK, weekStart, sanctuary).all();
    }
    return json({
      sanctuary, weekStart,
      entries: rows.results.map(formatSanctuaryRow),
      isMember: rows.results.some(row => row.nickname.toLocaleLowerCase('ko-KR') === user.nickname.toLocaleLowerCase('ko-KR'))
    });
  }

  // 같은 고정 참여 명단을 활용해 성역별 캐릭터 및 파티를 별도로 관리한다.
  // 4/3 일정 동기화와는 무관한 영구 편성 정보이다.
  if (path === '/api/sanctuary/roster' && method === 'GET') {
    const sanctuary = new URL(request.url).searchParams.get('sanctuary');
    if (!SANCTUARIES.has(sanctuary)) return json({ error: '성역을 확인해 주세요.' }, 400);
    // 닉네임은 고정 참여자 자격을 확인할 때만 사용한다.
    // 각 참여자 소유의 모든 캐릭터를 고유 ID로 나누어 파티·징표·비고를 조회한다.
    // 아직 캐릭터를 등록하지 않은 참여자도 한 줄로 남긴다.
    const members = await env.DB.prepare(`
      SELECT m.nickname,
        c.id AS character_id, c.character_name, c.class_name,
        c.item_level, c.naddol_k, c.server_id, c.synced_at,
        p.party_number, p.slot_number,
        COALESCE(cm.marker, '') AS member_marker,
        COALESCE(cn.note, '') AS character_note
      FROM sanctuary_members m
      LEFT JOIN characters c ON c.owner_name = m.nickname COLLATE NOCASE
      LEFT JOIN sanctuary_character_party_slots p
        ON p.sanctuary = m.sanctuary AND p.character_id = c.id
      LEFT JOIN sanctuary_character_markers cm
        ON cm.sanctuary = m.sanctuary AND cm.character_id = c.id
      LEFT JOIN sanctuary_character_notes cn
        ON cn.sanctuary = m.sanctuary AND cn.character_id = c.id
      WHERE m.sanctuary = ?
      ORDER BY m.nickname COLLATE NOCASE,
        c.character_name COLLATE NOCASE, c.server_id, c.id
      LIMIT 3000
    `).bind(sanctuary).all();
    return json({ sanctuary, members: members.results });
  }

  // 파티·징표·비고는 실제 캐릭터 ID별로 개별 저장한다.
  // 같은 참여자의 다른 캐릭터는 읽거나 수정하지 않는다.
  if (path === '/api/sanctuary/roster/assignment' && method === 'POST') {
    const body = await readJson(request);
    const sanctuary = body.sanctuary;
    const nickname = typeof body.nickname === 'string' ? body.nickname.trim() : '';
    const characterId = Number(body.characterId);
    const marker = body.marker;
    const note = typeof body.note === 'string' ? body.note.trim() : null;
    if (!SANCTUARIES.has(sanctuary) || !validLabel(nickname, 30) ||
        !Number.isSafeInteger(characterId) || characterId < 1 ||
        typeof marker !== 'string' || !MARK_VALUES.has(marker) ||
        note === null || note.length > 150 || /[\u0000-\u001f\u007f]/.test(note)) {
      return json({ error: '캐릭터, 징표 또는 비고 값이 올바르지 않습니다.' }, 400);
    }
    // 다른 참여자 또는 캐릭터의 설정을 덮어쓰지 않도록 소유자/고정 명단을 검증.
    const owner = await env.DB.prepare(`
      SELECT c.id, c.character_name
      FROM characters c JOIN sanctuary_members m
        ON m.nickname = c.owner_name COLLATE NOCASE
      WHERE m.sanctuary = ? AND m.nickname = ? AND c.id = ?
    `).bind(sanctuary, nickname, characterId).first();
    if (!owner) return json({ error: '해당 참여자가 소유한 등록 캐릭터가 아닙니다.' }, 403);

    const unassigned = body.partyNumber === null && body.slotNumber === null;
    const partyNumber = Number(body.partyNumber);
    const slotNumber = Number(body.slotNumber);
    if (!unassigned && (!Number.isSafeInteger(partyNumber) || partyNumber < 1 || partyNumber > 8 ||
        !Number.isSafeInteger(slotNumber) || slotNumber < 1 || slotNumber > 5)) {
      return json({ error: '파티 위치는 1~4포스, 각 포스 1~2파티, 1~5번 자리에서 선택해 주세요.' }, 400);
    }
    if (!unassigned) {
      const occupied = await env.DB.prepare(`
        SELECT c.character_name FROM sanctuary_character_party_slots s
        JOIN characters c ON c.id = s.character_id
        WHERE s.sanctuary = ? AND s.party_number = ? AND s.slot_number = ?
          AND s.character_id <> ?
      `).bind(sanctuary, partyNumber, slotNumber, characterId).first();
      if (occupied) return json({ error: `${occupied.character_name} 캐릭터가 이미 배정된 자리입니다.` }, 409);
    }

    const statements = [];
    if (unassigned) {
      statements.push(env.DB.prepare(
        'DELETE FROM sanctuary_character_party_slots WHERE sanctuary = ? AND character_id = ?'
      ).bind(sanctuary, characterId));
    } else {
      statements.push(env.DB.prepare(
        'INSERT INTO sanctuary_character_party_slots(sanctuary,character_id,party_number,slot_number,updated_by,updated_at) ' +
        'VALUES (?,?,?,?,?,?) ON CONFLICT(sanctuary,character_id) DO UPDATE SET ' +
        'party_number=excluded.party_number,slot_number=excluded.slot_number,' +
        'updated_by=excluded.updated_by,updated_at=excluded.updated_at'
      ).bind(sanctuary, characterId, partyNumber, slotNumber, user.nickname, now));
    }
    if (!marker) {
      statements.push(env.DB.prepare(
        'DELETE FROM sanctuary_character_markers WHERE sanctuary = ? AND character_id = ?'
      ).bind(sanctuary, characterId));
    } else {
      statements.push(env.DB.prepare(
        'INSERT INTO sanctuary_character_markers(sanctuary,character_id,marker,updated_by,updated_at) ' +
        'VALUES (?,?,?,?,?) ON CONFLICT(sanctuary,character_id) DO UPDATE SET ' +
        'marker=excluded.marker,updated_by=excluded.updated_by,updated_at=excluded.updated_at'
      ).bind(sanctuary, characterId, marker, user.nickname, now));
    }
    if (!note) {
      statements.push(env.DB.prepare(
        'DELETE FROM sanctuary_character_notes WHERE sanctuary = ? AND character_id = ?'
      ).bind(sanctuary, characterId));
    } else {
      statements.push(env.DB.prepare(
        'INSERT INTO sanctuary_character_notes(sanctuary,character_id,note,updated_by,updated_at) ' +
        'VALUES (?,?,?,?,?) ON CONFLICT(sanctuary,character_id) DO UPDATE SET ' +
        'note=excluded.note,updated_by=excluded.updated_by,updated_at=excluded.updated_at'
      ).bind(sanctuary, characterId, note, user.nickname, now));
    }
    // 3개의 변경은 D1 batch 트랜잭션: 성공하거나 모두 롤백된다.
    await env.DB.batch(statements);
    return json({ success: true });
  }

  // 오래된 화면에서 참여자 닉네임 단위의 저장을 실행하지 못하도록 차단한다.
  if (method === 'POST' && [
    '/api/sanctuary/roster/character',
    '/api/sanctuary/roster/character-note',
    '/api/sanctuary/roster/party',
    '/api/sanctuary/roster/member-marker'
  ].includes(path)) {
    return json({ error: '저장 구조가 캐릭터별로 변경되었습니다. 화면을 새로고침해 주세요.' }, 410);
  }

  // 고정 명단은 주차별 일정과 무관하게 유지된다. 닉네임 여러 개를 한 번에 추가할 수 있다.
  if (path === '/api/sanctuary/members' && method === 'POST') {
    const body = await readJson(request);
    const sanctuary = body.sanctuary;
    if (!SANCTUARIES.has(sanctuary) || !Array.isArray(body.nicknames) ||
        body.nicknames.length < 1 || body.nicknames.length > 100 ||
        !body.nicknames.every(name => validLabel(name, 30))) {
      return json({ error: '성역과 참여자 닉네임을 확인해 주세요.' }, 400);
    }
    const names = [...new Map(body.nicknames.map(name => [name.trim().toLocaleLowerCase('ko-KR'), name.trim()])).values()];
    const existing = await env.DB.prepare(
      'SELECT COUNT(*) AS total FROM sanctuary_members WHERE sanctuary = ?'
    ).bind(sanctuary).first();
    if (existing.total + names.length > 300) {
      return json({ error: '한 성역의 참여자는 최대 300명까지 등록할 수 있습니다.' }, 400);
    }
    await env.DB.batch(names.map(name => env.DB.prepare(
      'INSERT OR IGNORE INTO sanctuary_members (sanctuary, nickname, created_by, created_at) VALUES (?, ?, ?, ?)'
    ).bind(sanctuary, name, user.nickname, now)));
    return json({ success: true, added: names.length });
  }

  if (path === '/api/sanctuary/members' && method === 'DELETE') {
    const body = await readJson(request);
    const sanctuary = body.sanctuary;
    const nickname = typeof body.nickname === 'string' ? body.nickname.trim() : '';
    if (!SANCTUARIES.has(sanctuary) || !validLabel(nickname, 30)) {
      return json({ error: '성역과 참여자 닉네임을 확인해 주세요.' }, 400);
    }
    const results = await env.DB.batch([
      env.DB.prepare('DELETE FROM sanctuary_character_party_slots WHERE sanctuary = ? AND character_id IN (SELECT id FROM characters WHERE owner_name = ? COLLATE NOCASE)').bind(sanctuary, nickname),
      env.DB.prepare('DELETE FROM sanctuary_character_markers WHERE sanctuary = ? AND character_id IN (SELECT id FROM characters WHERE owner_name = ? COLLATE NOCASE)').bind(sanctuary, nickname),
      env.DB.prepare('DELETE FROM sanctuary_party_slots WHERE sanctuary = ? AND nickname = ?').bind(sanctuary, nickname),
      env.DB.prepare('DELETE FROM sanctuary_member_markers WHERE sanctuary = ? AND nickname = ?').bind(sanctuary,nickname),
      env.DB.prepare('DELETE FROM sanctuary_member_characters WHERE sanctuary = ? AND nickname = ?').bind(sanctuary, nickname),
      env.DB.prepare('DELETE FROM sanctuary_members WHERE sanctuary = ? AND nickname = ?').bind(sanctuary, nickname)
    ]);
    // 다른 성역의 명단·파티와 공통 일정은 삭제하지 않는다.
    return results[5].meta.changes ? json({ success: true }) : json({ error: '참여자를 찾을 수 없습니다.' }, 404);
  }

  if (path === '/api/sanctuary' && method === 'POST') {
    const body = await readJson(request);
    const sanctuary = body.sanctuary;
    const weekStart = body.weekStart;
    const statuses = body.statuses;
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (!SANCTUARIES.has(sanctuary) || !validWednesday(weekStart) ||
        !Array.isArray(statuses) || statuses.length !== 7 ||
        !statuses.every(value => typeof value === 'string' && STATUS_VALUES.has(value)) ||
        typeof body.note !== 'string' || note.length > 300 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(note)) {
      return json({ error: '일정 입력 값을 확인해 주세요.' }, 400);
    }
    if (weekStart !== currentSanctuaryWeekStart()) return json({error:'이번 주 일정만 저장할 수 있습니다.'},400);
    await cleanOldWeeklyData(env);
    if (!(await sanctuaryMember(env, sanctuary, user.nickname))) {
      return json({ error: '해당 성역의 고정 참여자 명단에 로그인 닉네임을 먼저 추가해 주세요.' }, 403);
    }
    const text = JSON.stringify(statuses);
    const empty = statuses.every(value => value === '') && note === '';
    if (sanctuary === '4' || sanctuary === '3') {
      // 한 번 저장하면 4성역과 3성역에서 함께 조회된다. 명단 자체는 서로 독립적이다.
      const sharedSave = env.DB.prepare(
        'INSERT INTO sanctuary_shared_availability (week_start, nickname, statuses, updated_by, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?) ON CONFLICT(week_start, nickname) DO UPDATE SET ' +
        'statuses = excluded.statuses, updated_by = excluded.updated_by, updated_at = excluded.updated_at'
      ).bind(weekStart, user.nickname, text, user.nickname, now);
      // AION2_OD_COUNTDOWN_SHARED_NOTES_V1: 4/3 schedule notes are shared per week+nickname.
      const noteSave = note === ''
        ? env.DB.prepare('DELETE FROM sanctuary_shared_schedule_notes WHERE week_start = ? AND nickname = ?')
          .bind(weekStart, user.nickname)
        : env.DB.prepare(
          'INSERT INTO sanctuary_shared_schedule_notes (week_start, nickname, note, updated_by, updated_at) ' +
          'VALUES (?, ?, ?, ?, ?) ON CONFLICT(week_start, nickname) DO UPDATE SET ' +
          'note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at'
        ).bind(weekStart, user.nickname, note, user.nickname, now);
      await env.DB.batch([sharedSave, noteSave]);
      return json({ success: true, synced: true, cleared: empty });
    }
    // 침식은 4·3성역과 독립적으로 저장한다.
    if (empty) {
      await env.DB.prepare(
        'DELETE FROM sanctuary_schedules WHERE sanctuary = ? AND week_start = ? AND nickname = ?'
      ).bind(sanctuary, weekStart, user.nickname).run();
      return json({ success: true, cleared: true, synced: false });
    }
    await env.DB.prepare(
      'INSERT INTO sanctuary_schedules (sanctuary, week_start, nickname, statuses, note, updated_by, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(sanctuary, week_start, nickname) DO UPDATE SET ' +
      'statuses = excluded.statuses, note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at'
    ).bind(sanctuary, weekStart, user.nickname, text, note, user.nickname, now).run();
    return json({ success: true, synced: false });
  }

  if (method === 'GET' && path === '/api/characters') {
    const result = await env.DB.prepare(
      'SELECT id, owner_name, character_name, server_id, class_name, item_level, naddol_k, ' +
      'notes, updated_by, updated_at, synced_at FROM characters ' +
      'ORDER BY owner_name, server_id, character_name LIMIT 1000'
    ).all();
    return json({ characters: result.results, bulkRefresh: await recentPowerRefresh(env) });
  }

  if (method === 'POST' && path === '/api/characters') {
    const input = parseCharacterInput(await readJson(request));
    if (!input) return json({ error: '캐릭터명과 서버를 확인하세요.' }, 400);
    const info = await lookupCharacter(env, input.characterName, input.serverId);
    const result = await env.DB.prepare(
      'INSERT INTO characters (owner_name, character_name, server_id, class_name, item_level, ' +
      'naddol_k, notes, updated_by, updated_at, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(user.nickname, input.characterName, input.serverId, info.className,
      info.itemLevel, info.naddolK, '', user.nickname, now, now).run();
    return json({ success: true, id: result.meta.last_row_id }, 201);
  }

  const refreshMatch = path.match(/^\/api\/characters\/([1-9]\d*)\/refresh$/);
  if (refreshMatch && method === 'POST') {
    const id = Number(refreshMatch[1]);
    if (!Number.isSafeInteger(id)) return json({ error: '잘못된 ID' }, 400);
    const existing = await env.DB.prepare(
      'SELECT character_name, server_id FROM characters WHERE id = ?'
    ).bind(id).first();
    if (!existing) return json({ error: '캐릭터가 없습니다.' }, 404);
    const info = await lookupCharacter(env, existing.character_name, existing.server_id);
    await env.DB.prepare(
      'UPDATE characters SET class_name = ?, item_level = ?, naddol_k = ?, ' +
      'synced_at = ?, updated_by = ?, updated_at = ? WHERE id = ?'
    ).bind(info.className, info.itemLevel, info.naddolK, now, user.nickname, now, id).run();
    return json({ success: true });
  }

  const match = path.match(/^\/api\/characters\/([1-9]\d*)$/);
  if (match && (method === 'PUT' || method === 'DELETE')) {
    const id = Number(match[1]);
    if (!Number.isSafeInteger(id)) return json({ error: '잘못된 ID' }, 400);

    if (method === 'DELETE') {
      const result = await env.DB.prepare('DELETE FROM characters WHERE id = ?').bind(id).run();
      return result.meta.changes ? json({ success: true }) : json({ error: '캐릭터가 없습니다.' }, 404);
    }

    const input = parseCharacterInput(await readJson(request));
    if (!input) return json({ error: '캐릭터명과 서버를 확인하세요.' }, 400);
    const exists = await env.DB.prepare('SELECT id FROM characters WHERE id = ?').bind(id).first();
    if (!exists) return json({ error: '캐릭터가 없습니다.' }, 404);
    const info = await lookupCharacter(env, input.characterName, input.serverId);
    const result = await env.DB.prepare(
      'UPDATE characters SET character_name = ?, server_id = ?, class_name = ?, ' +
      'item_level = ?, naddol_k = ?, synced_at = ?, updated_by = ?, updated_at = ? ' +
      'WHERE id = ?'
    ).bind(input.characterName, input.serverId, info.className, info.itemLevel,
      info.naddolK, now, user.nickname, now, id).run();
    return result.meta.changes ? json({ success: true }) : json({ error: '캐릭터가 없습니다.' }, 404);
  }

  return json({ error: '지원하지 않는 API입니다.' }, 404);
}

export default {
  // UTC 화요일 20:00=수요일 05:00 KST (주간), UTC 12:00 수/토=21:00 KST (어비스)
  // UTC 09:00~09:55=18:00~18:55 KST, UTC 21:00~21:55=06:00~06:55 KST (캐릭터 갱신)
  async scheduled(controller, env) {
    if (!env.DB) throw new Error('D1 DB 바인딩이 없습니다.');
    if (controller.cron === POWER_REFRESH_CRON) {
      await refreshAllCharactersOnSchedule(env, controller.scheduledTime);
    } else {
      await cleanOldWeeklyData(env, currentWeekStart(controller.scheduledTime), abyssResetPeriod(controller.scheduledTime), currentSanctuaryWeekStart(controller.scheduledTime));
    }
  },
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (!env.DB) return json({ error: 'D1 DB 바인딩이 없습니다.' }, 500);

    if (path !== NOTMETER_SYNC_PATH && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) &&
        request.headers.get('Origin') !== new URL(request.url).origin) {
      return json({ error: '허용되지 않은 요청 출처입니다.' }, 403);
    }

    try {
      if (path === NOTMETER_SYNC_PATH) {
        return await handleNotMeterSync(request, env, json, readJson, currentWeekStart());
      }
      return await withAudit(request, env, path, () => api(request, env, path), currentUser);
    } catch (error) {
      if (error instanceof LookupError) return json({ error: error.message }, error.status);
      if (['JSON 요청만 허용됩니다.', '요청 크기 초과', '잘못된 JSON 데이터'].includes(error?.message)) {
        return json({ error: error.message }, 400);
      }
      if (String(error?.message).includes('UNIQUE constraint failed')) {
        return json({ error: '중복 배정 또는 중복 캐릭터 등록입니다. 기존 선택을 확인해 주세요.' }, 409);
      }
      console.error('API failure', error);
      return json({ error: '서버 오류가 발생했습니다.' }, 500);
    }
  }
};
