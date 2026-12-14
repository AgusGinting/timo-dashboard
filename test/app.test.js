import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import net from 'node:net';
import crypto from 'node:crypto';
import { openDb, createMall, createUser, createRobot } from '../src/db.js';
import { createApp } from '../src/app.js';

const db = openDb(':memory:');
const mallA = createMall(db, { name: 'Mall A' });
const mallB = createMall(db, { name: 'Mall B', utc_offset: 480 });
createUser(db, { email: 'admin@x.id', password: 'rahasia123', role: 'admin' });
createUser(db, { email: 'b@x.id', password: 'rahasia123', role: 'manager', mall_id: mallB });
const robotA = createRobot(db, { mall_id: mallA, name: 'Timo A' });

const app = createApp(db);
const server = http.createServer(app.handle).on('upgrade', app.upgrade).listen(0);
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

test('position found again closes the open position-lost card', async () => {
  await post('/api/robot/events', event('position_lost', 'alert', {}, '2026-12-02T09:20:00Z'), robotAuth);
  const admin = await loginAs('admin@x.id');
  const open = async () => (await get('/api/events?alerts=1', admin)).filter((e) => e.type === 'position_lost' && !e.ack_at);
  assert.equal((await open()).length, 1);
  await post('/api/robot/events', event('position_ok', 'info', {}, '2026-12-02T09:21:00Z'), robotAuth);
  assert.equal((await open()).length, 0);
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

test('history filters: search, hour, destination, question, unanswered', async () => {
  const admin = await loginAs('admin@x.id');
  const ids = (rows) => rows.map((e) => e.type);
  // all of these were sent at 09:15 UTC = 16 WIB by the statistics test
  assert.ok((await get(`/api/events?mall_id=${mallA}&q=BIOSKOP`, admin)).every((e) => /bioskop/i.test(e.data.question)));
  assert.equal((await get(`/api/events?mall_id=${mallA}&q=bioskop`, admin)).length, 1);
  assert.equal((await get(`/api/events?mall_id=${mallA}&q=100%25`, admin)).length, 0); // % is matched literally, not as a wildcard
  assert.ok((await get(`/api/events?mall_id=${mallA}&hour=16`, admin)).length >= 6);
  assert.equal((await get(`/api/events?mall_id=${mallA}&hour=3`, admin)).length, 0);
  assert.equal((await fetch(`${base}/api/events?hour=25`, { headers: admin })).status, 400);
  assert.deepEqual(ids(await get(`/api/events?mall_id=${mallA}&spot=Toilet`, admin)), ['trip', 'trip']);
  assert.deepEqual(new Set(ids(await get(`/api/events?mall_id=${mallA}&type=greeting,trip`, admin))), new Set(['greeting', 'trip']));
  assert.equal((await get(`/api/events?mall_id=${mallA}&question=DI%20MANA%20TOILET%3F`, admin)).length, 2);
  assert.deepEqual((await get(`/api/events?mall_id=${mallA}&unknown=1`, admin)).map((e) => e.data.question), ['Jam buka bioskop?']);
});

test('event detail is scoped to the mall', async () => {
  const admin = await loginAs('admin@x.id');
  const managerB = await loginAs('b@x.id');
  const [ev] = await get(`/api/events?mall_id=${mallA}&limit=1`, admin);
  assert.equal((await get(`/api/events/${ev.id}`, admin)).id, ev.id);
  assert.equal((await fetch(`${base}/api/events/${ev.id}`, { headers: managerB })).status, 403);
  assert.equal((await fetch(`${base}/api/events/999999`, { headers: admin })).status, 404);
});

test('an unanswered question marked as added leaves the list until it is asked again', async () => {
  const admin = await loginAs('admin@x.id');
  const managerB = await loginAs('b@x.id');
  const unknown = async () => (await get(`/api/stats?mall_id=${mallA}`, admin)).unknown_questions.map((q) => `${q.question}:${q.n}`);
  assert.deepEqual(await unknown(), ['jam buka bioskop?:1']);
  // a non-admin's mall_id is ignored: this marks it for mall B only, and mall A's list is untouched
  await post('/api/questions/resolve', { mall_id: mallA, question: 'Jam buka bioskop?' }, { cookie: managerB.cookie });
  assert.deepEqual(await unknown(), ['jam buka bioskop?:1']);
  assert.equal((await post('/api/questions/resolve', { mall_id: mallA, question: ' ' }, { cookie: admin.cookie })).status, 400);
  assert.equal((await post('/api/questions/resolve', { mall_id: mallA, question: ' Jam buka BIOSKOP? ' }, { cookie: admin.cookie })).status, 200);
  assert.deepEqual(await unknown(), []);
  const s = await get(`/api/stats?mall_id=${mallA}`, admin);
  assert.equal(s.resolved_questions[0].question, 'jam buka bioskop?');
  assert.equal(s.resolved_questions[0].resolved_by, 'admin@x.id');

  // asked again after it was resolved: back on the list, counting only the new ask
  const conv = event('conversation', 'info', { question: 'Jam buka bioskop?', answer: '...', unknown: true }, new Date(Date.now() + 1000).toISOString());
  await post('/api/robot/events', conv, robotAuth);
  assert.deepEqual(await unknown(), ['jam buka bioskop?:1']);

  // undo restores every ask
  assert.equal((await post('/api/questions/unresolve', { mall_id: mallA, question: 'jam buka bioskop?' }, { cookie: admin.cookie })).status, 200);
  assert.deepEqual(await unknown(), ['jam buka bioskop?:2']);
});

test('battery samples: at most one per 5 minutes, never 0, scoped to the mall', async () => {
  const beat = (battery) => post('/api/robot/events', event('heartbeat', 'info', { battery, charging: false }), robotAuth);
  const admin = await loginAs('admin@x.id');
  const managerB = await loginAs('b@x.id');
  const before = (await get(`/api/robots/${robotA.id}/battery`, admin)).length; // the heartbeat test stored one
  await beat(0);
  await beat(61);
  await beat(60);
  const after = await get(`/api/robots/${robotA.id}/battery`, admin);
  assert.equal(before, 1);
  assert.equal(after.length, 1);
  assert.equal(after[0].battery, 55);
  assert.equal((await fetch(`${base}/api/robots/${robotA.id}/battery`, { headers: managerB })).status, 403);
});

// a PNG header is all the server reads (signature + IHDR width/height); the rest is opaque bytes
const fakePng = (w, h, tag) => {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b.write(tag, 30, 'latin1');
  return b.toString('base64');
};
const map = (over = {}) => ({ map_name: 'lantai1', image_png_base64: fakePng(64, 48, 'A'), width: 64, height: 48, resolution: null, origin: null,
  spots: [{ name: 'Lobi', x: 0.1, y: 0.2, rotation: 0, home: true }, { name: 'Toilet', x: 2.74, y: -4.04, rotation: -44.1, home: false }],
  at: '2026-12-04T09:00:00Z', ...over });

test('robot map upload: auth, validation, size limit', async () => {
  assert.equal((await post('/api/robot/map', map())).status, 401);
  assert.equal((await post('/api/robot/map', map(), { Authorization: 'Bearer salah' })).status, 401);
  assert.equal((await post('/api/robot/map', map({ image_png_base64: Buffer.from('not a png').toString('base64') }), robotAuth)).status, 400);
  assert.equal((await post('/api/robot/map', map({ image_png_base64: undefined }), robotAuth)).status, 400);
  assert.equal((await post('/api/robot/map', map({ spots: [{ name: 'x' }] }), robotAuth)).status, 400);
  assert.equal((await post('/api/robot/map', map({ resolution: -1 }), robotAuth)).status, 400);
  assert.equal((await post('/api/robot/map', map({ origin: { x: 'a' } }), robotAuth)).status, 400);
  const big = await post('/api/robot/map', map({ padding: 'x'.repeat(8 * 1024 * 1024) }), robotAuth);
  assert.equal(big.status, 413);
});

test('robot map: only the latest is kept, scoped to the mall, pose comes from the heartbeat', async () => {
  const admin = await loginAs('admin@x.id');
  const managerB = await loginAs('b@x.id');
  assert.equal((await post('/api/robot/map', map(), robotAuth)).status, 200);
  const second = map({ map_name: 'lantai2', image_png_base64: fakePng(100, 80, 'B'), resolution: 0.05, origin: { x: -1, y: -2, yaw: 0 }, spots: [] });
  assert.equal((await post('/api/robot/map', second, robotAuth)).status, 200);

  const meta = await get(`/api/robots/${robotA.id}/map`, admin);
  assert.equal(meta.map_name, 'lantai2');
  assert.deepEqual([meta.width, meta.height, meta.resolution], [100, 80, 0.05]); // size from the PNG header
  assert.deepEqual(meta.origin, { x: -1, y: -2, yaw: 0 });
  assert.deepEqual(meta.spots, []);
  const png = await fetch(`${base}/api/robots/${robotA.id}/map.png`, { headers: admin });
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await png.arrayBuffer()).toString('base64'), second.image_png_base64);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM robot_maps').get().n, 1);
  assert.equal((await fetch(`${base}/api/robots/${robotA.id}/map`, { headers: managerB })).status, 403);
  assert.equal((await fetch(`${base}/api/robots/${robotA.id}/map.png`, { headers: managerB })).status, 403);

  await post('/api/robot/events', event('heartbeat', 'info', { battery: 50, pose: { x: 1.5, y: -0.5, rotation: 90 }, map_name: 'lantai2' }), robotAuth);
  const [robot] = await get(`/api/robots?mall_id=${mallA}`, admin);
  assert.deepEqual(robot.status.pose, { x: 1.5, y: -0.5, rotation: 90 });
  assert.equal(robot.map_name, 'lantai2');
});

test('map scale: the shared test vector, both directions, and click → image pixel at any displayed size', async () => {
  await import('../public/mapmath.js');
  const { mapToPixel, pixelToMap, clientToImage } = globalThis.MapMath;
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  const map = { resolution: 0.05, origin: { x: -20.3, y: -15.95 }, width: 800, height: 640 }; // same numbers as the app's MapMathTest
  const p = mapToPixel(map, 2.74, -4.04);
  near(p.px, 460.8); near(p.py, 401.8);
  const w = pixelToMap(map, 460.8, 401.8);
  near(w.x, 2.74); near(w.y, -4.04);
  // shown at half size (400×320 CSS px at 100,50) and at double size: the same spot on screen is the same image pixel
  for (const scale of [0.5, 2]) {
    const rect = { left: 100, top: 50, width: 800 * scale, height: 640 * scale };
    const c = clientToImage(map, rect, 100 + 460.8 * scale, 50 + 401.8 * scale);
    near(c.px, 460.8); near(c.py, 401.8);
  }
});

test('spots: robot sync by spots_updated_at, manager edits, staff read-only', async () => {
  createUser(db, { email: 'staff@x.id', password: 'rahasia123', role: 'staff', mall_id: mallA });
  const [admin, managerB, staff] = [await loginAs('admin@x.id'), await loginAs('b@x.id'), await loginAs('staff@x.id')];
  const put = (body, who = admin) => fetch(`${base}/api/robots/${robotA.id}/spots`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...who }, body: JSON.stringify(body) });
  const robotGet = async () => (await fetch(`${base}/api/robot/spots`, { headers: robotAuth })).json();
  const calibrated = { image_png_base64: fakePng(100, 80, 'C'), resolution: 0.05, origin: { x: -1, y: -2, yaw: 0 } }; // x -1..4 m, y -2..2 m

  assert.equal((await post('/api/robot/map', map(), robotAuth)).status, 200); // no scale yet
  assert.equal((await put({ base_updated_at: null, spots: [] })).status, 409);

  const old = '2020-01-01T00:00:00.000Z';
  await post('/api/robot/map', map({ ...calibrated, spots_updated_at: old, spots: [{ name: 'Lobi', x: 0, y: 0, rotation: 0, home: true, note: 'pintu utama' }] }), robotAuth);
  assert.equal((await fetch(`${base}/api/robot/spots`)).status, 401);
  let r = await robotGet();
  assert.equal(r.updated_at, old);
  assert.equal(r.spots[0].note, 'pintu utama');

  const lobi = { name: 'Lobi', x: 0, y: 0, rotation: 0, home: true };
  const toilet = { name: 'Toilet', x: 2, y: 1, note: 'dekat eskalator' };
  assert.equal((await put({ base_updated_at: old, spots: [lobi, toilet] }, staff)).status, 403);
  assert.equal((await put({ base_updated_at: old, spots: [lobi, toilet] }, managerB)).status, 403);
  assert.equal((await put({ base_updated_at: null, spots: [lobi, toilet] })).status, 409); // based on a stale list
  for (const bad of [[lobi, { ...toilet, name: 'lobi' }], [lobi, { ...toilet, name: 'x'.repeat(61) }], [lobi, { ...toilet, x: 10 }], [lobi, { ...toilet, home: true }]]) {
    assert.equal((await put({ base_updated_at: old, spots: bad })).status, 400);
  }
  const saved = await put({ base_updated_at: old, spots: [lobi, toilet] });
  assert.equal(saved.status, 200);
  const ours = (await saved.json()).updated_at;
  r = await robotGet();
  assert.equal(r.updated_at, ours);
  assert.deepEqual(r.spots.map((s) => [s.name, s.note, s.rotation]), [['Lobi', '', 0], ['Toilet', 'dekat eskalator', 0]]);

  // the robot re-uploads with its older list: our edit stays
  await post('/api/robot/map', map({ ...calibrated, spots_updated_at: old, spots: [] }), robotAuth);
  assert.equal((await robotGet()).spots.length, 2);
  // the robot changed its spots after our edit: theirs win
  const later = new Date(Date.now() + 60_000).toISOString();
  await post('/api/robot/map', map({ ...calibrated, spots_updated_at: later, spots: [{ name: 'Musala', x: 1, y: 1 }] }), robotAuth);
  r = await robotGet();
  assert.deepEqual([r.updated_at, r.spots.map((s) => s.name)], [later, ['Musala']]);
  // an older app (no spots_updated_at) always replaces, as before
  await post('/api/robot/map', map({ ...calibrated, spots: [{ name: 'ATM', x: 1, y: 1 }] }), robotAuth);
  r = await robotGet();
  assert.deepEqual([r.updated_at, r.spots.map((s) => s.name)], [null, ['ATM']]);
  assert.equal((await post('/api/robot/map', map({ spots_updated_at: 'kemarin' }), robotAuth)).status, 400);
});

test('opening a database from before v0.6.0 adds spots_updated_at and keeps the maps', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { rmSync } = await import('node:fs');
  const file = join(tmpdir(), `timo-migrate-${process.pid}.db`);
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE robot_maps (robot_id INTEGER PRIMARY KEY, map_name TEXT, image BLOB NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
    resolution REAL, origin TEXT, spots TEXT NOT NULL, at TEXT NOT NULL, received_at TEXT NOT NULL);
    INSERT INTO robot_maps VALUES (1, 'lantai1', x'00', 1, 1, NULL, NULL, '[]', 'a', 'b');`);
  old.close();
  const migrated = openDb(file);
  assert.deepEqual({ ...migrated.prepare('SELECT map_name, spots_updated_at FROM robot_maps').get() }, { map_name: 'lantai1', spots_updated_at: null });
  migrated.close();
  openDb(file).close(); // a second start does not try to add the column again
  rmSync(file, { force: true }); rmSync(`${file}-wal`, { force: true }); rmSync(`${file}-shm`, { force: true });
});

test('spot order (= patrol route) survives robot upload → GET and dashboard PUT → GET', async () => {
  const admin = await loginAs('admin@x.id');
  const calibrated = { image_png_base64: fakePng(100, 80, 'D'), resolution: 0.05, origin: { x: -1, y: -2, yaw: 0 } };
  const names = (spots) => spots.map((s) => s.name);
  const spot = (name, x) => ({ name, x, y: 0, rotation: 0, home: false, note: '' });
  await post('/api/robot/map', map({ ...calibrated, spots_updated_at: '2020-02-01T00:00:00.000Z', spots: [spot('Zebra', 3), spot('Apotek', 1), spot('Musala', 2)] }), robotAuth);
  const fromRobot = await (await fetch(`${base}/api/robot/spots`, { headers: robotAuth })).json();
  assert.deepEqual(names(fromRobot.spots), ['Zebra', 'Apotek', 'Musala']); // not sorted by name or position
  assert.deepEqual(names((await get(`/api/robots/${robotA.id}/map`, admin)).spots), ['Zebra', 'Apotek', 'Musala']);

  const reordered = [fromRobot.spots[2], fromRobot.spots[0], fromRobot.spots[1]];
  const r = await fetch(`${base}/api/robots/${robotA.id}/spots`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...admin },
    body: JSON.stringify({ base_updated_at: fromRobot.updated_at, spots: reordered }) });
  assert.equal(r.status, 200);
  const after = await (await fetch(`${base}/api/robot/spots`, { headers: robotAuth })).json();
  assert.deepEqual(names(after.spots), ['Musala', 'Zebra', 'Apotek']);
  assert.ok(after.updated_at > fromRobot.updated_at); // a reorder alone bumps updated_at, so the robot takes it
  assert.deepEqual(names((await get(`/api/robots/${robotA.id}/map`, admin)).spots), ['Musala', 'Zebra', 'Apotek']);
});

test('patrol choice per spot: robots without it mean all, a dashboard untick reaches the robot', async () => {
  const admin = await loginAs('admin@x.id');
  const calibrated = { image_png_base64: fakePng(100, 80, 'D'), resolution: 0.05, origin: { x: -1, y: -2, yaw: 0 } };
  const spot = (name, x, extra = {}) => ({ name, x, y: 0, rotation: 0, home: false, note: '', ...extra });
  await post('/api/robot/map', map({ ...calibrated, spots_updated_at: new Date(Date.now() + 1000).toISOString(), // newer than earlier tests' edits
    spots: [spot('A', 1), spot('B', 2, { patrol: false })] }), robotAuth); // A: an older robot app sends no patrol
  const fromRobot = await (await fetch(`${base}/api/robot/spots`, { headers: robotAuth })).json();
  assert.deepEqual(fromRobot.spots.map((s) => s.patrol), [true, false]);
  const r = await fetch(`${base}/api/robots/${robotA.id}/spots`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...admin },
    body: JSON.stringify({ base_updated_at: fromRobot.updated_at, spots: [{ ...fromRobot.spots[0], patrol: false }, { ...fromRobot.spots[1], patrol: true }] }) });
  assert.equal(r.status, 200);
  const after = await (await fetch(`${base}/api/robot/spots`, { headers: robotAuth })).json();
  assert.deepEqual(after.spots.map((s) => s.patrol), [false, true]);
});

test('patrol warnings count as alerts, patrol info does not', async () => {
  const admin = await loginAs('admin@x.id');
  await post('/api/robot/events', { ...event('patrol', 'info'), message: 'Patroli dimulai: A → B' }, robotAuth);
  await post('/api/robot/events', { ...event('patrol', 'warning'), message: 'Patroli berhenti: baterai lemah' }, robotAuth);
  const alerts = await get(`/api/events?alerts=1&type=patrol&mall_id=${mallA}`, admin);
  assert.deepEqual(alerts.map((e) => e.message), ['Patroli berhenti: baterai lemah']);
});

// ---------- live position WebSocket, driven by hand: Node's WebSocket client cannot send an Authorization header ----------

function wsOpen(token, path = '/api/robot/live', key = crypto.randomBytes(16).toString('base64')) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(server.address().port, '127.0.0.1');
    const ws = { sock, key, status: 0, accept: '', rx: Buffer.alloc(0), closed: false };
    let buf = Buffer.alloc(0);
    let head = false;
    sock.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n`
      + `${token ? `Authorization: Bearer ${token}\r\n` : ''}\r\n`);
    sock.on('data', (c) => {
      if (head) { ws.rx = Buffer.concat([ws.rx, c]); return; }
      buf = Buffer.concat([buf, c]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      head = true;
      const text = buf.subarray(0, end).toString();
      ws.status = Number(text.split(' ')[1]);
      ws.accept = /sec-websocket-accept: (\S+)/i.exec(text)?.[1];
      ws.rx = buf.subarray(end + 4);
      resolve(ws);
    });
    sock.on('close', () => { ws.closed = true; if (!head) resolve(ws); });
    sock.on('error', reject);
  });
}
/** A client frame: always masked, as RFC 6455 requires of clients. */
function wsFrame(op, payload) {
  const p = Buffer.from(payload);
  const head = p.length < 126 ? Buffer.from([0x80 | op, 0x80 | p.length]) : Buffer.from([0x80 | op, 0x80 | 126, p.length >> 8, p.length & 255]);
  const mask = crypto.randomBytes(4);
  return Buffer.concat([head, mask, Buffer.from(p.map((b, i) => b ^ mask[i & 3]))]);
}
const until = async (ok, ms = 2000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('live pose WebSocket: auth, SSE to the robot\'s mall only, ping, limits, newest connection wins, memory only', async () => {
  const admin = await loginAs('admin@x.id');
  const managerB = await loginAs('b@x.id');
  const listen = async (who) => {
    const ac = new AbortController();
    const reader = (await fetch(`${base}/api/stream`, { headers: who, signal: ac.signal })).body.getReader();
    const s = { text: '', close: () => ac.abort(), poses: () => s.text.split('\n').filter((l) => l.includes('"kind":"pose"')) };
    (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; s.text += Buffer.from(value).toString(); } } catch {} })();
    return s;
  };
  const [streamA, streamB] = [await listen(admin), await listen(managerB)];
  const eventsBefore = db.prepare('SELECT COUNT(*) AS n FROM events').get().n;

  const bad = await wsOpen('salah');
  assert.equal(bad.status, 401);
  await until(() => bad.closed);
  assert.equal((await wsOpen(robotA.token, '/api/robot/lain')).status, 404);

  // the handshake answer is checked against RFC 6455 §1.3's own example, not recomputed from the server's constant
  const ws1 = await wsOpen(robotA.token, '/api/robot/live', 'dGhlIHNhbXBsZSBub25jZQ==');
  assert.equal(ws1.status, 101);
  assert.equal(ws1.accept, 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');

  // a frame that arrives in two TCP reads
  const f = wsFrame(1, JSON.stringify({ x: 1.5, y: -0.5, rotation: 90, moving: true, at: '2026-12-08T10:00:00Z' }));
  ws1.sock.write(f.subarray(0, 5));
  await sleep(30);
  ws1.sock.write(f.subarray(5));
  await until(() => streamA.poses().length === 1);
  assert.ok(streamA.poses()[0].includes(`"robot_id":${robotA.id}`));
  const read = (await get(`/api/robots/${robotA.id}/map`, admin)).pose;
  assert.deepEqual([read.x, read.y, read.rotation, read.moving, read.at], [1.5, -0.5, 90, true, '2026-12-08T10:00:00.000Z']);
  assert.ok(read.age_ms >= 0 && read.age_ms < 5000);

  // junk is dropped quietly and the connection stays usable: ping → pong with the same payload
  ws1.sock.write(Buffer.concat([wsFrame(1, 'bukan json'), wsFrame(1, '{"x":"a","y":0,"rotation":0}'), wsFrame(9, 'hi')]));
  await until(() => ws1.rx.includes(Buffer.from([0x8a, 2, 0x68, 0x69])));

  // rate limit: 20 frames inside one second, only 15 go out
  await sleep(1100);
  ws1.sock.write(Buffer.concat(Array.from({ length: 20 }, (_, i) => wsFrame(1, JSON.stringify({ x: i, y: 0, rotation: 0 })))));
  await until(() => streamA.poses().length >= 16);
  await sleep(100);
  assert.equal(streamA.poses().length, 16);
  assert.equal((await get(`/api/robots/${robotA.id}/map`, admin)).pose.x, 14);

  // a second connection for the same robot closes the first
  const ws2 = await wsOpen(robotA.token);
  assert.equal(ws2.status, 101);
  await until(() => ws1.closed);
  assert.equal(ws1.rx.at(-4), 0x88); // a close frame, code 1000
  ws2.sock.write(wsFrame(1, JSON.stringify({ x: 3, y: 1, rotation: -45, moving: false })));
  await until(() => streamA.poses().length === 17);

  // an oversized frame closes with 1009 (message too big)
  ws2.sock.write(wsFrame(1, 'x'.repeat(5000)));
  await until(() => ws2.closed);
  assert.deepEqual([...ws2.rx.subarray(-4)], [0x88, 2, 0x03, 0xf1]);

  streamA.close(); streamB.close();
  assert.equal(streamB.poses().length, 0); // mall B never sees mall A's robot
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, eventsBefore); // nothing written
});
test('known people: robot list, consent, face enrol/forget, person_seen, auth, never a vector to the browser', async () => {
  const admin = await loginAs('admin@x.id');
  const staff = await loginAs('staff@x.id');
  const robotGet = (headers = robotAuth) => fetch(`${base}/api/robot/people`, { headers });
  const call = (method, path, body, who = admin) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...who }, body: body && JSON.stringify(body) });
  const face = (id, body, headers = robotAuth) => post(`/api/robot/people/${id}/face`, body, headers);
  const vector = Array.from({ length: 128 }, (_, i) => Math.sin(i) / 10);

  assert.deepEqual(await (await robotGet()).json(), { updated_at: null, people: [] });
  assert.equal((await robotGet({ Authorization: 'Bearer salah' })).status, 401);

  const budi = { name: 'Budi Santoso', title: 'Pak', role: 'staf', note: 'manajer operasional, lantai 2', greeting: '' };
  assert.equal((await call('POST', '/api/people', budi)).status, 400); // no consent
  assert.equal((await call('POST', '/api/people', { ...budi, consent: true, name: ' ' })).status, 400);
  assert.equal((await call('POST', '/api/people', { ...budi, consent: true }, staff)).status, 403);
  const { id } = await (await call('POST', '/api/people', { ...budi, consent: true })).json();
  assert.match(id, /^p_/);
  let list = await (await robotGet()).json();
  assert.ok(list.updated_at);
  assert.deepEqual(list.people, [{ id, ...budi, visibility: 'name', face: null }]); // default izin

  assert.equal((await face(id, { model: 'sface-2021dec', vector, samples: 5, at: '2026-12-09T09:58:00Z' }, { Authorization: 'Bearer salah' })).status, 401);
  assert.equal((await face('p_tidakada', { model: 'sface-2021dec', vector, samples: 5 })).status, 404);
  for (const bad of [{ model: '', vector }, { model: 'sface-2021dec', vector: vector.slice(0, 10) }, { model: 'sface-2021dec', vector: [...vector.slice(1), 'x'] }]) {
    assert.equal((await face(id, bad)).status, 400);
  }
  const before = list.updated_at;
  assert.equal((await face(id, { model: 'sface-2021dec', vector, samples: 5, at: '2026-12-09T09:58:00Z' })).status, 200);
  list = await (await robotGet()).json();
  assert.ok(list.updated_at >= before);
  assert.deepEqual(list.people[0].face, { model: 'sface-2021dec', vector, enrolled_at: '2026-12-09T09:58:00.000Z', robot_name: 'Timo A' });

  // the browser sees the face status, never the numbers
  const [seen] = await get('/api/people', admin);
  assert.deepEqual(seen.face, { model: 'sface-2021dec', samples: 5, enrolled_at: '2026-12-09T09:58:00.000Z', robot_name: 'Timo A' });
  assert.ok(!JSON.stringify(seen).includes(String(vector[1])));
  assert.equal(seen.consent_by, 'admin@x.id');

  await post('/api/robot/events', { ...event('person_seen', 'info', { person_id: id, name: 'Budi Santoso', score: 0.82 }, '2026-12-09T10:05:00Z'), message: 'Budi Santoso' }, robotAuth);
  const [after] = await get('/api/people', admin);
  assert.deepEqual([after.last_seen, after.last_seen_robot], ['2026-12-09T10:05:00.000Z', 'Timo A']);

  assert.equal((await call('PUT', `/api/people/${id}`, { ...budi, greeting: 'Selamat pagi, Pak Budi!' })).status, 200);
  assert.equal((await call('DELETE', `/api/people/${id}/face`)).status, 200);
  list = await (await robotGet()).json();
  assert.deepEqual([list.people[0].face, list.people[0].greeting], [null, 'Selamat pagi, Pak Budi!']);
  assert.equal((await call('DELETE', `/api/people/${id}`)).status, 200);
  assert.deepEqual((await (await robotGet()).json()).people, []);
  assert.equal((await face(id, { model: 'sface-2021dec', vector })).status, 404); // enrolling someone just deleted
});

test('history CSV export: filters, mall scope, Excel-safe cells, login required', async () => {
  const admin = await loginAs('admin@x.id');
  const mallB = await loginAs('b@x.id');
  const csv = async (qs, who = admin) => {
    const r = await fetch(`${base}/api/events.csv?${qs}`, { headers: who });
    const bytes = Buffer.from(await r.arrayBuffer());
    return { status: r.status, type: r.headers.get('content-type'), disp: r.headers.get('content-disposition'), bom: bytes.subarray(0, 3).toString('hex'), text: bytes.toString('utf8').replace(/^\uFEFF/, '') };
  };
  await post('/api/robot/events', event('conversation', 'info', { question: '=HYPERLINK("x")', answer: 'Lantai 2; dekat "lift"' }, '2026-12-09T03:00:00Z'), robotAuth);

  const all = await csv('type=conversation');
  assert.equal(all.status, 200);
  assert.match(all.type, /^text\/csv/);
  assert.match(all.disp, /attachment; filename="timo-riwayat-\d{4}-\d{2}-\d{2}\.csv"/);
  assert.equal(all.bom, 'efbbbf'); // Excel needs it to read UTF-8
  assert.ok(all.text.startsWith('Waktu (waktu mall);Mall;Robot;Jenis'));
  const line = all.text.split('\r\n').find((l) => l.includes('HYPERLINK'));
  assert.ok(line.startsWith('2026-12-09 10:00:00;')); // WIB
  assert.ok(line.includes(`;"'=HYPERLINK(""x"")";"Lantai 2; dekat ""lift""";`)); // quoted, and not run as a formula
  assert.ok(!all.text.split('\r\n').slice(1).some((l) => l && !l.includes(';conversation;')));

  // a manager of mall B sees none of mall A's rows
  assert.ok(!(await csv('type=conversation', mallB)).text.includes('HYPERLINK'));
  assert.equal((await csv('', {})).status, 401);
});

test('known-people CSV: report fields only, never the face fingerprint; managers and admin only', async () => {
  const admin = await loginAs('admin@x.id');
  const staff = await loginAs('staff@x.id');
  const { id } = await (await fetch(`${base}/api/people`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...admin },
    body: JSON.stringify({ name: 'Dewi Lestari', title: 'Bu', role: 'tamu VIP', note: '', greeting: '', consent: true }) })).json();
  const vector = Array.from({ length: 128 }, (_, i) => 0.123456 + i / 1000);
  assert.equal((await post(`/api/robot/people/${id}/face`, { model: 'sface-2021dec', vector, samples: 5, at: '2026-12-09T03:00:00Z' }, robotAuth)).status, 200);

  const r = await fetch(`${base}/api/people.csv`, { headers: admin });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /timo-orang-dikenal-/);
  const text = await r.text();
  assert.ok(text.startsWith('Nama;Panggilan;Peran'));
  assert.ok(text.includes('Dewi Lestari;Bu;tamu VIP;;;Nama dan peran saja;Terdaftar;2026-12-09 10:00:00;Timo A;')); // admin: WIB
  assert.ok(!/vector|sface|0\.123456|0\.124456/.test(text)); // no fingerprint numbers, no model
  assert.equal((await fetch(`${base}/api/people.csv`, { headers: staff })).status, 403);
  assert.equal((await fetch(`${base}/api/people.csv`)).status, 401);
});

test('lanes: robot GET, editor PUT with validation and 409, board_tracks from the map upload, lanes_applied', async () => {
  const [admin, managerB, staff] = [await loginAs('admin@x.id'), await loginAs('b@x.id'), await loginAs('staff@x.id')];
  const robotGet = () => fetch(`${base}/api/robot/lanes`, { headers: robotAuth });
  const put = (body, who = admin) => fetch(`${base}/api/robots/${robotA.id}/lanes`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...who }, body: JSON.stringify(body) });
  // 64 × 48 px at 0.1 m: x from -3 to 3.4 m, y from -2 to 2.8 m
  const tracks = [{ id: 1, type: 0, start: { x: -1, y: 0 }, end: { x: 2, y: 0 } }, { id: 2, start: { x: 'x' }, end: {} }];
  assert.equal((await post('/api/robot/map', map({ resolution: 0.1, origin: { x: -3, y: -2, yaw: 0 }, board_tracks: tracks, dock: { x: 0.1, y: 0, yaw: 0.02 } }), robotAuth)).status, 200);

  assert.equal((await robotGet()).status, 200);
  assert.deepEqual(await (await robotGet()).json(), { map_name: 'lantai1', updated_at: null, enabled: false, nodes: [], edges: [], routes: null });
  assert.equal((await fetch(`${base}/api/robot/lanes`, { headers: { Authorization: 'Bearer salah' } })).status, 401);

  let m = await get(`/api/robots/${robotA.id}/map`, admin);
  assert.deepEqual(m.board_tracks, [tracks[0]]); // the malformed one is dropped, the map is still taken
  assert.deepEqual(m.dock, { x: 0.1, y: 0, yaw: 0.02 });
  assert.equal(m.lanes.updated_at, null);
  assert.equal(m.lanes_applied, null);

  const nodes = [{ id: 'n1', x: -1, y: 0 }, { id: 'n2', x: 1.5, y: 0 }, { id: 'n3', x: 1.5, y: 2 }];
  const edges = [{ id: 'e1', from: 'n1', to: 'n2' }, { id: 'e2', from: 'n2', to: 'n3', spacing: 0.5 }]; // spacing: m between the robot's waypoints, optional
  const good = { base_updated_at: null, enabled: true, nodes, edges };
  for (const bad of [
    { ...good, edges: [...edges, { id: 'e3', from: 'n3', to: 'n9' }] }, // to a missing node
    { ...good, edges: [...edges, { id: 'e3', from: 'n3', to: 'n3' }] }, // to itself
    { ...good, edges: [...edges, { id: 'e3', from: 'n2', to: 'n1' }] }, // the same lane again, reversed
    { ...good, nodes: [...nodes, { id: 'n1', x: 0, y: 0 }] }, // duplicate node id
    { ...good, nodes: [...nodes, { id: 'n4', x: 50, y: 0 }] }, // outside the map
    { ...good, nodes: [...nodes, { id: 'n4', x: null, y: 0 }] },
    { ...good, enabled: 'ya' },
    ...[0.2, 6, '1', true].map((spacing) => ({ ...good, edges: [edges[0], { ...edges[1], spacing }] })), // spacing 0.3–5 m
    ...[{}, [{ from: 'Lobi' }], [{ from: '', to: 'Toilet' }], [{ from: 'x'.repeat(81), to: '*' }], [{ from: 1, to: '*' }], Array(51).fill({ from: '*', to: 'Dock' })]
      .map((routes) => ({ ...good, routes })), // routes: ≤ 50 of {from, to}, names 1–80 characters or "*"
    { ...good, nodes: Array.from({ length: 501 }, (_, i) => ({ id: `n${i}`, x: 0, y: 0 })), edges: [] },
  ]) assert.equal((await put(bad)).status, 400, JSON.stringify(bad).slice(0, 120));
  assert.equal((await put(good, staff)).status, 403);
  assert.equal((await put(good, managerB)).status, 403); // another mall's robot

  const saved = await (await put(good)).json();
  assert.ok(saved.updated_at);
  assert.deepEqual(await (await robotGet()).json(), { map_name: 'lantai1', updated_at: saved.updated_at, enabled: true, nodes, edges, routes: null }); // no routes = lanes for every trip
  assert.equal((await put(good)).status, 409); // base_updated_at null is stale now
  assert.equal((await put({ ...good, base_updated_at: saved.updated_at, enabled: false })).status, 200);
  assert.equal((await (await robotGet()).json()).enabled, false);
  // routes: kept as given (trimmed); [] = no trip uses the lanes; null again = every trip
  let r = await (await put({ ...good, base_updated_at: (await (await robotGet()).json()).updated_at, routes: [{ from: ' Lobi ', to: 'Toilet' }, { from: '*', to: 'Dock' }] })).json();
  assert.deepEqual((await (await robotGet()).json()).routes, [{ from: 'Lobi', to: 'Toilet' }, { from: '*', to: 'Dock' }]);
  r = await (await put({ ...good, base_updated_at: r.updated_at, routes: [] })).json();
  assert.deepEqual((await (await robotGet()).json()).routes, []);
  r = await (await put({ ...good, base_updated_at: r.updated_at, enabled: false, routes: null })).json();
  assert.equal((await (await robotGet()).json()).routes, null);

  // a new map upload keeps the lanes; one without board_tracks (older app) stores none
  assert.equal((await post('/api/robot/map', map({ resolution: 0.1, origin: { x: -3, y: -2, yaw: 0 } }), robotAuth)).status, 200);
  m = await get(`/api/robots/${robotA.id}/map`, admin);
  assert.equal(m.board_tracks, null);
  assert.equal(m.dock, null); // older app: no dock
  assert.deepEqual(m.lanes.nodes, nodes);

  await post('/api/robot/events', { ...event('lanes_applied', 'warning', { updated_at: saved.updated_at, ok: false, segments: 0, map_name: 'lantai1' }, '2026-12-09T05:00:00Z'),
    message: 'Gagal menulis jalur ke papan navigasi' }, robotAuth);
  m = await get(`/api/robots/${robotA.id}/map`, admin);
  assert.equal(m.lanes_applied.level, 'warning');
  assert.equal(m.lanes_applied.data.ok, false);
  assert.ok((await get('/api/events?type=lanes_applied', admin)).length >= 1); // in Riwayat too
});

test('lanes_applied with data.restored (undo to the board\'s own AlphaMap tracks) is kept as reported', async () => {
  const admin = await loginAs('admin@x.id');
  await post('/api/robot/events', { ...event('lanes_applied', 'info', { restored: true, ok: true, segments: 2, map_name: 'lantai1' }, '2026-12-09T06:00:00Z'),
    message: 'Jalur asli AlphaMap dikembalikan (2 ruas)' }, robotAuth);
  const m = await get(`/api/robots/${robotA.id}/map`, admin);
  assert.deepEqual(m.lanes_applied.data, { restored: true, ok: true, segments: 2, map_name: 'lantai1' }); // no updated_at: not an apply of a version
  assert.equal(m.lanes_applied.level, 'info');
  const [hist] = await get('/api/events?type=lanes_applied', admin);
  assert.equal(hist.data.restored, true); // Riwayat labels it "Jalur asli AlphaMap dikembalikan"
});

test('known people: visibility (what the robot may tell others) defaults to name, is validated, reaches the robot, and bumps updated_at', async () => {
  const admin = await loginAs('admin@x.id');
  const call = (method, path, body) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...admin }, body: JSON.stringify(body) });
  const robotList = async () => (await fetch(`${base}/api/robot/people`, { headers: robotAuth })).json();
  const rina = { name: 'Rina', title: 'Kak', role: 'staf', note: 'Sedang hamil, jangan diminta mengangkat barang', greeting: '', consent: true };

  assert.equal((await call('POST', '/api/people', { ...rina, visibility: 'semua' })).status, 400);
  const { id } = await (await call('POST', '/api/people', rina)).json(); // not sent: default
  const find = async () => (await robotList()).people.find((p) => p.id === id);
  assert.equal((await find()).visibility, 'name');

  const before = (await robotList()).updated_at;
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await call('PUT', `/api/people/${id}`, { ...rina, visibility: 'hidden' })).status, 200);
  assert.equal((await find()).visibility, 'hidden');
  assert.ok((await robotList()).updated_at > before); // the robot picks the change up
  assert.equal((await call('PUT', `/api/people/${id}`, { ...rina, visibility: 'Public' })).status, 400);
  assert.equal((await call('PUT', `/api/people/${id}`, { ...rina, note: 'Ruang kerja lantai 3' })).status, 200); // an older page without the field
  assert.equal((await find()).visibility, 'hidden'); // keeps what was stored
  assert.equal((await call('PUT', `/api/people/${id}`, { ...rina, visibility: 'public' })).status, 200);
  assert.equal((await find()).visibility, 'public');
  assert.ok((await (await fetch(`${base}/api/people.csv`, { headers: admin })).text()).includes('Rina;Kak;staf;Sedang hamil, jangan diminta mengangkat barang;;Nama, peran, dan keterangan;'));
});

test('robot settings: two-way sync (newer side wins), validation, 409, roles, and never in the status everyone sees', async () => {
  const [admin, managerB, staff] = [await loginAs('admin@x.id'), await loginAs('b@x.id'), await loginAs('staff@x.id')];
  const robotGet = async (headers = robotAuth) => { const r = await fetch(`${base}/api/robot/settings`, { headers }); return r.status === 200 ? r.json() : r.status; };
  const put = (body, who = admin) => fetch(`${base}/api/robots/${robotA.id}/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...who }, body: JSON.stringify(body) });
  const view = () => get(`/api/robots/${robotA.id}/settings`, admin);
  const mic = (o = {}) => ({ min_level: 500, noise_factor: 3, min_speech_ms: 240, end_silence_ms: 600, no_speech_ms: 7000, max_utterance_ms: 8000, ...o });
  const robotSettings = { persona: 'Kamu adalah Timo, pemandu mall.', quick_questions: 'Siapa kamu?', greet_visitors: true, listen_for_name: true,
    stt_engine: 'elevenlabs', stt_auto_language: true, stt_keyterms: 'Timo', mic_idle: mic(), mic_talk: mic({ min_level: 300, max_utterance_ms: 15000 }),
    face_match_threshold: 0.45, head_tilt_gain: 150, face_follow_mirror: false, face_style: 'kawaii', light_mode: false, debug_mode: false,
    dock_below: 20, leave_dock_at: 0, arrival_wait_sec: 10 };
  const beat = (settings, settings_updated_at) => post('/api/robot/events', event('heartbeat', 'info', { battery: 80, settings, settings_updated_at }), robotAuth);

  assert.equal((await fetch(`${base}/api/robots/${robotA.id}/settings`, { headers: admin })).status, 404); // nothing reported yet
  assert.deepEqual(await robotGet(), { updated_at: null, settings: {} });
  assert.equal(await robotGet({ Authorization: 'Bearer salah' }), 401);

  // first report: taken even without a stamp; a key the form does not know (sent by mistake) is never stored
  assert.equal((await beat({ ...robotSettings, claude_api_key: 'sk-rahasia' }, null)).status, 200);
  let v = await view();
  assert.deepEqual(v.settings, robotSettings);
  assert.equal(v.updated_at, null);
  assert.ok(v.reported_at);
  const status = (await get('/api/robots', staff)).find((r) => r.id === robotA.id).status;
  assert.equal(status.battery, 80);
  assert.ok(!('settings' in status) && !JSON.stringify(status).includes('pemandu mall')); // staff never get the settings

  // dashboard → robot
  for (const bad of [{ dock_below: 5 }, { stt_engine: 'siri' }, { claude_api_key: 'x' }, { mic_talk: { noise_factor: 20 } }, { greet_visitors: 'ya' }, { persona: 'x'.repeat(20001) }]) {
    assert.equal((await put({ base_updated_at: null, settings: bad })).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal((await put({ base_updated_at: null, settings: { dock_below: 25 } }, staff)).status, 403);
  assert.equal((await put({ base_updated_at: null, settings: { dock_below: 25 } }, managerB)).status, 403);
  const saved = await (await put({ base_updated_at: null, settings: { dock_below: 25, persona: 'Kamu Timo.', mic_talk: { end_silence_ms: 900 } } })).json();
  assert.ok(saved.updated_at);
  assert.equal(saved.applied, false);
  assert.deepEqual(saved.settings.mic_talk, mic({ min_level: 300, max_utterance_ms: 15000, end_silence_ms: 900 })); // the rest of the profile is kept
  let r = await robotGet();
  assert.equal(r.updated_at, saved.updated_at);
  assert.equal(r.settings.dock_below, 25);
  assert.equal((await put({ base_updated_at: null, settings: { dock_below: 30 } })).status, 409); // stale form

  // an older robot copy does not overwrite ours; the robot catching up to our version marks it applied
  await beat({ ...robotSettings, dock_below: 15 }, '2020-01-01T00:00:00Z');
  v = await view();
  assert.equal(v.settings.dock_below, 25);
  assert.equal(v.applied, false);
  await beat({ ...robotSettings, dock_below: 25, persona: 'Kamu Timo.' }, saved.updated_at);
  v = await view();
  assert.equal(v.applied, true);
  assert.equal(v.settings.mic_talk.end_silence_ms, 900);

  // a newer change made on the robot replaces ours, and a form opened before it gets 409
  const later = new Date(Date.parse(saved.updated_at) + 60_000).toISOString();
  await beat({ ...robotSettings, arrival_wait_sec: 30 }, later);
  v = await view();
  assert.equal(v.settings.arrival_wait_sec, 30);
  assert.equal(v.updated_at, later);
  assert.equal((await robotGet()).updated_at, later);
  assert.equal((await put({ base_updated_at: saved.updated_at, settings: { dock_below: 30 } })).status, 409);
  assert.equal((await put({ base_updated_at: later, settings: { dock_below: 30 } })).status, 200);

  // an updated robot app reports a new key while our copy is newer: the key is added, our values stay
  await beat({ ...robotSettings, dock_below: 15, christmas_always: true }, '2020-01-01T00:00:00Z');
  v = await view();
  assert.equal(v.settings.christmas_always, true);
  assert.equal(v.settings.dock_below, 30);
});

test('map refresh: asks only that robot over its live socket ({"type":"map_requested"}); 409 when offline', async () => {
  const staff = await loginAs('staff@x.id'); // mall A
  const other = createRobot(db, { mall_id: mallA, name: 'Timo A3' });
  const refresh = (id, who = staff) => fetch(`${base}/api/robots/${id}/map/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...who }, body: '{}' });
  assert.equal((await refresh(other.id)).status, 409); // not connected
  const [wsA, wsOther] = [await wsOpen(robotA.token), await wsOpen(other.token)];
  assert.equal((await refresh(robotA.id)).status, 200);
  await until(() => wsA.rx.includes(Buffer.concat([Buffer.from([0x81, 24]), Buffer.from('{"type":"map_requested"}')])));
  await sleep(100);
  assert.equal(wsOther.rx.length, 0);
  assert.equal((await refresh(robotA.id, await loginAs('b@x.id'))).status, 403); // mall B's manager
  wsA.sock.destroy(); wsOther.sock.destroy();
  await sleep(50);
});

test('spots and lanes: a save nudges the robot over its live socket ({"type":"spots_changed"} / "lanes_changed")', async () => {
  const admin = await loginAs('admin@x.id');
  const ws = await wsOpen(robotA.token);
  const frame = (type) => Buffer.concat([Buffer.from([0x81, type.length + 11]), Buffer.from(`{"type":"${type}"}`)]);
  const cur = await (await fetch(`${base}/api/robot/spots`, { headers: robotAuth })).json();
  const r = await fetch(`${base}/api/robots/${robotA.id}/spots`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...admin },
    body: JSON.stringify({ base_updated_at: cur.updated_at, spots: [] }) }); // earlier tests left spots outside this map
  assert.equal(r.status, 200, await r.clone().text());
  await until(() => ws.rx.includes(frame('spots_changed')));
  const lanes = await (await fetch(`${base}/api/robots/${robotA.id}/map`, { headers: admin })).json();
  const l = await fetch(`${base}/api/robots/${robotA.id}/lanes`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...admin },
    body: JSON.stringify({ base_updated_at: lanes.lanes.updated_at, enabled: false, nodes: [], edges: [] }) });
  assert.equal(l.status, 200, await l.clone().text());
  await until(() => ws.rx.includes(frame('lanes_changed')));
  ws.sock.destroy();
  await sleep(50);
});

test('robot settings: a save nudges that robot over its live socket ({"type":"settings_changed"}), nobody else', async () => {
  const admin = await loginAs('admin@x.id');
  const other = createRobot(db, { mall_id: mallA, name: 'Timo A2' });
  const [wsA, wsOther] = [await wsOpen(robotA.token), await wsOpen(other.token)];
  assert.deepEqual([wsA.status, wsOther.status], [101, 101]);
  const nudge = Buffer.concat([Buffer.from([0x81, 27]), Buffer.from('{"type":"settings_changed"}')]);
  const save = async (dock) => {
    const { updated_at } = await get(`/api/robots/${robotA.id}/settings`, admin);
    const r = await fetch(`${base}/api/robots/${robotA.id}/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...admin }, body: JSON.stringify({ base_updated_at: updated_at, settings: { dock_below: dock } }) });
    assert.equal(r.status, 200);
  };
  await save(35);
  await until(() => wsA.rx.includes(nudge));
  await sleep(100);
  assert.equal(wsOther.rx.length, 0);
  wsA.sock.destroy(); wsOther.sock.destroy();
  await sleep(50);
  await save(40); // robot offline: still saved, nothing to send
  assert.equal((await (await fetch(`${base}/api/robot/settings`, { headers: robotAuth })).json()).settings.dock_below, 40);
});
