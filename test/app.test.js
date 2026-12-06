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

test('patrol warnings count as alerts, patrol info does not', async () => {
  const admin = await loginAs('admin@x.id');
  await post('/api/robot/events', { ...event('patrol', 'info'), message: 'Patroli dimulai: A → B' }, robotAuth);
  await post('/api/robot/events', { ...event('patrol', 'warning'), message: 'Patroli berhenti: baterai lemah' }, robotAuth);
  const alerts = await get(`/api/events?alerts=1&type=patrol&mall_id=${mallA}`, admin);
  assert.deepEqual(alerts.map((e) => e.message), ['Patroli berhenti: baterai lemah']);
});
