import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { collectObservations } from '../scripts/notmeter-sync.mjs';
import worker from '../src/index.js';

const origin = 'https://aion2.example';
const adminPath = '/api/admin/notmeter-pilot';
const syncPath = '/api/notmeter-pilot/sync';

test('the pilot requires opt-in, scopes observations to the owner, and leaves homework rows intact', async () => {
  const database = new DatabaseSync(':memory:');
  const migrations = new URL('../migrations/', import.meta.url);
  for (const migration of [
    '0001_init.sql', '0002_character_api.sql', '0013_homework_od_amounts.sql',
    '0015_homework_od_persistent.sql', '0022_admin_audit_history.sql', '0029_notmeter_pilot.sql'
  ]) {
    database.exec(readFileSync(new URL(migration, migrations), 'utf8'));
  }
  database.exec(`
    INSERT INTO characters(id, owner_name, character_name, server_id, class_name, item_level, updated_by, updated_at)
    VALUES (1,'tester','테스트',2003,'수호성',1234,'tester',1),
      (2,'another','다른캐릭터',2003,'수호성',2345,'another',1),
      (3,'another','테스트',2004,'수호성',3456,'another',1);
    INSERT INTO homework_od_balances(character_id, od1, od2, updated_at) VALUES (1,100,500,1),(2,200,600,1);
  `);
  const DB = {
    prepare(sql) {
      const statement = database.prepare(sql);
      return { bind: (...values) => ({
        first: async () => statement.get(...values) ?? null,
        all: async () => ({ results: statement.all(...values) }),
        run: async () => ({ meta: { changes: statement.run(...values).changes } })
      }) };
    },
    async batch(statements) {
      database.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        database.exec('COMMIT');
        return results;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    }
  };
  const env = { DB, ACCESS_CODE: 'local-test-code', ADMIN_PASSWORD: 'local-admin-password' };
  async function request(path, { method = 'GET', cookie, token, body, browser = true } = {}) {
    const headers = new Headers();
    if (browser && method !== 'GET') headers.set('Origin', origin);
    if (cookie) headers.set('Cookie', cookie);
    if (token) headers.set('Authorization', 'Bearer ' + token);
    if (body) headers.set('Content-Type', 'application/json');
    const response = await worker.fetch(new Request(origin + path, {
      method, headers, body: body && JSON.stringify(body)
    }), env);
    return { status: response.status, data: await response.json(), cookie: response.headers.get('Set-Cookie')?.split(';')[0] };
  }

  async function login(nickname, admin = false) {
    const session = await request('/api/login', {
      method: 'POST', body: { nickname, accessCode: env.ACCESS_CODE }
    });
    assert.equal(session.status, 200);
    if (!admin) return session.cookie;
    const adminSession = await request('/api/admin/login', {
      method: 'POST', cookie: session.cookie, body: { password: env.ADMIN_PASSWORD }
    });
    assert.equal(adminSession.status, 200);
    return session.cookie + '; ' + adminSession.cookie;
  }

  const admin = await login('tester', true);
  assert.deepEqual((await request('/api/admin/status', { cookie: admin })).data, { authorized: true });
  assert.equal((await request(adminPath, { cookie: admin })).status, 404);
  env.NOTMETER_PILOT_NICKNAME = 'tester';

  const regular = await login('tester');
  assert.deepEqual((await request('/api/admin/status', { cookie: regular })).data, { authorized: false });
  assert.equal((await request(adminPath, { cookie: regular })).status, 403);
  const otherAdmin = await login('another', true);
  assert.equal((await request(adminPath, { cookie: otherAdmin })).status, 404);
  const status = await request('/api/admin/status', { cookie: admin });
  assert.deepEqual(status.data, { authorized: true, notMeterPilot: true });

  const read = async () => (await request(adminPath, { cookie: admin })).data;
  assert.deepEqual(await read(), {
    enabled: false, fields: 15, paired: false, lastReceivedAt: null, observations: []
  });
  const pair = async () => (await request(adminPath + '/pair', { method: 'POST', cookie: admin })).data.token;
  const token = await pair();
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.notEqual(database.prepare('SELECT token_hash FROM notmeter_pilot_settings').get().token_hash, token);
  async function upload(observations, key = token, browser = false) {
    return request(syncPath, { method: 'POST', token: key, body: { observations }, browser });
  }
  async function settings(enabled, fields) {
    return request(adminPath, { method: 'POST', cookie: admin, body: { enabled, fields } });
  }
  const time = Date.now();
  const od = { field: 'od', amount: 0, bonus: 2050, characterName: '테스트', serverId: 2003, observedAt: time };
  assert.equal((await request(syncPath, { cookie: admin })).status, 401);
  assert.deepEqual((await request(syncPath, { token })).data, { enabled: false });
  assert.equal((await upload([od])).status, 409);
  assert.equal((await settings(true, 0)).status, 400);
  assert.equal((await settings(true, 9)).status, 200);
  assert.equal((await upload([od], token, true)).status, 401);

  const { data: config } = await request(syncPath, { token });
  assert.deepEqual(config.characters, [{ characterName: '테스트', serverId: 2003 }]);
  const ticket = { ...od, field: 'sanctuary', amount: 0, ticketId: 90000002, week: config.week };
  assert.equal((await upload([{ ...ticket, week: '1999-01-01' }])).status, 400);
  assert.equal((await upload([{ ...od, observedAt: time + 3600000 }])).status, 400);
  const saved = await upload([od, ticket,
    { ...od, characterName: '다른캐릭터' },
    { ...od, serverId: 2004 },
    { ...od, field: 'itemLevel', amount: 9999 }
  ]);
  assert.equal(saved.status, 200);
  assert.equal(saved.data.saved, 2);
  assert.equal((await upload([{ ...od, amount: 77, observedAt: time - 1 }])).data.saved, 0);
  assert.equal((await upload([od])).data.saved, 0);
  const preview = await read();
  assert.equal(preview.observations[0].amount, 0);
  assert.equal(preview.observations[0].bonus, 2050);
  assert.equal(preview.observations[1].ticketId, 90000002);
  assert.ok(preview.lastReceivedAt >= time);

  assert.equal((await settings(false, 9)).status, 200);
  assert.equal((await upload([{ ...od, amount: 50, observedAt: time + 1 }])).status, 409);
  assert.deepEqual((await read()).observations, preview.observations);
  const rotated = await pair();
  assert.equal((await request(syncPath, { token })).status, 401);
  assert.equal((await request(syncPath, { token: rotated })).status, 200);
  assert.equal((await request(adminPath + '/pair', { method: 'DELETE', cookie: admin })).status, 200);
  assert.equal((await request(syncPath, { token: rotated })).status, 401);
  assert.deepEqual(database.prepare('SELECT od1, od2 FROM homework_od_balances ORDER BY character_id').all().map(row => [row.od1, row.od2]),
    [[100, 500], [200, 600]]);
  assert.equal(database.prepare('SELECT item_level FROM characters WHERE id = 1').get().item_level, 1234);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM admin_audit_events').get().count, 0);
  database.close();
});

test('the PC parser only returns selected observations for exact matches and the current week', () => {
  const recent = new Date(Date.now() - 1000).toISOString();
  const week = '2026-12-02';
  const character = { CharacterName: '테스트', ServerId: 2003, Region: 'KR',
    HasAetherObservation: true, Base: 0, Bonus: 2000, ObservedAt: recent,
    Nightmare: { Base: 10, Bonus: 0, ObservedAt: recent },
    ItemLevel: 5384, ProfileObservedAt: recent, Kina: 76543 };
  const ticket = { Character: { Name: '테스트', ServerId: 2003, Region: 'KR' },
    Week: week, TicketId: 90000002, BaseRemaining: 0, ObservedAt: recent };
  const aether = { Version: 4, Characters: [
    character, { ...character, ServerId: 2004 }, { ...character, Region: 'TW' },
    { ...character, Base: 41, ObservedAt: new Date(0).toISOString() }
  ] };
  const config = { fields: 15, week, characters: [{ characterName: '테스트', serverId: 2003 }] };
  const tickets = { value: [ticket, { ...ticket, Week: '2026-11-25' }, { ...ticket, TicketId: 90000006, ObservedAt: null }] };
  const { observations, unmatched } = collectObservations(aether, tickets, config);
  assert.deepEqual(observations.map(row => [row.field, row.amount, row.bonus]),
    [['od', 0, 2000], ['nightmare', 10, 0], ['itemLevel', 5384, null], ['sanctuary', 0, null]]);
  assert.ok(observations.every(row => row.serverId === 2003 && !Object.hasOwn(row, 'Kina')));
  assert.equal(unmatched, 1);
  assert.deepEqual(collectObservations(aether, tickets.value, { ...config, fields: 8 }).observations,
    observations.filter(row => row.field === 'sanctuary'));
  assert.deepEqual(collectObservations({ Characters: [{ ...character, HasAetherObservation: false }] }, [], config)
    .observations.map(row => row.field), ['nightmare', 'itemLevel']);
});
