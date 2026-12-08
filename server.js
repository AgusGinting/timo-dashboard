import http from 'node:http';
import { openDb, createUser } from './src/db.js';
import { createApp } from './src/app.js';

const db = openDb(process.env.DB_PATH || 'data/dashboard.db');

if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
    console.error('Belum ada pengguna. Jalankan sekali dengan ADMIN_EMAIL dan ADMIN_PASSWORD untuk membuat admin pusat.');
    process.exit(1);
  }
  try {
    createUser(db, { email: ADMIN_EMAIL, name: 'Admin pusat', password: ADMIN_PASSWORD, role: 'admin' });
  } catch (e) {
    console.error(`Admin pusat tidak bisa dibuat: ${e.message}. Perbaiki ADMIN_EMAIL/ADMIN_PASSWORD lalu jalankan lagi.`);
    process.exit(1);
  }
  console.log(`Admin pusat dibuat: ${ADMIN_EMAIL}`);
}

const app = createApp(db, { retentionDays: Number(process.env.RETENTION_DAYS) || 365 });
const port = Number(process.env.PORT) || 8080;
http.createServer(app.handle).on('upgrade', app.upgrade) // the robot's live position WebSocket (/api/robot/live)
  .listen(port, () => console.log(`Dashboard Timo berjalan di http://localhost:${port}`));

// Node as PID 1 in Docker ignores SIGTERM unless handled; exit so `docker compose stop` is quick.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { db.close(); process.exit(0); });
