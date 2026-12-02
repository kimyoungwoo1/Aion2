import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { NOTMETER_FIELDS, NOTMETER_BATCH_SIZE, normalizeObservation } from '../src/notmeter-observations.js';

const POLL_INTERVAL = 30000;
const FILE_LIMIT = 8 * 1024 * 1024;

function observedAt(value) {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return NaN;
  return Date.parse(value);
}

function characterKey(serverId, name) {
  return JSON.stringify([serverId, name]);
}

export function collectObservations(aether, sanctuary, settings) {
  const characters = new Set(settings.characters.map(c => characterKey(c.serverId, c.characterName)));
  const latest = new Map();
  const unmatched = new Set();
  function add(identity, field, amount, timestamp, extra) {
    if (!identity || identity.Region !== 'KR' || !(settings.fields & NOTMETER_FIELDS[field])) return;
    const row = normalizeObservation({
      serverId: identity.ServerId, characterName: identity.CharacterName ?? identity.Name,
      field, amount, observedAt: observedAt(timestamp), ...extra
    }, settings.week);
    if (!row) return;
    const character = characterKey(row.serverId, row.characterName);
    if (!characters.has(character)) {
      unmatched.add(character);
      return;
    }
    const key = JSON.stringify([character, row.field, row.ticketId]);
    if (!latest.has(key) || row.observedAt > latest.get(key).observedAt) {
      const { flag, ...observation } = row;
      latest.set(key, observation);
    }
  }

  if (Array.isArray(aether?.Characters)) {
    for (const character of aether.Characters) {
      if (character?.HasAetherObservation === true) {
        add(character, 'od', character.Base, character.ObservedAt, { bonus: character.Bonus });
      }
      if (character?.Nightmare) {
        const { Base, Bonus, ObservedAt } = character.Nightmare;
        add(character, 'nightmare', Base, ObservedAt, { bonus: Bonus });
      }
      if (character) add(character, 'itemLevel', character.ItemLevel, character.ProfileObservedAt);
    }
  }

  const tickets = Array.isArray(sanctuary) ? sanctuary : sanctuary?.value;
  if (Array.isArray(tickets)) {
    for (const ticket of tickets) {
      if (ticket?.Week !== settings.week) continue;
      add(ticket.Character, 'sanctuary', ticket.BaseRemaining, ticket.ObservedAt, {
        week: ticket.Week, ticketId: ticket.TicketId
      });
    }
  }
  return { observations: [...latest.values()], unmatched: unmatched.size };
}

async function loadFile(directory, name) {
  const handle = await open(join(directory, name), 'r');
  try {
    const { size } = await handle.stat();
    if (size > FILE_LIMIT) throw new Error('파일이 너무 큽니다.');
    const raw = Buffer.alloc(size + 1);
    const { bytesRead } = await handle.read(raw, 0, raw.length, 0);
    if (bytesRead !== size) throw new Error('파일이 변경되어 다음 확인 때 다시 읽습니다.');
    return JSON.parse(raw.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, ''));
  } finally {
    await handle.close();
  }
}

async function run() {
  const token = process.env.AION2_NOTMETER_TOKEN;
  if (!/^[0-9a-f]{64}$/.test(token || '')) throw new Error('AION2_NOTMETER_TOKEN에 관리자 화면의 PC 연결 키를 입력해 주세요.');
  if (!process.env.LOCALAPPDATA) throw new Error('Windows의 LOCALAPPDATA 경로를 찾을 수 없습니다.');
  const site = new URL(process.argv[2] || '');
  const local = site.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname);
  if ((!local && site.protocol !== 'https:') || site.username || site.password ||
      site.pathname !== '/' || site.search || site.hash) {
    throw new Error('사이트 주소는 HTTPS 또는 로컬 개발 서버 주소를 입력해 주세요.');
  }

  const directory = join(process.env.LOCALAPPDATA, 'Not4You-Meter');
  const endpoint = new URL('/api/notmeter-pilot/sync', site);
  async function request(observations) {
    const options = {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    };
    if (observations) {
      options.method = 'POST';
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify({ observations });
    }
    const response = await fetch(endpoint, options);
    if (response.status === 401) {
      return { keyRejected: true };
    }
    if (response.status === 409) return { enabled: false };
    if (!response.ok) throw new Error(`서버 응답 오류 (${response.status})`);
    return response.json();
  }

  let lastMessage = '';
  function status(message) {
    if (message === lastMessage) return;
    lastMessage = message;
    console.log(message);
  }
  let sent = new Set();
  let lastSettings = '';
  console.log(`낫미터기 동기화 대기 중 (${site.origin}). 종료하려면 Ctrl+C를 누르세요.`);
  while (true) {
    try {
      const settings = await request();
      if (settings.keyRejected) throw new Error('PC 연결 키를 다시 발급받아 프로그램을 재실행해 주세요.');
      if (!settings.enabled) {
        sent.clear();
        status('동기화가 꺼져 있습니다.');
      } else {
        const changedSettings = JSON.stringify([settings.fields, settings.week, settings.characters]);
        if (changedSettings !== lastSettings) {
          sent.clear();
          lastSettings = changedSettings;
        }
        const [aether, sanctuary] = await Promise.allSettled([
          settings.fields & (NOTMETER_FIELDS.od | NOTMETER_FIELDS.nightmare | NOTMETER_FIELDS.itemLevel)
            ? loadFile(directory, 'aether-energy.json') : null,
          settings.fields & NOTMETER_FIELDS.sanctuary ? loadFile(directory, 'sanctuary-weekly.json') : null
        ]);
        const { observations, unmatched } = collectObservations(aether.value, sanctuary.value, settings);
        const snapshots = observations.map(row => ({ row, fingerprint: JSON.stringify(row) }));
        const queued = snapshots.filter(item => !sent.has(item.fingerprint));
        let saved = 0;
        let interrupted = false;
        for (let start = 0; start < queued.length; start += NOTMETER_BATCH_SIZE) {
          const batch = queued.slice(start, start + NOTMETER_BATCH_SIZE);
          const result = await request(batch.map(item => item.row));
          if (result.keyRejected || result.enabled === false) {
            interrupted = true;
            status('PC 연결 또는 동기화 설정이 변경되었습니다.');
            break;
          }
          for (const item of batch) sent.add(item.fingerprint);
          saved += result.saved;
        }
        if (!interrupted) {
          // Keep only observations that are still present. A failed read can be retried safely.
          sent = new Set(snapshots.map(item => item.fingerprint));
          const unavailable = [
            aether.status === 'rejected' ? 'aether-energy.json' : '',
            sanctuary.status === 'rejected' ? 'sanctuary-weekly.json' : ''
          ].filter(Boolean);
          const issues = [];
          if (unavailable.length) issues.push(`읽기 대기 ${unavailable.join(', ')}`);
          if (unmatched) issues.push(`사이트에 등록되지 않은 캐릭터 ${unmatched}개`);
          const message = observations.length ? `일치하는 관측값 ${observations.length}건` : '일치하는 관측값 대기 중';
          status([message, ...issues].join(' · '));
          if (saved) console.log(`테스트 값 ${saved}건 저장됨 (${new Date().toLocaleTimeString('ko-KR')})`);
        }
      }
    } catch (error) {
      status(error.message);
    }
    await sleep(POLL_INTERVAL);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
