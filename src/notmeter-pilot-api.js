import { ALL_NOTMETER_FIELDS, NOTMETER_BATCH_SIZE, normalizeObservation } from './notmeter-observations.js';

export const NOTMETER_SYNC_PATH = '/api/notmeter-pilot/sync';
const ADMIN_PATH = '/api/admin/notmeter-pilot';
const encoder = new TextEncoder();

function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function tokenHash(token) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token))));
}

export function hasNotMeterPilot(env, nickname) {
  return !!env.NOTMETER_PILOT_NICKNAME && env.NOTMETER_PILOT_NICKNAME === nickname;
}

function readSettings(db, owner) {
  return db.prepare(`SELECT enabled, fields, token_hash, last_received_at
    FROM notmeter_pilot_settings WHERE owner_name = ?`).bind(owner).first();
}

export async function handleNotMeterAdmin(request, env, path, user, json, readJson) {
  const owner = user.nickname;
  if (!hasNotMeterPilot(env, owner)) return json({ error: '존재하지 않는 메뉴입니다.' }, 404);
  const db = env.DB;

  if (path === ADMIN_PATH && request.method === 'GET') {
    const settings = await readSettings(db, owner);
    const { results } = await db.prepare(`
      SELECT o.character_name AS characterName, o.server_id AS serverId,
        o.field, o.amount, o.bonus, o.week_start AS week,
        o.ticket_id AS ticketId, o.observed_at AS observedAt
      FROM notmeter_pilot_observations o
      JOIN characters c ON c.id = o.character_id AND c.owner_name = o.owner_name
        AND c.server_id = o.server_id AND c.character_name = o.character_name
      WHERE o.owner_name = ?
      ORDER BY o.server_id, o.character_name, o.field, o.ticket_id
    `).bind(owner).all();
    return json({
      enabled: !!settings?.enabled,
      fields: settings?.fields ?? ALL_NOTMETER_FIELDS,
      paired: !!settings?.token_hash,
      lastReceivedAt: settings?.last_received_at ?? null,
      observations: results
    });
  }

  if (path === ADMIN_PATH && request.method === 'POST') {
    const { enabled, fields } = await readJson(request);
    if (typeof enabled !== 'boolean' || !Number.isInteger(fields) || fields < 0 ||
        fields > ALL_NOTMETER_FIELDS || (enabled && fields === 0)) {
      return json({ error: '동기화할 항목을 하나 이상 선택해 주세요.' }, 400);
    }
    await db.prepare(`INSERT INTO notmeter_pilot_settings(owner_name, enabled, fields) VALUES (?, ?, ?)
      ON CONFLICT(owner_name) DO UPDATE SET enabled = excluded.enabled, fields = excluded.fields`)
      .bind(owner, Number(enabled), fields).run();
    return json({ success: true });
  }

  if (path === ADMIN_PATH + '/pair' && request.method === 'POST') {
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    await db.prepare(`INSERT INTO notmeter_pilot_settings(owner_name, token_hash) VALUES (?, ?)
      ON CONFLICT(owner_name) DO UPDATE SET token_hash = excluded.token_hash, last_received_at = NULL`)
      .bind(owner, await tokenHash(token)).run();
    return json({ token });
  }

  if (path === ADMIN_PATH + '/pair' && request.method === 'DELETE') {
    await db.prepare(`UPDATE notmeter_pilot_settings SET token_hash = NULL, last_received_at = NULL
      WHERE owner_name = ?`).bind(owner).run();
    return json({ success: true });
  }

  return json({ error: '지원하지 않는 테스트 기능입니다.' }, 404);
}

export async function handleNotMeterSync(request, env, json, readJson, week) {
  const owner = env.NOTMETER_PILOT_NICKNAME;
  if (!owner) return json({ error: '동기화 테스트가 설정되지 않았습니다.' }, 404);
  // This endpoint accepts only a dedicated PC token. Browser settings use the admin session and Origin check.
  const bearer = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('Authorization') || '');
  if (!bearer || request.headers.has('Origin')) {
    return json({ error: 'PC 연결 키를 확인해 주세요.' }, 401);
  }
  const db = env.DB;
  const hash = await tokenHash(bearer[1]);
  const settings = await db.prepare(`SELECT enabled, fields FROM notmeter_pilot_settings
    WHERE owner_name = ? AND token_hash = ?`).bind(owner, hash).first();
  if (!settings) return json({ error: 'PC 연결 키를 확인해 주세요.' }, 401);
  if (request.method === 'GET') {
    if (!settings.enabled) return json({ enabled: false });
    const { results: characters } = await db.prepare(`
      SELECT character_name AS characterName, server_id AS serverId FROM characters WHERE owner_name = ?
    `).bind(owner).all();
    return json({ enabled: true, fields: settings.fields, week, characters });
  }
  if (request.method !== 'POST') return json({ error: '허용되지 않은 요청입니다.' }, 405);
  if (!settings.enabled) return json({ error: '동기화가 꺼져 있습니다.' }, 409);

  const { observations } = await readJson(request);
  if (!Array.isArray(observations) || !observations.length || observations.length > NOTMETER_BATCH_SIZE) {
    return json({ error: '전송할 관측값을 확인해 주세요.' }, 400);
  }
  const now = Date.now();
  const normalized = observations.map(row => normalizeObservation(row, week, now));
  if (normalized.includes(null)) return json({ error: '관측값 형식 또는 주차를 확인해 주세요.' }, 400);
  // Check the current token, settings and character ownership again in the write itself.
  const [saved, received] = await db.batch([
    db.prepare(`
      INSERT INTO notmeter_pilot_observations
        (owner_name, character_id, server_id, character_name, field, ticket_id, week_start,
         amount, bonus, observed_at)
      SELECT s.owner_name, c.id, c.server_id, c.character_name,
        j.value ->> '$.field', j.value ->> '$.ticketId', j.value ->> '$.week',
        j.value ->> '$.amount', j.value ->> '$.bonus', j.value ->> '$.observedAt'
      FROM notmeter_pilot_settings s
      JOIN characters c ON c.owner_name = s.owner_name
      JOIN json_each(?) j ON c.server_id = (j.value ->> '$.serverId')
        AND c.character_name = (j.value ->> '$.characterName') COLLATE BINARY
      WHERE s.owner_name = ? AND s.token_hash = ? AND s.enabled = 1
        AND (s.fields & (j.value ->> '$.flag')) != 0
      ON CONFLICT(owner_name, character_id, server_id, character_name, field, ticket_id)
      DO UPDATE SET week_start = excluded.week_start, amount = excluded.amount,
        bonus = excluded.bonus, observed_at = excluded.observed_at
      WHERE excluded.week_start > notmeter_pilot_observations.week_start OR (
        excluded.week_start = notmeter_pilot_observations.week_start
        AND excluded.observed_at > notmeter_pilot_observations.observed_at)
    `).bind(JSON.stringify(normalized), owner, hash),
    db.prepare(`UPDATE notmeter_pilot_settings SET last_received_at = ?
      WHERE owner_name = ? AND token_hash = ? AND enabled = 1`).bind(now, owner, hash)
  ]);
  if (!received.meta.changes) return json({ error: '동기화 설정이 변경되었습니다.' }, 409);
  return json({ saved: saved.meta.changes });
}
