import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { now, sha256, newToken, fail, checkPassword, hashPassword, createMall, createUser, createRobot } from './db.js';
import { acceptWebSocket } from './ws.js';
import '../public/mapmath.js'; // defines globalThis.MapMath, the same map scale the browser uses
import '../public/robotsettings.js'; // defines globalThis.RobotSettings: keys and ranges, the same ones the settings form uses

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/mapmath.js': ['mapmath.js', 'text/javascript; charset=utf-8'],
  '/robotsettings.js': ['robotsettings.js', 'text/javascript; charset=utf-8'],
};
const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const LEVELS = ['info', 'warning', 'alert'];
const OFFLINE_MS = 3 * 60_000; // contract: no heartbeat for over 3 minutes = offline
const SESSION_DAYS = 30;
const LOGIN_WINDOW_MS = 15 * 60_000;
const OFF = "(m.utc_offset || ' minutes')"; // shifts UTC to the mall's local time in SQLite date functions
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const BATTERY_DAYS = 7;
const MAP_LIMIT = 8 * 1024 * 1024; // contract: a map upload is at most 8 MB
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const BATTERY_EVERY_MS = 5 * 60_000;
const POSE_MAX_PER_S = 15; // the robot sends 5/s while moving; frames beyond this are ignored
const QKEY = "lower(trim(json_extract(e.data, '$.question')))"; // how questions are grouped: "Di mana toilet? " = "di mana toilet?"
const EVENT_SELECT = `SELECT e.id, e.robot_id, r.name AS robot_name, e.mall_id, m.name AS mall_name, e.type, e.level,
  e.message, e.data, e.at, e.ack_by, e.ack_at FROM events e JOIN robots r ON r.id = e.robot_id JOIN malls m ON m.id = e.mall_id`;

const CSV_MAX = 100_000; // shortcut: one export is built in memory (~30 MB at most); stream it if a mall ever needs more rows
/** ";" because Excel with Indonesian regional settings splits columns on it. Text a visitor said can start with = + - @,
 *  which Excel would run as a formula, so such cells get a leading apostrophe. */
const csvCell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const isAdmin = (u) => u.role === 'admin';
const rowEvent = (r) => ({ ...r, data: JSON.parse(r.data) });
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const spotOut = (s, name) => ({ name, x: s.x, y: s.y, rotation: finite(s.rotation) ? s.rotation : 0, home: s.home === true,
  note: typeof s.note === 'string' ? s.note.trim().slice(0, 500) : '', patrol: s.patrol !== false }); // robots before 0.26.0 send no patrol: all spots
const LANE_ID = /^[A-Za-z0-9_-]{1,20}$/;
/** Validates a lane network from the editor: nodes inside the map, edges between existing nodes, no loops or duplicates. */
function checkLanes(map, b) {
  if (typeof b.enabled !== 'boolean') fail(400, 'enabled harus true atau false');
  if (!Array.isArray(b.nodes) || b.nodes.length > 500) fail(400, 'nodes harus daftar (paling banyak 500)');
  if (!Array.isArray(b.edges) || b.edges.length > 1000) fail(400, 'edges harus daftar (paling banyak 1000)');
  const ids = new Set();
  const nodes = b.nodes.map((n) => {
    if (!LANE_ID.test(n?.id ?? '') || ids.has(n.id)) fail(400, 'Setiap node butuh id unik (huruf, angka, _ atau -)');
    ids.add(n.id);
    if (!finite(n.x) || !finite(n.y)) fail(400, `Posisi node ${n.id} tidak valid`);
    if (!MapMath.inside(map, MapMath.mapToPixel(map, n.x, n.y))) fail(400, `Node ${n.id} ada di luar peta`);
    return { id: n.id, x: n.x, y: n.y };
  });
  const edgeIds = new Set();
  const pairs = new Set();
  const edges = b.edges.map((e) => {
    if (!LANE_ID.test(e?.id ?? '') || edgeIds.has(e.id)) fail(400, 'Setiap ruas butuh id unik (huruf, angka, _ atau -)');
    edgeIds.add(e.id);
    if (!ids.has(e.from) || !ids.has(e.to)) fail(400, `Ruas ${e.id} menunjuk node yang tidak ada`);
    if (e.from === e.to) fail(400, `Ruas ${e.id} tersambung ke dirinya sendiri`);
    const pair = [e.from, e.to].sort().join(' ');
    if (pairs.has(pair)) fail(400, `Ruas ${e.id} dobel: ${e.from} dan ${e.to} sudah tersambung`); // both directions are one lane
    pairs.add(pair);
    if (e.spacing != null && !(finite(e.spacing) && e.spacing >= 0.3 && e.spacing <= 5)) fail(400, `Jarak antar titik ruas ${e.id} harus 0,3–5 m`);
    return { id: e.id, from: e.from, to: e.to, ...(e.spacing != null && { spacing: e.spacing }) }; // no spacing = the robot's 1 m
  });
  // routes: null = lanes for every trip; [] = for none; each {from, to} works both ways, "*" = anywhere
  const routeName = (s) => typeof s === 'string' && s.trim().length >= 1 && s.trim().length <= 80;
  if (b.routes != null && (!Array.isArray(b.routes) || b.routes.length > 50 || !b.routes.every((r) => routeName(r?.from) && routeName(r?.to)))) {
    fail(400, 'routes harus daftar (paling banyak 50) berisi {from, to}: nama lokasi 1–80 karakter atau "*"');
  }
  return { nodes, edges, routes: b.routes?.map((r) => ({ from: r.from.trim(), to: r.to.trim() })) ?? null };
}

/** The editable fields of a known person; name is required. */
function personFields(b) {
  const text = (v, max, label) => {
    const s = v == null ? '' : typeof v === 'string' ? v.trim() : fail(400, `${label} harus teks`);
    return s.length > max ? fail(400, `${label} paling panjang ${max} karakter`) : s;
  };
  const name = text(b.name, 100, 'Nama');
  if (!name) fail(400, 'Nama wajib diisi');
  // missing = not sent (an older page): a new person gets the default "name", an edit keeps what was stored
  if (b.visibility != null && !VISIBILITY.includes(b.visibility)) fail(400, 'Izin harus public, name, atau hidden');
  return { name, title: text(b.title, 20, 'Panggilan'), role: text(b.role, 60, 'Peran'), note: text(b.note, 500, 'Keterangan untuk AI'),
    greeting: text(b.greeting, 200, 'Sapaan khusus'), visibility: b.visibility ?? null };
}
const VISIBILITY = ['public', 'name', 'hidden'];
const VISIBILITY_LABEL = { public: 'Nama, peran, dan keterangan', name: 'Nama dan peran saja', hidden: 'Jangan disebut' };
const readSpots =(json) => JSON.parse(json).map((s) => ({ note: '', patrol: true, ...s })); // older spots have no note (v0.6.0) or patrol
const shiftDay = (day, n) => new Date(Date.parse(day) + n * 86400_000).toISOString().slice(0, 10);

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function readJson(req, limit = 64 * 1024) {
  if (Number(req.headers['content-length']) > limit) fail(413, 'Data terlalu besar'); // refuse before reading megabytes
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) fail(413, 'Data terlalu besar');
    chunks.push(c);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    fail(400, 'Isi harus objek JSON');
  }
}

export function createApp(db, { retentionDays = 365 } = {}) {
  const clients = new Set(); // open live-update streams (SSE)
  const loginFails = new Map();
  // latest live position per robot (WebSocket /api/robot/live, 5/s per moving robot): memory only, never written to SQLite
  const poses = new Map();
  const live = new Map(); // robot id → its open live connection
  const timers = [
    setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25_000), // keeps proxies/tunnels from closing idle streams
    setInterval(cleanup, 6 * 3600_000),
  ];
  timers.forEach((t) => t.unref());
  cleanup();

  function cleanup() {
    db.prepare('DELETE FROM events WHERE at < ?').run(new Date(Date.now() - retentionDays * 86400_000).toISOString());
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
    db.prepare('DELETE FROM battery_samples WHERE at < ?').run(new Date(Date.now() - BATTERY_DAYS * 86400_000).toISOString());
    loginFails.clear();
  }

  /** mallId null = every client (the people list is shared by all malls). */
  function broadcast(mallId, msg) {
    const line = `data: ${JSON.stringify(msg)}\n\n`;
    for (const c of clients) if (mallId === null || isAdmin(c.user) || c.user.mall_id === mallId) c.res.write(line);
  }

  const eventById = (id) => rowEvent(db.prepare(`${EVENT_SELECT} WHERE e.id = ?`).get(id));

  // ---------- robot → dashboard ----------

  function robotFromToken(req) {
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1];
    return (token && db.prepare('SELECT id, mall_id, name FROM robots WHERE token_hash = ?').get(sha256(token))) || fail(401, 'Token robot tidak dikenal');
  }

  async function ingest(req, res) {
    const robot = robotFromToken(req);
    // heartbeats carry the robot's settings (v0.17.0): a 20 000-character persona in a non-Latin script can pass 64 KB
    const b = await readJson(req, 256 * 1024);
    const type = typeof b.type === 'string' ? b.type.trim() : '';
    if (!/^[a-z0-9_]{1,64}$/.test(type)) fail(400, 'type tidak valid');
    const level = LEVELS.includes(b.level) ? b.level : 'info'; // never drop an alert over a bad level
    const received = now();
    const t = Date.parse(b.at);
    const at = Number.isNaN(t) ? received : new Date(t).toISOString();
    const data = b.data && typeof b.data === 'object' && !Array.isArray(b.data) ? b.data : {};
    const message = String(b.message ?? '').slice(0, 2000);
    const deviceId = typeof b.robot_id === 'string' ? b.robot_id.slice(0, 64) : null;
    const reportedName = typeof b.robot_name === 'string' ? b.robot_name.slice(0, 100) : null;
    db.prepare('UPDATE robots SET last_seen = ?, device_id = COALESCE(?, device_id), reported_name = COALESCE(?, reported_name) WHERE id = ?')
      .run(received, deviceId, reportedName, robot.id);

    if (type === 'heartbeat') { // status only; 1440 a day per robot would bury the history
      const version = typeof data.app_version === 'string' ? data.app_version.slice(0, 32) : null;
      // the settings go to their own table: the status reaches every user of the mall (staff too), and the persona is long
      const { settings, settings_updated_at: settingsAt, ...status } = data;
      db.prepare('UPDATE robots SET status = ?, app_version = COALESCE(?, app_version) WHERE id = ?').run(JSON.stringify(status), version, robot.id);
      if (settings && typeof settings === 'object' && !Array.isArray(settings)) takeRobotSettings(robot, settings, settingsAt);
      // battery 0 means "no reading yet" in the app contract, so it is not a sample
      if (typeof data.battery === 'number' && data.battery > 0) {
        const last = db.prepare('SELECT MAX(at) AS at FROM battery_samples WHERE robot_id = ?').get(robot.id).at;
        if (!last || Date.parse(received) - Date.parse(last) >= BATTERY_EVERY_MS) {
          db.prepare('INSERT INTO battery_samples (robot_id, at, battery, charging) VALUES (?, ?, ?, ?)')
            .run(robot.id, received, Math.min(100, Math.round(data.battery)), data.charging ? 1 : 0);
        }
      }
      broadcast(robot.mall_id, { kind: 'robot', robot_id: robot.id });
      return send(res, 200, { ok: true });
    }
    const id = db.prepare('INSERT INTO events (robot_id, mall_id, type, level, message, data, at, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(robot.id, robot.mall_id, type, level, message, JSON.stringify(data), at, received).lastInsertRowid;
    broadcast(robot.mall_id, { kind: 'event', event: eventById(id) });
    if (type === 'position_ok') { // the robot found itself again: its open "position lost" cards are done
      for (const { id: lost } of db.prepare("SELECT id FROM events WHERE robot_id = ? AND type = 'position_lost' AND ack_at IS NULL").all(robot.id)) {
        db.prepare('UPDATE events SET ack_by = ?, ack_at = ? WHERE id = ?').run('Robot (posisi ditemukan)', received, lost);
        broadcast(robot.mall_id, { kind: 'event', event: eventById(lost) });
      }
    }
    if (type === 'person_seen' && typeof data.person_id === 'string'
      && db.prepare('UPDATE people SET last_seen = ?, last_seen_robot = ? WHERE id = ? AND (last_seen IS NULL OR last_seen < ?)')
        .run(at, robot.name, data.person_id, at).changes) broadcast(null, { kind: 'people' });
    send(res, 200, { ok: true, id: Number(id) });
  }

  // ---------- people the robots recognise (one list for all robots; each robot replaces its own with it every 60 s) ----------

  const peopleUpdatedAt = () => db.prepare("SELECT value FROM settings WHERE key = 'people_updated_at'").get()?.value ?? null;
  function peopleChanged() {
    db.prepare("INSERT INTO settings (key, value) VALUES ('people_updated_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(now());
    broadcast(null, { kind: 'people' });
  }

  /** GET /api/robot/people: the whole list, face vectors included (robots only). */
  function robotPeople(req, res) {
    robotFromToken(req);
    const people = db.prepare('SELECT id, name, title, role, note, greeting, visibility, face FROM people ORDER BY name COLLATE NOCASE').all().map((p) => {
      const f = p.face && JSON.parse(p.face);
      return { ...p, face: f ? { model: f.model, vector: f.vector, enrolled_at: f.enrolled_at, robot_name: f.robot_name } : null };
    });
    send(res, 200, { updated_at: peopleUpdatedAt(), people });
  }

  /** POST /api/robot/people/:id/face: a robot enrolled this person's face (staff menu → Kenali orang). Replaces any earlier face. */
  async function enrollFace(req, res, id) {
    const robot = robotFromToken(req);
    const b = await readJson(req);
    if (!db.prepare('SELECT 1 FROM people WHERE id = ?').get(id)) fail(404, 'Orang ini sudah dihapus di dashboard');
    if (typeof b.model !== 'string' || !b.model.trim() || b.model.length > 64) fail(400, 'model wajib diisi');
    if (!Array.isArray(b.vector) || b.vector.length < 64 || b.vector.length > 1024 || !b.vector.every(finite)) fail(400, 'vector harus berisi 64–1024 angka');
    const t = Date.parse(b.at);
    const face = { model: b.model.trim(), vector: b.vector, samples: Number.isInteger(b.samples) ? b.samples : null,
      enrolled_at: Number.isNaN(t) ? now() : new Date(t).toISOString(), robot_name: robot.name };
    db.prepare('UPDATE people SET face = ? WHERE id = ?').run(JSON.stringify(face), id);
    peopleChanged();
    send(res, 200, { ok: true });
  }

  /** POST /api/robot/map: the robot's current map image and saved spots. Only the latest per robot is kept. */
  async function ingestMap(req, res) {
    const robot = robotFromToken(req);
    const b = await readJson(req, MAP_LIMIT);
    const png = typeof b.image_png_base64 === 'string' ? Buffer.from(b.image_png_base64, 'base64') : Buffer.alloc(0);
    // width and height come from the PNG header, so the pixel maths never trusts a mismatched declared size
    if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('latin1', 12, 16) !== 'IHDR') fail(400, 'image_png_base64 harus PNG');
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    if (!width || !height || width > 20000 || height > 20000) fail(400, 'Ukuran gambar peta tidak valid');
    const resolution = b.resolution == null ? null : finite(b.resolution) && b.resolution > 0 ? b.resolution : fail(400, 'resolution tidak valid');
    const o = b.origin;
    const origin = o == null ? null : finite(o.x) && finite(o.y) ? { x: o.x, y: o.y, yaw: finite(o.yaw) ? o.yaw : 0 } : fail(400, 'origin tidak valid');
    // where the robot stands while charging (v0.25.4); a bad one is dropped like a bad track, not a refused map
    const d = b.dock;
    const dock = d && finite(d.x) && finite(d.y) ? { x: d.x, y: d.y, yaw: finite(d.yaw) ? d.yaw : 0 } : null;
    if (!Array.isArray(b.spots ?? []) || (b.spots ?? []).length > 500) fail(400, 'spots harus daftar (paling banyak 500)');
    const spots = (b.spots ?? []).map((s) => {
      if (!s || typeof s.name !== 'string' || !s.name.trim() || !finite(s.x) || !finite(s.y)) fail(400, 'Setiap spot butuh name, x, dan y');
      return spotOut(s, s.name.trim().slice(0, 100));
    });
    // tracks already on the navigation board (v0.12.0), kept as a read-only backup; null = the robot could not read them.
    // A malformed track is dropped rather than refusing the whole map.
    const pt = (p) => p && finite(p.x) && finite(p.y) && { x: p.x, y: p.y };
    const boardTracks = !Array.isArray(b.board_tracks) ? null : b.board_tracks.slice(0, 2000).flatMap((t) => {
      const start = pt(t?.start);
      const end = pt(t?.end);
      return start && end ? [{ id: t.id ?? null, type: t.type ?? null, start, end }] : [];
    });
    const stamp = b.spots_updated_at == null ? null : Date.parse(b.spots_updated_at);
    if (Number.isNaN(stamp)) fail(400, 'spots_updated_at tidak valid');
    // the robot's spots replace ours only if they changed after our last edit; an older app (no stamp) always replaces
    const cur = db.prepare('SELECT spots, spots_updated_at FROM robot_maps WHERE robot_id = ?').get(robot.id);
    const robotWins = !cur || stamp === null || !cur.spots_updated_at || stamp > Date.parse(cur.spots_updated_at);
    const received = now();
    const t = Date.parse(b.at);
    db.prepare(`INSERT INTO robot_maps (robot_id, map_name, image, width, height, resolution, origin, spots, spots_updated_at, board_tracks, dock, at, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (robot_id) DO UPDATE SET map_name = excluded.map_name, image = excluded.image,
      width = excluded.width, height = excluded.height, resolution = excluded.resolution, origin = excluded.origin, spots = excluded.spots,
      spots_updated_at = excluded.spots_updated_at, board_tracks = excluded.board_tracks, dock = excluded.dock, at = excluded.at, received_at = excluded.received_at`)
      .run(robot.id, typeof b.map_name === 'string' ? b.map_name.slice(0, 100) : null, png, width, height, resolution, origin && JSON.stringify(origin),
        robotWins ? JSON.stringify(spots) : cur.spots, robotWins ? (stamp === null ? null : new Date(stamp).toISOString()) : cur.spots_updated_at,
        boardTracks && JSON.stringify(boardTracks), dock && JSON.stringify(dock), Number.isNaN(t) ? received : new Date(t).toISOString(), received);
    db.prepare('UPDATE robots SET last_seen = ? WHERE id = ?').run(received, robot.id);
    broadcast(robot.mall_id, { kind: 'map', robot_id: robot.id });
    send(res, 200, { ok: true });
  }

  /**
   * GET /api/robot/live (WebSocket, robot token in the Authorization header): the robot's live position from the navigation board
   * (map frame), one JSON text frame {x, y, rotation, moving, at} every 200 ms while moving and every 5 s while still.
   * Each frame goes straight out on SSE; nothing is written to SQLite.
   */
  function upgrade(req, socket, head) {
    const path = new URL(req.url.replace(/^\/{2,}/, '/'), 'http://localhost').pathname.replace(/\/{2,}/g, '/');
    let robot;
    try {
      if (path !== '/api/robot/live') fail(404, '');
      robot = robotFromToken(req);
    } catch (e) {
      socket.end(`HTTP/1.1 ${e.status === 401 ? '401 Unauthorized' : '404 Not Found'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return socket.destroy();
    }
    live.get(robot.id)?.close(1000); // one connection per robot: the newest wins
    const recent = []; // receipt times within the last second, for the rate limit
    const conn = acceptWebSocket(req, socket, head, {
      onText(text) {
        const t = Date.now();
        while (recent.length && t - recent[0] > 1000) recent.shift();
        if (recent.length >= POSE_MAX_PER_S) return;
        recent.push(t);
        let b;
        try { b = JSON.parse(text); } catch { return; } // invalid frames are dropped quietly
        if (b && [b.x, b.y, b.rotation].every(finite)) acceptPose(robot, b);
      },
      onClose() { if (live.get(robot.id) === conn) live.delete(robot.id); },
    });
    if (conn) live.set(robot.id, conn);
  }

  function acceptPose(robot, b) {
    const t = Date.parse(b.at);
    const pose = { x: b.x, y: b.y, rotation: b.rotation, moving: b.moving === true, at: Number.isNaN(t) ? now() : new Date(t).toISOString(), received_ms: Date.now() };
    poses.set(robot.id, pose);
    broadcast(robot.mall_id, { kind: 'pose', robot_id: robot.id, pose: poseOut(pose) });
  }
  // age instead of a timestamp, so a browser whose clock is off still shows "n detik lalu" right
  const poseOut = ({ received_ms, ...p }) => ({ ...p, age_ms: Date.now() - received_ms });

  /** GET /api/robot/spots: the robot polls this and takes our spots when updated_at is newer than its own. */
  function robotSpots(req, res) {
    const robot = robotFromToken(req);
    const row = db.prepare('SELECT map_name, spots, spots_updated_at FROM robot_maps WHERE robot_id = ?').get(robot.id) ?? fail(404, 'Robot belum mengirim peta');
    send(res, 200, { map_name: row.map_name, updated_at: row.spots_updated_at, spots: readSpots(row.spots) });
  }

  // ---------- robot settings (two-way; the newer side wins, like spots) ----------

  /** A heartbeat's settings replace our copy only when the robot's change is newer than ours, or when we have none yet. */
  function takeRobotSettings(robot, settings, stampIn) {
    const t = stampIn == null ? null : Date.parse(stampIn);
    const stamp = t == null || Number.isNaN(t) ? null : new Date(t).toISOString();
    const cur = db.prepare('SELECT updated_at FROM robot_settings WHERE robot_id = ?').get(robot.id);
    const robotWins = !cur || (stamp !== null && (!cur.updated_at || stamp > cur.updated_at));
    if (robotWins) {
      db.prepare(`INSERT INTO robot_settings (robot_id, settings, updated_at, robot_updated_at, reported_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (robot_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at,
        robot_updated_at = excluded.robot_updated_at, reported_at = excluded.reported_at`)
        .run(robot.id, JSON.stringify(RobotSettings.pick(settings)), stamp, stamp, now());
    } else {
      // a newer robot app reports a key our copy never had: take it, or its form field never shows
      const ours = JSON.parse(db.prepare('SELECT settings FROM robot_settings WHERE robot_id = ?').get(robot.id).settings);
      const added = Object.entries(RobotSettings.pick(settings)).filter(([k]) => !(k in ours));
      db.prepare('UPDATE robot_settings SET settings = ?, robot_updated_at = ?, reported_at = ? WHERE robot_id = ?')
        .run(JSON.stringify({ ...ours, ...Object.fromEntries(added) }), stamp, now(), robot.id);
    }
  }

  /** GET /api/robot/settings: the robot polls this every 60 s and applies it when updated_at is newer than its own. */
  function robotSettings(req, res) {
    const row = db.prepare('SELECT settings, updated_at FROM robot_settings WHERE robot_id = ?').get(robotFromToken(req).id);
    send(res, 200, { updated_at: row?.updated_at ?? null, settings: row ? JSON.parse(row.settings) : {} });
  }

  /** The lane network of one robot, in the contract's shape; nothing drawn yet = updated_at null and empty lists. */
  function lanesOf(robotId) {
    const l = db.prepare('SELECT * FROM robot_lanes WHERE robot_id = ?').get(robotId);
    if (!l) {
      const map = db.prepare('SELECT map_name FROM robot_maps WHERE robot_id = ?').get(robotId);
      return { map_name: map?.map_name ?? null, updated_at: null, enabled: false, nodes: [], edges: [], routes: null };
    }
    return { map_name: l.map_name, updated_at: l.updated_at, enabled: l.enabled === 1, nodes: JSON.parse(l.nodes), edges: JSON.parse(l.edges), routes: l.routes ? JSON.parse(l.routes) : null };
  }

  /** GET /api/robot/lanes: the robot polls this every 60 s (and on "Terapkan jalur") and writes the lanes to its navigation board. */
  function robotLanes(req, res) {
    send(res, 200, lanesOf(robotFromToken(req).id));
  }

  // ---------- users and sessions ----------

  async function login(req, res) {
    const { email, password } = await readJson(req, 4096);
    const key = `${req.socket.remoteAddress}|${String(email).toLowerCase()}`;
    const f = loginFails.get(key);
    const recent = f && Date.now() - f.since < LOGIN_WINDOW_MS;
    if (recent && f.n >= 10) fail(429, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
    const u = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(String(email ?? '').trim());
    if (!u || !checkPassword(password ?? '', u.password_hash)) {
      const cur = recent ? f : { n: 0, since: Date.now() };
      cur.n++;
      loginFails.set(key, cur);
      fail(401, 'Email atau kata sandi salah');
    }
    loginFails.delete(key);
    const sid = newToken();
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(sha256(sid), u.id, new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString());
    const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '';
    send(res, 200, { ok: true }, { 'Set-Cookie': `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}` });
  }

  function currentUser(req) {
    const sid = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    return sid ? db.prepare(`SELECT u.id, u.email, u.name, u.role, u.mall_id FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha256(sid), now()) : undefined;
  }

  /** The mall a request may see: a user's own mall, or for the central admin the one asked for (null = all). */
  const scopeMall = (u, requested) => (isAdmin(u) ? (requested ? Number(requested) : null) : u.mall_id);
  const requireManager = (u) => u.role === 'staff' && fail(403, 'Tidak punya akses');
  const checkMall = (u, mallId) => !isAdmin(u) && u.mall_id !== mallId && fail(403, 'Tidak punya akses');

  // ---------- events and stats ----------

  function eventWhere(user, q) {
    const w = [];
    const p = [];
    const mall = scopeMall(user, q.get('mall_id'));
    if (mall != null) { w.push('e.mall_id = ?'); p.push(mall); }
    if (q.get('robot_id')) { w.push('e.robot_id = ?'); p.push(Number(q.get('robot_id'))); }
    if (q.get('type')) { // one type, or several separated by commas
      const types = q.get('type').split(',').filter(Boolean).slice(0, 20);
      w.push(`e.type IN (${types.map(() => '?').join(', ')})`);
      p.push(...types);
    }
    if (q.get('alerts')) w.push("e.level <> 'info'");
    if (q.get('unknown')) w.push("json_extract(e.data, '$.unknown') = 1");
    if (q.get('spot')) { w.push("json_extract(e.data, '$.spot') = ?"); p.push(q.get('spot')); }
    if (q.get('question')) { w.push(`${QKEY} = lower(trim(?))`); p.push(q.get('question')); }
    if (q.get('hour')) {
      const h = Number(q.get('hour'));
      if (!Number.isInteger(h) || h < 0 || h > 23) fail(400, 'Jam tidak valid');
      w.push(`CAST(strftime('%H', e.at, ${OFF}) AS INTEGER) = ?`);
      p.push(h);
    }
    const term = (q.get('q') || '').trim().slice(0, 100);
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      w.push(`(${['e.message', "json_extract(e.data, '$.question')", "json_extract(e.data, '$.answer')", "json_extract(e.data, '$.spot')"]
        .map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')})`);
      p.push(like, like, like, like);
    }
    for (const [key, op, pad] of [['from', '>=', -1], ['to', '<=', 2]]) {
      const day = q.get(key);
      if (!day) continue;
      if (!DAY.test(day)) fail(400, 'Tanggal tidak valid');
      // the cheap UTC bound uses the index; the local-date bound is exact
      w.push(`e.at ${op === '>=' ? '>=' : '<'} ?`, `date(e.at, ${OFF}) ${op} ?`);
      p.push(shiftDay(day, pad), day);
    }
    return { where: w.length ? `WHERE ${w.join(' AND ')}` : '', params: p };
  }

  function listEvents(user, q) {
    const { where, params } = eventWhere(user, q);
    const before = Number(q.get('before'));
    const limit = Math.min(Math.max(Number(q.get('limit')) || 100, 1), 500);
    const cond = before ? `${where ? `${where} AND` : 'WHERE'} e.id < ${before}` : where;
    return db.prepare(`${EVENT_SELECT} ${cond} ORDER BY e.id DESC LIMIT ${limit}`).all(...params).map(rowEvent);
  }

  /** GET /api/events.csv: the same filters as Riwayat, every matching row (newest first), for Excel or Google Sheets. */
  function eventsCsv(user, q, res) {
    const { where, params } = eventWhere(user, q);
    const local = (col) => `strftime('%Y-%m-%d %H:%M:%S', ${col}, ${OFF})`;
    const rows = db.prepare(`SELECT ${local('e.at')} AS at, m.name AS mall, r.name AS robot, e.type, e.level, e.message,
      json_extract(e.data, '$.question') AS question, json_extract(e.data, '$.answer') AS answer, json_extract(e.data, '$.spot') AS spot,
      e.ack_by, CASE WHEN e.ack_at IS NULL THEN NULL ELSE ${local('e.ack_at')} END AS ack_at, e.data
      FROM events e JOIN robots r ON r.id = e.robot_id JOIN malls m ON m.id = e.mall_id ${where} ORDER BY e.id DESC LIMIT ${CSV_MAX}`).all(...params);
    sendCsv(res, 'riwayat', ['Waktu (waktu mall)', 'Mall', 'Robot', 'Jenis', 'Level', 'Pesan', 'Pertanyaan', 'Jawaban', 'Tujuan', 'Ditangani oleh', 'Ditangani pada', 'Data lengkap (JSON)'],
      rows.map((r) => [r.at, r.mall, r.robot, r.type, r.level, r.message, r.question, r.answer, r.spot, r.ack_by, r.ack_at, r.data]));
  }

  /** GET /api/people.csv: the known-people list as a report. Never the face fingerprint (biometric data, UU PDP):
   *  a full backup including it is the database backup (deploy/mac/backup.sh), not an export. */
  function peopleCsv(user, res) {
    requireManager(user);
    const offset = (user.mall_id && db.prepare('SELECT utc_offset FROM malls WHERE id = ?').get(user.mall_id)?.utc_offset) || 420;
    const zone = { 420: 'WIB', 480: 'WITA', 540: 'WIT' }[offset];
    const local = (iso) => (iso ? new Date(Date.parse(iso) + offset * 60_000).toISOString().slice(0, 19).replace('T', ' ') : '');
    const rows = db.prepare('SELECT * FROM people ORDER BY name COLLATE NOCASE').all().map((p) => {
      const f = p.face && JSON.parse(p.face);
      return [p.name, p.title, p.role, p.note, p.greeting, VISIBILITY_LABEL[p.visibility], f ? 'Terdaftar' : 'Belum didaftarkan', local(f?.enrolled_at), f?.robot_name,
        local(p.consent_at), p.consent_by, local(p.last_seen), p.last_seen_robot];
    });
    sendCsv(res, 'orang-dikenal', ['Nama', 'Panggilan', 'Peran', 'Keterangan untuk AI', 'Sapaan khusus', 'Boleh diceritakan ke orang lain', 'Wajah', `Wajah didaftarkan (${zone})`,
      'Didaftarkan lewat robot', `Persetujuan dicatat (${zone})`, 'Persetujuan dicentang oleh', `Terakhir terlihat (${zone})`, 'Terakhir terlihat oleh robot'], rows);
  }

  function sendCsv(res, name, head, rows) {
    const csv = [head, ...rows].map((row) => row.map(csvCell).join(';')).join('\r\n');
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="timo-${name}-${now().slice(0, 10)}.csv"` });
    res.end(`﻿${csv}\r\n`); // the BOM makes Excel read UTF-8 (é, emoji) correctly
  }

  function stats(user, q) {
    const { where, params } = eventWhere(user, q);
    const W = `FROM events e JOIN malls m ON m.id = e.mall_id ${where ? `${where} AND` : 'WHERE'}`;
    const all = (sql) => db.prepare(sql).all(...params);
    const Q = QKEY;
    const SPOT = "json_extract(e.data, '$.spot')";
    // per mall, because each mall adds the answer to its own robots' info; asks before it was resolved no longer count
    const UNKNOWN = `FROM events e JOIN malls m ON m.id = e.mall_id
      LEFT JOIN resolved_questions rq ON rq.mall_id = e.mall_id AND rq.question = ${Q} ${where ? `${where} AND` : 'WHERE'}
      (rq.resolved_at IS NULL OR e.at > rq.resolved_at) AND`;
    const mall = scopeMall(user, q.get('mall_id'));
    return {
      daily: all(`SELECT date(e.at, ${OFF}) AS day, SUM(e.type = 'greeting') AS greetings, SUM(e.type = 'conversation') AS conversations,
        SUM(e.type = 'trip') AS trips ${W} e.type IN ('greeting', 'conversation', 'trip') GROUP BY day ORDER BY day`),
      hours: all(`SELECT CAST(strftime('%H', e.at, ${OFF}) AS INTEGER) AS hour, COUNT(*) AS n
        ${W} e.type IN ('greeting', 'conversation') GROUP BY hour ORDER BY hour`),
      top_questions: all(`SELECT ${Q} AS question, COUNT(*) AS n, MAX(e.at) AS last_at
        ${W} e.type = 'conversation' AND ${Q} <> '' GROUP BY 1 ORDER BY n DESC, last_at DESC LIMIT 20`),
      unknown_questions: all(`SELECT e.mall_id, m.name AS mall_name, ${Q} AS question, COUNT(*) AS n, MAX(e.at) AS last_at
        ${UNKNOWN} e.type = 'conversation' AND json_extract(e.data, '$.unknown') = 1 AND ${Q} <> ''
        GROUP BY e.mall_id, 3 ORDER BY n DESC, last_at DESC LIMIT 50`),
      resolved_questions: db.prepare(`SELECT rq.mall_id, m.name AS mall_name, rq.question, rq.resolved_by, rq.resolved_at
        FROM resolved_questions rq JOIN malls m ON m.id = rq.mall_id ${mall == null ? '' : 'WHERE rq.mall_id = ?'}
        ORDER BY rq.resolved_at DESC LIMIT 30`).all(...(mall == null ? [] : [mall])),
      spots: all(`SELECT ${SPOT} AS spot, COUNT(*) AS n, SUM(json_extract(e.data, '$.result') = 'arrived') AS arrived
        ${W} e.type = 'trip' AND ${SPOT} IS NOT NULL GROUP BY 1 ORDER BY n DESC LIMIT 20`),
    };
  }

  // ---------- browser API ----------

  async function api(req, res, path, q) {
    // JSON-only writes also stop cross-site form posts (CSRF): browsers can't send this type cross-site without CORS
    if (req.method !== 'GET' && !/^application\/json/i.test(req.headers['content-type'] || '')) fail(415, 'Harus JSON');
    if (path === '/api/login' && req.method === 'POST') return login(req, res);
    const user = currentUser(req);
    if (!user) fail(401, 'Silakan masuk');
    const M = req.method;
    let m;

    if (path === '/api/logout' && M === 'POST') {
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash = ?').run(user.id, sha256(/sid=([^;]+)/.exec(req.headers.cookie)[1]));
      return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
    }
    if (path === '/api/me' && M === 'GET') return send(res, 200, user);
    if (path === '/api/me/password' && M === 'POST') {
      const b = await readJson(req, 4096);
      const { password_hash } = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
      if (!checkPassword(b.old ?? '', password_hash)) fail(400, 'Kata sandi lama salah');
      if (String(b.new ?? '').length < 8) fail(400, 'Kata sandi minimal 8 karakter');
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(b.new)), user.id);
      return send(res, 200, { ok: true });
    }
    if (path === '/api/stream' && M === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.write(': ok\n\n');
      const c = { res, user };
      clients.add(c);
      req.on('close', () => clients.delete(c));
      return;
    }

    if (path === '/api/malls') {
      if (M === 'GET') {
        const rows = isAdmin(user)
          ? db.prepare('SELECT id, name, utc_offset FROM malls ORDER BY name').all()
          : db.prepare('SELECT id, name, utc_offset FROM malls WHERE id = ?').all(user.mall_id);
        return send(res, 200, rows);
      }
      if (M === 'POST') {
        if (!isAdmin(user)) fail(403, 'Hanya admin pusat');
        return send(res, 200, { id: createMall(db, await readJson(req)) });
      }
    }

    if (path === '/api/robots') {
      if (M === 'GET') {
        const mall = scopeMall(user, q.get('mall_id'));
        const rows = db.prepare(`SELECT r.id, r.mall_id, m.name AS mall_name, r.name, r.device_id, r.reported_name, r.app_version, r.status, r.last_seen,
          mp.map_name, mp.at AS map_at
          FROM robots r JOIN malls m ON m.id = r.mall_id LEFT JOIN robot_maps mp ON mp.robot_id = r.id
          ${mall == null ? '' : 'WHERE r.mall_id = ?'} ORDER BY m.name, r.name`)
          .all(...(mall == null ? [] : [mall]));
        return send(res, 200, rows.map((r) => ({
          ...r,
          status: r.status ? JSON.parse(r.status) : null,
          online: !!r.last_seen && Date.now() - Date.parse(r.last_seen) < OFFLINE_MS,
        })));
      }
      if (M === 'POST') {
        requireManager(user);
        const b = await readJson(req);
        return send(res, 200, createRobot(db, { name: b.name, mall_id: isAdmin(user) ? b.mall_id : user.mall_id }));
      }
    }
    if ((m = /^\/api\/robots\/(\d+)\/token$/.exec(path)) && M === 'POST') {
      requireManager(user);
      const robot = db.prepare('SELECT id, mall_id FROM robots WHERE id = ?').get(Number(m[1])) ?? fail(404, 'Robot tidak ditemukan');
      checkMall(user, robot.mall_id);
      const token = newToken(); // the old token stops working right away
      db.prepare('UPDATE robots SET token_hash = ? WHERE id = ?').run(sha256(token), robot.id);
      return send(res, 200, { id: robot.id, token });
    }

    if (path === '/api/users') {
      requireManager(user);
      if (M === 'GET') {
        const mall = scopeMall(user, q.get('mall_id'));
        const rows = db.prepare(`SELECT u.id, u.email, u.name, u.role, u.mall_id, m.name AS mall_name FROM users u LEFT JOIN malls m ON m.id = u.mall_id
          ${mall == null ? '' : 'WHERE u.mall_id = ?'} ORDER BY m.name, u.name`).all(...(mall == null ? [] : [mall]));
        return send(res, 200, rows);
      }
      if (M === 'POST') {
        const b = await readJson(req, 4096);
        if (!isAdmin(user) && !['manager', 'staff'].includes(b.role)) fail(403, 'Pengelola mall hanya bisa menambah pengelola atau petugas');
        return send(res, 200, { id: createUser(db, { ...b, mall_id: isAdmin(user) ? b.mall_id : user.mall_id }) });
      }
    }
    if ((m = /^\/api\/users\/(\d+)$/.exec(path)) && M === 'DELETE') {
      requireManager(user);
      const target = db.prepare('SELECT id, role, mall_id FROM users WHERE id = ?').get(Number(m[1])) ?? fail(404, 'Pengguna tidak ditemukan');
      if (target.id === user.id) fail(400, 'Tidak bisa menghapus akun sendiri');
      if (!isAdmin(user) && (target.role === 'admin' || target.mall_id !== user.mall_id)) fail(403, 'Tidak punya akses');
      db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
      return send(res, 200, { ok: true });
    }

    // "Muat peta dari robot": the robot uploads its current map at once (POST /api/robot/map → 'map' broadcast)
    if ((m = /^\/api\/robots\/(\d+)\/map\/refresh$/.exec(path)) && M === 'POST') {
      const robot = db.prepare('SELECT id, mall_id FROM robots WHERE id = ?').get(Number(m[1])) ?? fail(404, 'Robot tidak ditemukan');
      checkMall(user, robot.mall_id);
      const ws = live.get(robot.id) ?? fail(409, 'Robot sedang tidak tersambung ke dashboard, jadi petanya belum bisa diminta. Coba lagi setelah robot online.');
      ws.text('{"type":"map_requested"}');
      return send(res, 200, { ok: true });
    }
    if ((m = /^\/api\/robots\/(\d+)\/map(\.png)?$/.exec(path)) && M === 'GET') {
      const robot = db.prepare('SELECT id, mall_id FROM robots WHERE id = ?').get(Number(m[1])) ?? fail(404, 'Robot tidak ditemukan');
      checkMall(user, robot.mall_id);
      if (m[2]) {
        const row = db.prepare('SELECT image FROM robot_maps WHERE robot_id = ?').get(robot.id) ?? fail(404, 'Robot belum mengirim peta');
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' });
        return res.end(row.image);
      }
      const row = db.prepare('SELECT map_name, width, height, resolution, origin, spots, spots_updated_at, board_tracks, dock, at, received_at FROM robot_maps WHERE robot_id = ?')
        .get(robot.id) ?? fail(404, 'Robot belum mengirim peta');
      const pose = poses.get(robot.id);
      const applied = db.prepare("SELECT at, level, message, data FROM events WHERE robot_id = ? AND type = 'lanes_applied' ORDER BY id DESC LIMIT 1").get(robot.id);
      return send(res, 200, { ...row, origin: row.origin ? JSON.parse(row.origin) : null, spots: readSpots(row.spots), pose: pose ? poseOut(pose) : null,
        board_tracks: row.board_tracks ? JSON.parse(row.board_tracks) : null, dock: row.dock ? JSON.parse(row.dock) : null, lanes: lanesOf(robot.id),
        lanes_applied: applied ? { ...applied, data: JSON.parse(applied.data) } : null });
    }
    // robot settings form (managers and admin): our copy, when the robot last reported, and whether it has applied our version
    if ((m = /^\/api\/robots\/(\d+)\/settings$/.exec(path)) && (M === 'GET' || M === 'PUT')) {
      requireManager(user);
      const robot = db.prepare('SELECT id, mall_id FROM robots WHERE id = ?').get(Number(m[1])) ?? fail(404, 'Robot tidak ditemukan');
      checkMall(user, robot.mall_id);
      const row = () => db.prepare('SELECT * FROM robot_settings WHERE robot_id = ?').get(robot.id);
      const out = (r) => ({ settings: JSON.parse(r.settings), updated_at: r.updated_at, robot_updated_at: r.robot_updated_at, reported_at: r.reported_at,
        applied: !!(r.updated_at && r.robot_updated_at && r.robot_updated_at >= r.updated_at) });
      const cur = row() ?? fail(404, 'Robot belum melaporkan pengaturannya. Pengaturan ikut terkirim di setiap kabar robot (aplikasi 0.17.0 ke atas).');
      if (M === 'GET') return send(res, 200, out(cur));
      const b = await readJson(req, 256 * 1024);
      // the robot (or another manager) changed the settings since this form was opened: saving would silently undo that
      if ((b.base_updated_at ?? null) !== cur.updated_at) fail(409, 'Pengaturan robot ini baru saja diubah di tempat lain. Form sudah dimuat ulang, silakan ulangi.');
      let next;
      try { next = RobotSettings.validate(b.settings); } catch (e) { fail(400, e.message); }
      const merged = JSON.parse(cur.settings);
      for (const [k, v] of Object.entries(next)) merged[k] = RobotSettings.KEYS[k].type === 'mic' ? { ...merged[k], ...v } : v; // a mic profile may be sent in part
      db.prepare('UPDATE robot_settings SET settings = ?, updated_at = ? WHERE robot_id = ?').run(JSON.stringify(merged), now(), robot.id);
      broadcast(robot.mall_id, { kind: 'robot', robot_id: robot.id });
      live.get(robot.id)?.text('{"type":"settings_changed"}'); // robot fetches GET /api/robot/settings now; offline → its 60 s poll
      return send(res, 200, out(row()));
    }
    // the manager's lane editor sends the whole network; the robot picks it up from GET /api/robot/lanes
    if ((m = /^\/api\/robots\/(\d+)\/lanes$/.exec(path)) && M === 'PUT') {
      requireManager(user);
      const robot = db.prepare('SELECT id, mall_id FROM robots WHERE id = ?').get(Number(m[1])) ?? fail(404, 'Robot tidak ditemukan');
      checkMall(user, robot.mall_id);
      const row = db.prepare('SELECT map_name, width, height, resolution, origin FROM robot_maps WHERE robot_id = ?').get(robot.id) ?? fail(404, 'Robot belum mengirim peta');
      if (row.resolution == null || !row.origin) fail(409, 'Peta ini belum punya skala dari robot, jadi jalurnya belum bisa digambar');
      const b = await readJson(req, 512 * 1024);
      if ((b.base_updated_at ?? null) !== lanesOf(robot.id).updated_at) fail(409, 'Jalur di peta ini baru saja diubah di tempat lain. Peta sudah dimuat ulang, silakan ulangi.');
      const { nodes, edges, routes } = checkLanes({ ...row, origin: JSON.parse(row.origin) }, b);
      const at = now();
      db.prepare(`INSERT INTO robot_lanes (robot_id, map_name, enabled, nodes, edges, routes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (robot_id) DO UPDATE SET map_name = excluded.map_name, enabled = excluded.enabled, nodes = excluded.nodes,
        edges = excluded.edges, routes = excluded.routes, updated_at = excluded.updated_at`)
        .run(robot.id, row.map_name, b.enabled ? 1 : 0, JSON.stringify(nodes), JSON.stringify(edges), routes && JSON.stringify(routes), at);
      broadcast(robot.mall_id, { kind: 'map', robot_id: robot.id });
      live.get(robot.id)?.text('{"type":"lanes_changed"}'); // robot fetches GET /api/robot/lanes now; offline → its 60 s poll
      return send(res, 200, lanesOf(robot.id));
    }
    // the manager's spot editor sends the whole list; the robot picks it up from GET /api/robot/spots
    if ((m = /^\/api\/robots\/(\d+)\/spots$/.exec(path)) && M === 'PUT') {
      requireManager(user);
      const robot = db.prepare('SELECT id, mall_id FROM robots WHERE id = ?').get(Number(m[1])) ?? fail(404, 'Robot tidak ditemukan');
      checkMall(user, robot.mall_id);
      const row = db.prepare('SELECT width, height, resolution, origin, spots_updated_at FROM robot_maps WHERE robot_id = ?').get(robot.id)
        ?? fail(404, 'Robot belum mengirim peta');
      if (row.resolution == null || !row.origin) fail(409, 'Peta ini belum punya skala dari robot, jadi titiknya belum bisa diubah');
      const b = await readJson(req, 512 * 1024);
      // whoever saves on top of an older list would silently undo someone else's change (another manager, or the robot)
      if ((b.base_updated_at ?? null) !== row.spots_updated_at) fail(409, 'Titik di peta ini baru saja diubah di tempat lain. Peta sudah dimuat ulang, silakan ulangi.');
      if (!Array.isArray(b.spots) || b.spots.length > 500) fail(400, 'spots harus daftar (paling banyak 500)');
      const map = { ...row, origin: JSON.parse(row.origin) };
      const names = new Set();
      const spots = b.spots.map((s) => {
        const name = typeof s?.name === 'string' ? s.name.trim() : '';
        if (!name || name.length > 60) fail(400, 'Nama titik wajib diisi, paling panjang 60 karakter');
        if (names.has(name.toLowerCase())) fail(400, `Nama “${name}” sudah dipakai titik lain`);
        names.add(name.toLowerCase());
        if (!finite(s.x) || !finite(s.y)) fail(400, `Posisi “${name}” tidak valid`);
        if (!MapMath.inside(map, MapMath.mapToPixel(map, s.x, s.y))) fail(400, `“${name}” ada di luar peta`);
        return spotOut(s, name);
      });
      if (spots.filter((s) => s.home).length > 1) fail(400, 'Titik tunggu hanya boleh satu');
      const at = now();
      db.prepare('UPDATE robot_maps SET spots = ?, spots_updated_at = ? WHERE robot_id = ?').run(JSON.stringify(spots), at, robot.id);
      broadcast(robot.mall_id, { kind: 'map', robot_id: robot.id });
      live.get(robot.id)?.text('{"type":"spots_changed"}'); // robot fetches GET /api/robot/spots now; offline → its 60 s poll
      return send(res, 200, { updated_at: at, spots });
    }
    // people the robots recognise: managers and admin only. The face vector never leaves the server towards a browser.
    if (path === '/api/people' || path.startsWith('/api/people/')) {
      requireManager(user);
      const person = (id) => db.prepare('SELECT * FROM people WHERE id = ?').get(id) ?? fail(404, 'Orang tidak ditemukan');
      if (path === '/api/people' && M === 'GET') {
        return send(res, 200, db.prepare('SELECT * FROM people ORDER BY name COLLATE NOCASE').all().map((p) => {
          const f = p.face && JSON.parse(p.face);
          return { ...p, face: f ? { model: f.model, samples: f.samples, enrolled_at: f.enrolled_at, robot_name: f.robot_name } : null };
        }));
      }
      if (path === '/api/people' && M === 'POST') {
        const b = await readJson(req);
        const p = personFields(b);
        if (b.consent !== true) fail(400, 'Centang dulu bahwa orang ini sudah setuju wajahnya dikenali');
        const id = `p_${newToken().slice(0, 12)}`;
        db.prepare(`INSERT INTO people (id, name, title, role, note, greeting, visibility, consent_at, consent_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, p.name, p.title, p.role, p.note, p.greeting, p.visibility ?? 'name', now(), user.name, now());
        peopleChanged();
        return send(res, 200, { id });
      }
      const pm = /^\/api\/people\/([^/]+)(\/face)?$/.exec(path);
      const id = pm && decodeURIComponent(pm[1]);
      if (pm && !pm[2] && M === 'PUT') {
        person(id);
        const p = personFields(await readJson(req));
        db.prepare('UPDATE people SET name = ?, title = ?, role = ?, note = ?, greeting = ?, visibility = COALESCE(?, visibility) WHERE id = ?')
          .run(p.name, p.title, p.role, p.note, p.greeting, p.visibility, id);
      } else if (pm && !pm[2] && M === 'DELETE') {
        person(id);
        db.prepare('DELETE FROM people WHERE id = ?').run(id);
      } else if (pm?.[2] && M === 'DELETE') { // forget the face only; the person stays on the list
        person(id);
        db.prepare('UPDATE people SET face = NULL WHERE id = ?').run(id);
      } else fail(404, 'Tidak ditemukan');
      peopleChanged(); // robots drop what was removed within 60 s
      return send(res, 200, { ok: true });
    }
    if ((m = /^\/api\/robots\/(\d+)\/battery$/.exec(path)) && M === 'GET') {
      const robot = db.prepare('SELECT id, mall_id FROM robots WHERE id = ?').get(Number(m[1])) ?? fail(404, 'Robot tidak ditemukan');
      checkMall(user, robot.mall_id);
      const hours = Math.min(Math.max(Number(q.get('hours')) || 24, 1), BATTERY_DAYS * 24);
      return send(res, 200, db.prepare('SELECT at, battery, charging FROM battery_samples WHERE robot_id = ? AND at >= ? ORDER BY at')
        .all(robot.id, new Date(Date.now() - hours * 3600_000).toISOString()).map((r) => ({ ...r, charging: !!r.charging })));
    }

    if (path === '/api/events' && M === 'GET') return send(res, 200, listEvents(user, q));
    if (path === '/api/events.csv' && M === 'GET') return eventsCsv(user, q, res);
    if (path === '/api/people.csv' && M === 'GET') return peopleCsv(user, res);
    if ((m = /^\/api\/events\/(\d+)$/.exec(path)) && M === 'GET') {
      const row = db.prepare('SELECT id, mall_id FROM events WHERE id = ?').get(Number(m[1])) ?? fail(404, 'Event tidak ditemukan');
      checkMall(user, row.mall_id);
      return send(res, 200, eventById(row.id));
    }
    if ((m = /^\/api\/questions\/(resolve|unresolve)$/.exec(path)) && M === 'POST') {
      const b = await readJson(req, 4096);
      const mallId = isAdmin(user) ? Number(b.mall_id) : user.mall_id;
      if (!db.prepare('SELECT 1 FROM malls WHERE id = ?').get(mallId)) fail(400, 'Mall tidak ditemukan');
      checkMall(user, mallId);
      const question = String(b.question ?? '').trim().slice(0, 500);
      if (!question) fail(400, 'Pertanyaan wajib diisi');
      if (m[1] === 'resolve') {
        db.prepare(`INSERT INTO resolved_questions (mall_id, question, resolved_by, resolved_at) VALUES (?, lower(trim(?)), ?, ?)
          ON CONFLICT (mall_id, question) DO UPDATE SET resolved_by = excluded.resolved_by, resolved_at = excluded.resolved_at`)
          .run(mallId, question, user.name, now());
      } else {
        db.prepare('DELETE FROM resolved_questions WHERE mall_id = ? AND question = lower(trim(?))').run(mallId, question);
      }
      broadcast(mallId, { kind: 'questions', mall_id: mallId });
      return send(res, 200, { ok: true });
    }
    if ((m = /^\/api\/events\/(\d+)\/ack$/.exec(path)) && M === 'POST') {
      const row = db.prepare('SELECT id, mall_id, level, ack_at FROM events WHERE id = ?').get(Number(m[1])) ?? fail(404, 'Event tidak ditemukan');
      checkMall(user, row.mall_id);
      if (row.level === 'info') fail(400, 'Event info tidak perlu ditangani');
      if (!row.ack_at) db.prepare('UPDATE events SET ack_by = ?, ack_at = ? WHERE id = ?').run(user.name, now(), row.id);
      const event = eventById(row.id);
      broadcast(row.mall_id, { kind: 'event', event });
      return send(res, 200, event);
    }
    if (path === '/api/stats' && M === 'GET') return send(res, 200, stats(user, q));

    fail(404, 'Tidak ditemukan');
  }

  async function handle(req, res) {
    try {
      // the app builds "{url}/api/..." so a URL ending in "/" gives "//api", which new URL() would read as a host
      const url = new URL(req.url.replace(/^\/{2,}/, '/'), 'http://localhost');
      const path = url.pathname.replace(/\/{2,}/g, '/');
      if (path === '/api/robot/events' && req.method === 'POST') return await ingest(req, res);
      if (path === '/api/robot/map' && req.method === 'POST') return await ingestMap(req, res);
      if (path === '/api/robot/spots' && req.method === 'GET') return robotSpots(req, res);
      if (path === '/api/robot/people' && req.method === 'GET') return robotPeople(req, res);
      if (path === '/api/robot/lanes' && req.method === 'GET') return robotLanes(req, res);
      if (path === '/api/robot/settings' && req.method === 'GET') return robotSettings(req, res);
      const face = /^\/api\/robot\/people\/([^/]+)\/face$/.exec(path);
      if (face && req.method === 'POST') return await enrollFace(req, res, decodeURIComponent(face[1]));
      if (path === '/healthz') return send(res, 200, { ok: true });
      if (path.startsWith('/api/')) return await api(req, res, path, url.searchParams);
      const file = STATIC[path];
      if (!file) return send(res, 404, { error: 'Tidak ditemukan' });
      res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache', ...SECURITY });
      res.end(readFileSync(join(PUBLIC, file[0])));
    } catch (e) {
      if (res.headersSent) return res.end();
      if (e.status) return send(res, e.status, { error: e.message });
      console.error(e);
      send(res, 500, { error: 'Kesalahan server' });
    }
  }

  return {
    handle,
    upgrade,
    close() {
      timers.forEach(clearInterval);
      for (const c of clients) c.res.end();
      for (const c of live.values()) c.close(1001);
    },
  };
}
