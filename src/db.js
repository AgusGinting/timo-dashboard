import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import crypto from 'node:crypto';

const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS malls (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  utc_offset INTEGER NOT NULL DEFAULT 420, -- minutes: WIB 420, WITA 480, WIT 540; used for per-day/per-hour stats
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'staff')),
  mall_id INTEGER REFERENCES malls(id),
  created_at TEXT NOT NULL,
  CHECK ((role = 'admin') = (mall_id IS NULL))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS robots (
  id INTEGER PRIMARY KEY,
  mall_id INTEGER NOT NULL REFERENCES malls(id),
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  device_id TEXT,        -- robot_id the app reports (Android ID)
  reported_name TEXT,    -- robot_name the app reports
  app_version TEXT,
  status TEXT,           -- data of the last heartbeat (JSON)
  last_seen TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  robot_id INTEGER NOT NULL REFERENCES robots(id),
  mall_id INTEGER NOT NULL REFERENCES malls(id),
  type TEXT NOT NULL,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  data TEXT NOT NULL,
  at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  ack_by TEXT,           -- name of who pressed "Ditangani" (kept even if the user is deleted)
  ack_at TEXT
);
CREATE INDEX IF NOT EXISTS events_mall_at ON events(mall_id, at);
CREATE INDEX IF NOT EXISTS events_type_at ON events(type, at);
-- an unanswered question someone added to the mall info; asks after resolved_at count as unanswered again
CREATE TABLE IF NOT EXISTS resolved_questions (
  mall_id INTEGER NOT NULL REFERENCES malls(id),
  question TEXT NOT NULL, -- lower(trim(question)), the same key the statistics group by
  resolved_by TEXT NOT NULL,
  resolved_at TEXT NOT NULL,
  PRIMARY KEY (mall_id, question)
);
-- battery level sampled from heartbeats (at most one row per robot per 5 minutes) for the robot detail chart
CREATE TABLE IF NOT EXISTS battery_samples (
  robot_id INTEGER NOT NULL REFERENCES robots(id),
  at TEXT NOT NULL,
  battery INTEGER NOT NULL,
  charging INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS battery_robot_at ON battery_samples(robot_id, at);
-- the latest map each robot uploaded (POST /api/robot/map); a new upload replaces it
CREATE TABLE IF NOT EXISTS robot_maps (
  robot_id INTEGER PRIMARY KEY REFERENCES robots(id),
  map_name TEXT,
  image BLOB NOT NULL,   -- PNG
  width INTEGER NOT NULL, -- read from the PNG header
  height INTEGER NOT NULL,
  resolution REAL,       -- meters per pixel; null until the robot can report it
  origin TEXT,           -- JSON {x, y, yaw} in meters, or null
  spots TEXT NOT NULL,   -- JSON [{name, x, y, rotation, home, note, patrol}]
  at TEXT NOT NULL,
  received_at TEXT NOT NULL
);
-- people the robots recognise and greet by name. One list for every robot (robot-ai STATUS.md, "Orang yang dikenal").
-- face = JSON {model, vector, samples, enrolled_at, robot_name}: a face fingerprint (numbers from the robot), never a photo.
-- The vector goes to robots only; the browser never receives it.
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,   -- "p_…", made here, never changes
  name TEXT NOT NULL,
  title TEXT NOT NULL,   -- Pak/Bu/Kak, or ""
  role TEXT NOT NULL,
  note TEXT NOT NULL,    -- for the AI
  greeting TEXT NOT NULL,
  consent_at TEXT NOT NULL, -- when someone confirmed the person agreed to be recognised (required to add a person)
  consent_by TEXT NOT NULL,
  face TEXT,
  last_seen TEXT,        -- from person_seen events
  last_seen_robot TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- the lane network a manager draws over a robot's map (robot-ai STATUS.md, "Jalur perjalanan"); the robot polls GET /api/robot/lanes.
-- Its own table, so a new map upload never touches it.
-- the dashboard's copy of a robot's settings (robot-ai STATUS.md, "Pengaturan dari dashboard"); the newer side wins, like spots
CREATE TABLE IF NOT EXISTS robot_settings (
  robot_id INTEGER PRIMARY KEY REFERENCES robots(id),
  settings TEXT NOT NULL,     -- JSON, known keys only
  updated_at TEXT,            -- version of this copy: a dashboard save, or the robot's settings_updated_at it came from (null = never changed)
  robot_updated_at TEXT,      -- the robot's settings_updated_at in its last heartbeat
  reported_at TEXT NOT NULL   -- when the robot last reported its settings
);
CREATE TABLE IF NOT EXISTS robot_lanes (
  robot_id INTEGER PRIMARY KEY REFERENCES robots(id),
  map_name TEXT,           -- the map the lanes were drawn on; the robot ignores lanes for another map
  enabled INTEGER NOT NULL, -- "Robot wajib lewat jalur"
  nodes TEXT NOT NULL,     -- JSON [{id, x, y}] in map meters
  edges TEXT NOT NULL,     -- JSON [{id, from, to}], both directions
  updated_at TEXT NOT NULL
);
`;

export const now = () => new Date().toISOString();
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  // added in v0.6.0 (spot sync); ADD COLUMN keeps existing maps. null = the spots were never stamped (older app)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('robot_maps') WHERE name = 'spots_updated_at'").get()) {
    db.exec('ALTER TABLE robot_maps ADD COLUMN spots_updated_at TEXT');
  }
  // added in v0.13.3: what the robot may tell OTHER people about a person: public | name (default; existing people get it) | hidden
  if (!db.prepare("SELECT 1 FROM pragma_table_info('people') WHERE name = 'visibility'").get()) {
    db.exec("ALTER TABLE people ADD COLUMN visibility TEXT NOT NULL DEFAULT 'name'");
  }
  // added in v0.12.0: virtual tracks already on the navigation board (e.g. from AlphaMap), JSON or null; shown read-only
  if (!db.prepare("SELECT 1 FROM pragma_table_info('robot_maps') WHERE name = 'board_tracks'").get()) {
    db.exec('ALTER TABLE robot_maps ADD COLUMN board_tracks TEXT');
  }
  // added in v0.21.0: which trips use the lanes, JSON [{from, to}] ("*" = anywhere); null = every trip (the old behaviour)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('robot_lanes') WHERE name = 'routes'").get()) {
    db.exec('ALTER TABLE robot_lanes ADD COLUMN routes TEXT');
  }
  // added in v0.25.4: where the robot stands while charging, JSON {x, y, yaw} or null (older app)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('robot_maps') WHERE name = 'dock'").get()) {
    db.exec('ALTER TABLE robot_maps ADD COLUMN dock TEXT');
  }
  return db;
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `scrypt:${salt.toString('hex')}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

export function checkPassword(password, stored) {
  const [, salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  return crypto.timingSafeEqual(crypto.scryptSync(String(password), Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}

export function createMall(db, { name, utc_offset = 420 }) {
  name = String(name ?? '').trim();
  if (!name) fail(400, 'Nama mall wajib diisi');
  if (![420, 480, 540].includes(Number(utc_offset))) fail(400, 'Zona waktu harus WIB, WITA, atau WIT');
  return Number(db.prepare('INSERT INTO malls (name, utc_offset, created_at) VALUES (?, ?, ?)').run(name, Number(utc_offset), now()).lastInsertRowid);
}

export function createUser(db, { email, name, password, role, mall_id }) {
  email = String(email ?? '').trim();
  name = String(name ?? '').trim() || email;
  if (!/^\S+@\S+$/.test(email)) fail(400, 'Email tidak valid');
  if (String(password ?? '').length < 8) fail(400, 'Kata sandi minimal 8 karakter');
  if (!['admin', 'manager', 'staff'].includes(role)) fail(400, 'Peran tidak valid');
  const mall = role === 'admin' ? null : Number(mall_id);
  if (role !== 'admin' && !db.prepare('SELECT 1 FROM malls WHERE id = ?').get(mall)) fail(400, 'Mall tidak ditemukan');
  try {
    return Number(db.prepare('INSERT INTO users (email, name, password_hash, role, mall_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(email, name, hashPassword(String(password)), role, mall, now()).lastInsertRowid);
  } catch (e) {
    if (/UNIQUE/.test(e.message)) fail(409, 'Email sudah dipakai');
    throw e;
  }
}

/** Returns the robot's id and its token. Only the token's hash is stored, so the token is shown once. */
export function createRobot(db, { mall_id, name }) {
  name = String(name ?? '').trim();
  if (!name) fail(400, 'Nama robot wajib diisi');
  if (!db.prepare('SELECT 1 FROM malls WHERE id = ?').get(Number(mall_id))) fail(400, 'Mall tidak ditemukan');
  const token = newToken();
  const id = Number(db.prepare('INSERT INTO robots (mall_id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(Number(mall_id), name, sha256(token), now()).lastInsertRowid);
  return { id, token };
}
