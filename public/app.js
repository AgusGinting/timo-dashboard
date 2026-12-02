'use strict';

const TYPES = {
  staff_requested: 'Minta petugas',
  emergency_pressed: 'Tombol darurat ditekan',
  emergency_released: 'Tombol darurat dilepas',
  battery_low: 'Baterai lemah',
  dock_failed: 'Gagal ke dock',
  position_lost: 'Posisi hilang',
  position_ok: 'Posisi pulih',
  blocked: 'Jalan terhalang',
  trip_failed: 'Gagal mengantar',
  greeting: 'Sapaan',
  conversation: 'Percakapan',
  trip: 'Pengantaran',
  test: 'Tes',
};
const URGENT = new Set(['staff_requested', 'emergency_pressed']);
const LEVELS = { info: 'Info', warning: 'Peringatan', alert: 'Darurat' };
const ROLES = { admin: 'Admin pusat', manager: 'Pengelola mall', staff: 'Petugas' };
const TRIP_RESULT = { arrived: 'sampai', cancelled: 'dibatalkan', failed: 'gagal' };
const ZONES = { 420: 'WIB', 480: 'WITA', 540: 'WIT' };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (iso) => (iso ? new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '–');
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const typeLabel = (t) => TYPES[t] || t;

let me;
let malls = [];
let robots = [];
let alerts = [];
let tab = 'robots';
let historyBefore = null;
let audio;
let started = false;

async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/login') { showLogin(); throw new Error(j.error); }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

const mallId = () => $('#mallSelect').value;
const withMall = (p = new URLSearchParams()) => { if (mallId()) p.set('mall_id', mallId()); return p; };

function showError(e) { $('#error').textContent = e ? e.message || String(e) : ''; }

// ---------- login ----------

function showLogin() {
  $('#main').hidden = true;
  $('#login').hidden = false;
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#loginError').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
    location.reload();
  } catch (err) {
    $('#loginError').textContent = err.message;
  }
});

$('#logoutBtn').onclick = async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); location.reload(); };

async function boot() {
  try { me = await api('/api/me'); } catch { return; }
  $('#login').hidden = true;
  $('#main').hidden = false;
  $('#who').textContent = `${me.name} · ${ROLES[me.role]}`;
  $('#typeSelect').innerHTML = '<option value="">Semua jenis</option>'
    + Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  const today = new Date();
  const weekAgo = new Date(Date.now() - 6 * 86400_000);
  for (const f of [$('#historyForm'), $('#statsForm')]) { f.from.value = ymd(weekAgo); f.to.value = ymd(today); }
  await loadMalls();
  await refreshAll();
  if (started) return;
  started = true;
  connectStream();
  setInterval(loadRobots, 30_000); // online/offline also changes when nothing arrives
  setInterval(() => { if (alerts.some((a) => !a.ack_at && URGENT.has(a.type))) beep(2); }, 10_000);
}

async function loadMalls() {
  malls = await api('/api/malls');
  const sel = $('#mallSelect');
  const keep = sel.value;
  sel.hidden = me.role !== 'admin';
  sel.innerHTML = (me.role === 'admin' ? '<option value="">Semua mall</option>' : '')
    + malls.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('');
  sel.value = keep;
}

$('#mallSelect').onchange = refreshAll;

async function refreshAll() {
  showError();
  try {
    await Promise.all([loadRobots(), loadAlerts()]);
    showTab(tab);
  } catch (e) { showError(e); }
}

// ---------- tabs ----------

function showTab(name) {
  tab = name;
  for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-current', b.dataset.tab === name ? 'page' : 'false');
  for (const d of document.querySelectorAll('.tab')) d.hidden = d.id !== `tab-${name}`;
  if (name === 'history') loadHistory().catch(showError);
  if (name === 'stats') loadStats().catch(showError);
  if (name === 'settings') renderSettings().catch(showError);
}

$('#tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); };

// ---------- robots ----------

let robotsTimer;
function scheduleRobots() { clearTimeout(robotsTimer); robotsTimer = setTimeout(loadRobots, 1000); }

async function loadRobots() {
  robots = await api(`/api/robots?${withMall()}`);
  for (const sel of document.querySelectorAll('.robotSelect')) {
    const keep = sel.value;
    sel.innerHTML = '<option value="">Semua robot</option>' + robots.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
    sel.value = keep;
  }
  $('#tab-robots').innerHTML = robots.length
    ? `<div class="grid">${robots.map(robotCard).join('')}</div>`
    : '<p class="muted">Belum ada robot. Tambahkan di tab Pengaturan.</p>';
}

function robotCard(r) {
  const s = r.status || {};
  const battery = typeof s.battery === 'number' && s.battery >= 0 ? `${s.battery}%` : '–';
  return `<article class="card robot ${r.online ? '' : 'off'}">
    <h3><span class="dot ${r.online ? 'on' : ''}" aria-hidden="true"></span>${esc(r.name)}</h3>
    ${me.role === 'admin' ? `<p class="muted">${esc(r.mall_name)}</p>` : ''}
    <dl>
      <dt>Status</dt><dd>${r.online ? 'Online' : '<b class="bad">Offline</b>'}</dd>
      <dt>Baterai</dt><dd>${battery}${s.charging ? ' ⚡ mengisi' : ''}</dd>
      <dt>Tombol darurat</dt><dd>${s.emergency ? '<b class="bad">DITEKAN</b>' : 'Normal'}</dd>
      <dt>Sedang</dt><dd>${esc(s.task ?? '–')}</dd>
      <dt>SDK robot</dt><dd>${s.connected === true ? 'Terhubung' : s.connected === false ? '<b class="bad">Tidak terhubung</b>' : '–'}</dd>
      <dt>Versi aplikasi</dt><dd>${esc(r.app_version ?? '–')}</dd>
      <dt>Terakhir terlihat</dt><dd>${r.last_seen ? fmt(r.last_seen) : 'Belum pernah'}</dd>
    </dl>
  </article>`;
}

// ---------- alerts ----------

async function loadAlerts() {
  alerts = await api(`/api/events?${withMall(new URLSearchParams({ alerts: 1, limit: 100 }))}`);
  renderAlerts();
}

function renderAlerts() {
  const open = alerts.filter((a) => !a.ack_at).length;
  $('#alertCount').hidden = !open;
  $('#alertCount').textContent = open;
  document.title = open ? `(${open}) Dashboard Timo` : 'Dashboard Timo';
  $('#tab-alerts').innerHTML = alerts.length ? alerts.map(alertCard).join('') : '<p class="muted">Belum ada peringatan.</p>';
}

function alertCard(a) {
  const urgent = URGENT.has(a.type) && !a.ack_at;
  return `<article class="card alert ${a.level} ${a.ack_at ? 'done' : ''} ${urgent ? 'urgent' : ''}">
    <div class="row">
      <strong>${urgent ? '🚨 ' : ''}${esc(typeLabel(a.type))}</strong>
      <span class="muted">${esc(a.robot_name)}${me.role === 'admin' ? ` · ${esc(a.mall_name)}` : ''} · ${fmt(a.at)}</span>
    </div>
    ${a.message ? `<p>${esc(a.message)}</p>` : ''}
    ${a.data?.question ? `<p class="quote">“${esc(a.data.question)}”</p>` : ''}
    ${a.ack_at
      ? `<p class="muted">✓ Ditangani oleh ${esc(a.ack_by)} · ${fmt(a.ack_at)}</p>`
      : `<button data-ack="${a.id}">Ditangani</button>`}
  </article>`;
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ack]');
  if (!b) return;
  b.disabled = true;
  try {
    upsertAlert(await api(`/api/events/${b.dataset.ack}/ack`, { method: 'POST' }));
  } catch (err) { showError(err); b.disabled = false; }
});

function upsertAlert(ev) {
  const i = alerts.findIndex((a) => a.id === ev.id);
  if (i >= 0) alerts[i] = ev; else alerts.unshift(ev);
  renderAlerts();
  return i < 0;
}

// ---------- live updates, sound, notifications ----------

function connectStream() {
  const es = new EventSource('/api/stream');
  es.onopen = () => loadAlerts().catch(showError); // catch up on anything missed while disconnected
  es.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.kind === 'robot') return scheduleRobots();
    const ev = msg.event;
    if (mallId() && String(ev.mall_id) !== mallId()) return;
    if (ev.level === 'info') return;
    if (upsertAlert(ev)) notify(ev);
  };
}

function notify(ev) {
  beep(URGENT.has(ev.type) ? 3 : 1);
  if (window.Notification?.permission === 'granted') {
    new Notification(`${typeLabel(ev.type)} · ${ev.robot_name}`, {
      body: ev.data?.question || ev.message || '',
      tag: `ev${ev.id}`,
      requireInteraction: URGENT.has(ev.type),
    });
  }
}

function beep(times = 1) {
  if (!audio) return;
  for (let i = 0; i < times; i++) {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = 880;
    g.gain.value = 0.2;
    o.connect(g).connect(audio.destination);
    const t = audio.currentTime + i * 0.35;
    o.start(t);
    o.stop(t + 0.2);
  }
}

// Browsers only allow sound and notifications after a click.
$('#notifyBtn').onclick = async () => {
  audio ??= new AudioContext();
  await audio.resume();
  if (window.Notification && Notification.permission === 'default') await Notification.requestPermission();
  beep();
  $('#notifyBtn').textContent = window.Notification?.permission === 'granted' ? 'Suara & notifikasi aktif' : 'Suara aktif';
};

// ---------- history ----------

$('#historyForm').addEventListener('submit', (e) => { e.preventDefault(); loadHistory().catch(showError); });
$('#moreBtn').onclick = () => loadHistory(true).catch(showError);

async function loadHistory(more = false) {
  const p = withMall(new URLSearchParams([...new FormData($('#historyForm'))].filter(([, v]) => v)));
  p.set('limit', 100);
  if (more && historyBefore) p.set('before', historyBefore);
  const rows = await api(`/api/events?${p}`);
  const html = rows.map((e) => `<tr class="${e.level}">
    <td>${fmt(e.at)}</td><td>${esc(e.robot_name)}</td><td>${esc(typeLabel(e.type))}</td><td>${LEVELS[e.level]}</td>
    <td>${detail(e)}</td><td>${e.ack_at ? `✓ ${esc(e.ack_by)}` : ''}</td></tr>`).join('');
  if (more) $('#historyBody').insertAdjacentHTML('beforeend', html);
  else $('#historyBody').innerHTML = html || '<tr><td colspan="6" class="muted">Tidak ada event.</td></tr>';
  historyBefore = rows.at(-1)?.id;
  $('#moreBtn').hidden = rows.length < 100;
}

function detail(e) {
  const d = e.data || {};
  if (e.type === 'conversation') {
    const tags = [d.unknown && 'tidak tahu', d.guide_to && `antar ke ${d.guide_to}`, d.staff && `petugas: ${d.staff}`, d.channel === 'typed' && 'diketik']
      .filter(Boolean).map((t) => `<span class="tag">${esc(t)}</span>`).join(' ');
    return `<b>T:</b> ${esc(d.question)}<br><b>J:</b> ${esc(d.answer)} ${tags}`;
  }
  if (e.type === 'trip') return `${esc(d.spot)}: ${esc(TRIP_RESULT[d.result] || d.result)}`;
  return esc(e.message) + (d.question ? ` <span class="quote">“${esc(d.question)}”</span>` : '');
}

// ---------- statistics ----------

$('#statsForm').addEventListener('submit', (e) => { e.preventDefault(); loadStats().catch(showError); });

const table = (head, rows) => rows.length
  ? `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  : '<p class="muted">Belum ada data.</p>';

async function loadStats() {
  const p = withMall(new URLSearchParams([...new FormData($('#statsForm'))].filter(([, v]) => v)));
  const s = await api(`/api/stats?${p}`);
  const sum = (k) => s.daily.reduce((a, d) => a + d[k], 0);
  const maxHour = Math.max(1, ...s.hours.map((h) => h.n));
  const byHour = Object.fromEntries(s.hours.map((h) => [h.hour, h.n]));
  const hours = Array.from({ length: 24 }, (_, h) => h).filter((h) => byHour[h] || (h >= 8 && h <= 22));
  $('#statsBody').innerHTML = `
    <div class="tiles">
      <div class="card tile"><span>${sum('greetings')}</span>Sapaan</div>
      <div class="card tile"><span>${sum('conversations')}</span>Percakapan</div>
      <div class="card tile"><span>${sum('trips')}</span>Pengantaran</div>
      <div class="card tile"><span>${s.unknown_questions.reduce((a, q) => a + q.n, 0)}</span>Tidak bisa dijawab</div>
    </div>
    <div class="cols">
      <section class="card"><h2>Per hari</h2>
        ${table(['Tanggal', 'Sapaan', 'Percakapan', 'Pengantaran'], s.daily.map((d) => [esc(d.day), d.greetings, d.conversations, d.trips]))}</section>
      <section class="card"><h2>Jam ramai <small class="muted">(sapaan + percakapan, waktu mall)</small></h2>
        ${table(['Jam', 'Jumlah'], hours.map((h) => [`${String(h).padStart(2, '0')}.00`,
          `<span class="bar" style="width:${((byHour[h] || 0) / maxHour) * 100}%"></span> ${byHour[h] || 0}`]))}</section>
    </div>
    <section class="card"><h2>Pertanyaan yang tidak bisa dijawab</h2>
      <p class="muted">Bahan untuk melengkapi informasi mall di persona robot.</p>
      ${table(['Pertanyaan', 'Jumlah', 'Terakhir'], s.unknown_questions.map((q) => [esc(q.question), q.n, fmt(q.last_at)]))}</section>
    <div class="cols">
      <section class="card"><h2>Pertanyaan terpopuler</h2>
        ${table(['Pertanyaan', 'Jumlah'], s.top_questions.map((q) => [esc(q.question), q.n]))}</section>
      <section class="card"><h2>Lokasi paling sering diminta</h2>
        ${table(['Lokasi', 'Diantar', 'Sampai'], s.spots.map((x) => [esc(x.spot), x.n, x.arrived]))}</section>
    </div>`;
}

// ---------- settings ----------

async function renderSettings() {
  const manage = me.role !== 'staff';
  const users = manage ? await api(`/api/users?${withMall()}`) : [];
  const mallOptions = malls.map((m) => `<option value="${m.id}" ${String(m.id) === mallId() ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
  const mallField = me.role === 'admin' ? `<label>Mall <select name="mall_id" required>${mallOptions}</select></label>` : '';
  const roleOptions = (me.role === 'admin' ? ['staff', 'manager', 'admin'] : ['staff', 'manager'])
    .map((r) => `<option value="${r}">${ROLES[r]}</option>`).join('');

  $('#tab-settings').innerHTML = `
    ${manage ? `
    <section class="card"><h2>Robot</h2>
      <div id="tokenOut"></div>
      ${me.role === 'admin' && !malls.length ? '<p class="muted">Buat mall dulu di bawah.</p>' : `
      <form id="robotForm" class="filters">
        ${mallField}
        <label>Nama robot <input name="name" required placeholder="Timo Lobi Utama"></label>
        <button>Tambah robot &amp; buat token</button>
      </form>`}
      ${table(['Nama', ...(me.role === 'admin' ? ['Mall'] : []), 'ID perangkat', 'Nama di aplikasi', ''], robots.map((r) => [
        esc(r.name), ...(me.role === 'admin' ? [esc(r.mall_name)] : []), esc(r.device_id ?? '–'), esc(r.reported_name ?? '–'),
        `<button class="secondary" data-token="${r.id}" data-name="${esc(r.name)}">Buat token baru</button>`]))}
    </section>
    <section class="card"><h2>Pengguna</h2>
      <form id="userForm" class="filters">
        <label>Nama <input name="name" required></label>
        <label>Email <input name="email" type="email" required></label>
        <label>Kata sandi <input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
        <label>Peran <select name="role">${roleOptions}</select></label>
        ${mallField}
        <button>Tambah pengguna</button>
      </form>
      ${table(['Nama', 'Email', 'Peran', 'Mall', ''], users.map((u) => [esc(u.name), esc(u.email), ROLES[u.role], esc(u.mall_name ?? 'Semua'),
        u.id === me.id ? '' : `<button class="secondary" data-deluser="${u.id}" data-name="${esc(u.name)}">Hapus</button>`]))}
    </section>` : ''}
    ${me.role === 'admin' ? `
    <section class="card"><h2>Mall</h2>
      <form id="mallForm" class="filters">
        <label>Nama mall <input name="name" required></label>
        <label>Zona waktu <select name="utc_offset">${Object.entries(ZONES).map(([v, z]) => `<option value="${v}">${z}</option>`).join('')}</select></label>
        <button>Tambah mall</button>
      </form>
      ${table(['Nama', 'Zona waktu'], malls.map((m) => [esc(m.name), ZONES[m.utc_offset]]))}
    </section>` : ''}
    <section class="card"><h2>Ganti kata sandi</h2>
      <form id="pwForm" class="filters">
        <label>Kata sandi lama <input type="password" name="old" required autocomplete="current-password"></label>
        <label>Kata sandi baru <input type="password" name="new" minlength="8" required autocomplete="new-password"></label>
        <button>Simpan</button>
      </form>
    </section>`;
}

function showToken(name, token) {
  $('#tokenOut').innerHTML = `<div class="token">
    <p><b>Token untuk ${esc(name)}</b>. Salin sekarang; token hanya ditampilkan sekali.</p>
    <p>Di aplikasi robot buka Pengaturan → <b>Dashboard pengelola</b>, lalu isi:</p>
    <p>Alamat dashboard: <code>${esc(location.origin)}</code><br>Token: <code>${esc(token)}</code></p>
    <p class="muted">Kalau robot mengakses lewat alamat lain (IP laptop, Cloudflare Tunnel), pakai alamat itu.</p>
  </div>`;
}

document.addEventListener('submit', async (e) => {
  const f = e.target;
  if (!['robotForm', 'userForm', 'mallForm', 'pwForm'].includes(f.id)) return;
  e.preventDefault();
  showError();
  const body = Object.fromEntries(new FormData(f));
  try {
    if (f.id === 'robotForm') {
      const r = await api('/api/robots', { method: 'POST', body });
      await loadRobots();
      await renderSettings();
      showToken(body.name, r.token);
    } else if (f.id === 'userForm') {
      await api('/api/users', { method: 'POST', body });
      await renderSettings();
    } else if (f.id === 'mallForm') {
      await api('/api/malls', { method: 'POST', body });
      await loadMalls();
      await renderSettings();
    } else {
      await api('/api/me/password', { method: 'POST', body });
      f.reset();
      alert('Kata sandi diganti.');
    }
  } catch (err) { showError(err); }
});

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-token], [data-deluser]');
  if (!t) return;
  try {
    if (t.dataset.token) {
      if (!confirm(`Buat token baru untuk ${t.dataset.name}? Token lama langsung tidak berlaku.`)) return;
      const r = await api(`/api/robots/${t.dataset.token}/token`, { method: 'POST' });
      showToken(t.dataset.name, r.token);
    } else {
      if (!confirm(`Hapus pengguna ${t.dataset.name}?`)) return;
      await api(`/api/users/${t.dataset.deluser}`, { method: 'DELETE' });
      await renderSettings();
    }
  } catch (err) { showError(err); }
});

boot();
