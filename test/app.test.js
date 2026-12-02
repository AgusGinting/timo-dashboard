import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { openDb, createMall, createUser, createRobot } from '../src/db.js';
import { createApp } from '../src/app.js';

const db = openDb(':memory:');
const mallA = createMall(db, { name: 'Mall A' });
const mallB = createMall(db, { name: 'Mall B', utc_offset: 480 });
createUser(db, { email: 'admin@x.id', password: 'rahasia123', role: 'admin' });
createUser(db, { email: 'b@x.id', password: 'rahasia123', role: 'manager', mall_id: mallB });
const robotA = createRobot(db, { mall_id: mallA, name: 'Timo A' });

const app = createApp(db);
const server = http.createServer(app.handle).listen(0);
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => { app.close(); server.close(); });

const post = (path, body, headers = {}) => fetch(base + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const robotAuth = { Authorization: `Bearer ${robotA.token}` };
const event = (type, level, data = {}, at = '2026-12-02T09:15:00Z') => ({ robot_id: 'abc', robot_name: 'Timo', type, level, message: '', at, data });

async function loginAs(email) {
  const r = await post('/api/login', { email, password: 'rahasia123' });
  assert.equal(r.status, 200);
  return { cookie: r.headers.get('set-cookie').split(';')[0] };
}
const get = async (path, cookie) => (await fetch(base + path, { headers: { cookie: cookie.cookie } })).json();

test('ingest rejects missing or wrong robot tokens and bad payloads', async () => {
  const ev = event('staff_requested', 'alert', { question: 'anak saya hilang' });
  assert.equal((await post('/api/robot/events', ev)).status, 401);
  assert.equal((await post('/api/robot/events', ev, { Authorization: 'Bearer salah' })).status, 401);
  assert.equal((await post('/api/robot/events', { ...ev, type: 'Bad Type!' }, robotAuth)).status, 400);
  assert.equal((await post('/api/robot/events', ev, robotAuth)).status, 200);
  // the app builds "{url}/api/robot/events", so a dashboard URL ending in "/" must still work
  assert.equal((await post('//api/robot/events', event('test', 'info'), robotAuth)).status, 200);
});

test('heartbeat updates status without filling the history', async () => {
  await post('/api/robot/events', event('heartbeat', 'info', { battery: 55, charging: true, app_version: '0.4.1' }), robotAuth);
  const admin = await loginAs('admin@x.id');
  const [robot] = await get('/api/robots', admin);
  assert.equal(robot.online, true);
  assert.equal(robot.status.battery, 55);
  assert.equal(robot.app_version, '0.4.1');
  assert.equal(robot.device_id, 'abc');
  const events = await get('/api/events', admin);
  assert.ok(events.every((e) => e.type !== 'heartbeat'));
});

test('users only see their own mall; acknowledge records who', async () => {
  assert.equal((await post('/api/login', { email: 'b@x.id', password: 'salah' })).status, 401);
  const managerB = await loginAs('b@x.id');
  assert.deepEqual(await get('/api/events', managerB), []);
  assert.deepEqual(await get('/api/robots?mall_id=' + mallA, managerB), []); // mall_id is ignored for non-admins

  const admin = await loginAs('admin@x.id');
  const [alert] = await get('/api/events?alerts=1', admin);
  assert.equal(alert.type, 'staff_requested');
  assert.equal((await post(`/api/events/${alert.id}/ack`, {}, { cookie: managerB.cookie })).status, 403);
  const acked = await (await post(`/api/events/${alert.id}/ack`, {}, { cookie: admin.cookie })).json();
  assert.equal(acked.ack_by, 'admin@x.id'); // name defaults to the email when none is given
  assert.ok(acked.ack_at);

  // cookie-authenticated writes must be JSON (blocks cross-site form posts)
  const form = await fetch(`${base}/api/malls`, { method: 'POST', headers: { cookie: admin.cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'name=x' });
  assert.equal(form.status, 415);
});

test('statistics use the mall time zone and count unanswered questions', async () => {
  const conv = (question, unknown) => event('conversation', 'info', { question, answer: '...', unknown, channel: 'voice' });
  await post('/api/robot/events', conv('Di mana toilet?', false), robotAuth);
  await post('/api/robot/events', conv('di mana toilet? ', false), robotAuth);
  await post('/api/robot/events', conv('Jam buka bioskop?', true), robotAuth);
  await post('/api/robot/events', event('greeting', 'info'), robotAuth);
  await post('/api/robot/events', event('trip', 'info', { spot: 'Toilet', result: 'arrived' }), robotAuth);
  await post('/api/robot/events', event('trip', 'info', { spot: 'Toilet', result: 'cancelled' }), robotAuth);

  const admin = await loginAs('admin@x.id');
  const s = await get(`/api/stats?mall_id=${mallA}&from=2026-12-02&to=2026-12-02`, admin);
  assert.deepEqual(s.daily, [{ day: '2026-12-02', greetings: 1, conversations: 3, trips: 2 }]);
  assert.deepEqual(s.hours, [{ hour: 16, n: 4 }]); // 09:15 UTC = 16:15 WIB
  assert.deepEqual(s.top_questions[0], { question: 'di mana toilet?', n: 2, last_at: s.top_questions[0].last_at });
  assert.deepEqual(s.unknown_questions.map((q) => q.question), ['jam buka bioskop?']);
  assert.deepEqual(s.spots, [{ spot: 'Toilet', n: 2, arrived: 1 }]);
  const none = await get(`/api/stats?mall_id=${mallA}&from=2026-12-03&to=2026-12-03`, admin);
  assert.deepEqual(none.daily, []);
});
