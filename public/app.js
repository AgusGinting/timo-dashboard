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
  patrol: 'Patroli',
  scale_check: 'Cek skala',
  person_seen: 'Orang dikenal terlihat',
  lanes_applied: 'Jalur diterapkan',
  test: 'Tes dari aplikasi',
};
// these need someone at the robot: a big banner and a beep every 10 s until marked handled
const URGENT = new Set(['staff_requested', 'emergency_pressed', 'dock_failed', 'position_lost']);
const URGENT_TITLE = { staff_requested: 'Pengunjung minta petugas', emergency_pressed: 'Tombol darurat robot ditekan',
  dock_failed: 'Robot gagal masuk dock', position_lost: 'Posisi robot di peta hilang' };
const LEVELS = { info: 'Info', warning: 'Peringatan', alert: 'Darurat' };
const ROLES = { admin: 'Admin pusat', manager: 'Pengelola mall', staff: 'Petugas' };
const TRIP_RESULT = { arrived: 'sampai', cancelled: 'dibatalkan', failed: 'gagal' };
const ZONES = { 420: 'WIB', 480: 'WITA', 540: 'WIT' };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (n) => Number(n || 0).toLocaleString('id-ID');
const fmt = (iso) => (iso ? new Date(iso).toLocaleString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const hm = (iso) => new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// takes a type, or a whole event when its data changes the label (a lanes_applied that restored the board's own tracks is an undo, not an apply)
const typeLabel = (t) => (t?.type === 'lanes_applied' && t.data?.restored === true ? 'Jalur asli AlphaMap dikembalikan' : TYPES[t?.type ?? t] || t?.type || t);
const rtf = new Intl.RelativeTimeFormat('id', { numeric: 'auto' });
const STYLES = { ceria: 'Ceria', kendali: 'Ruang kendali', lobi: 'Lobi', grid: 'Grid', cetak: 'Cetak biru', brutal: 'Brutal', butik: 'Butik', papan: 'Papan petunjuk' };
if (STYLES[localStorage.getItem('timo-style')]) document.documentElement.dataset.style = localStorage.getItem('timo-style');
// Light/dark: 'auto' follows the device; 'light'/'dark' are forced via data-mode on <html>. Saved per browser.
const MODES = { auto: 'Ikuti perangkat', light: 'Terang', dark: 'Gelap' };
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (document.documentElement.dataset.mode ? document.documentElement.dataset.mode === 'dark' : darkQuery.matches);
function setMode(mode) {
  if (mode === 'light' || mode === 'dark') { document.documentElement.dataset.mode = mode; localStorage.setItem('timo-mode', mode); }
  else { delete document.documentElement.dataset.mode; localStorage.removeItem('timo-mode'); }
  const btn = document.getElementById('modeBtn');
  if (btn) btn.textContent = isDark() ? 'Mode terang' : 'Mode gelap';
  const sel = document.getElementById('modeSelect');
  if (sel) sel.value = document.documentElement.dataset.mode || 'auto';
}
setMode(localStorage.getItem('timo-mode'));
darkQuery.addEventListener('change', () => setMode(document.documentElement.dataset.mode));

function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 45) return 'baru saja';
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
  return fmt(iso);
}

function dayLabel(iso) {
  const d = ymd(new Date(iso));
  if (d === ymd(new Date())) return 'Hari ini';
  if (d === ymd(new Date(Date.now() - 86400_000))) return 'Kemarin';
  return new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
}

let me;
let malls = [];
let robots = [];
let alerts = [];
let tab = 'overview';
let historyBefore = null;
let audio;
let soundOn = false;
let started = false;
const fresh = new Set(); // urgent alerts that just arrived: flashed once

async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(path, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/login') { showLogin(); throw new Error(j.error); }
  if (!r.ok) throw Object.assign(new Error(j.error || `Server membalas ${r.status}`), { status: r.status });
  return j;
}

const mallId = () => $('#mallSelect').value;
const withMall = (p = new URLSearchParams()) => { if (mallId()) p.set('mall_id', mallId()); return p; };
const isAdmin = () => me.role === 'admin';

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
  $('#who').textContent = me.name;
  $('#who').title = ROLES[me.role];
  $('[data-tab="people"]').hidden = me.role === 'staff'; // managers and admin only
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
  tick();
  setInterval(tick, 15_000);
  setInterval(() => { loadRobots().catch(showError); renderAlerts(); }, 30_000); // online/offline and "x menit lalu" change on their own
  setInterval(() => { if (alerts.some((a) => !a.ack_at && URGENT.has(a.type))) beep(2); }, 10_000);
}

async function loadMalls() {
  malls = await api('/api/malls');
  const sel = $('#mallSelect');
  const keep = sel.value;
  sel.hidden = !isAdmin();
  sel.innerHTML = (isAdmin() ? '<option value="">Semua mall</option>' : '')
    + malls.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('');
  sel.value = keep;
  $('#mallName').textContent = isAdmin() ? '' : malls[0]?.name ?? '';
}

$('#mallSelect').onchange = refreshAll;

async function refreshAll() {
  showError();
  try {
    await Promise.all([loadRobots(), loadAlerts(), loadTimeline()]);
    showTab(tab);
  } catch (e) { showError(e); }
}

// ---------- tabs ----------

function showTab(name) {
  tab = name;
  for (const b of document.querySelectorAll('#tabs button')) {
    if (b.dataset.tab === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  for (const d of document.querySelectorAll('.tab')) d.hidden = d.id !== `tab-${name}`;
  if (name === 'overview') loadOverview().catch(showError);
  if (name === 'history') loadHistory().catch(showError);
  if (name === 'stats') loadStats().catch(showError);
  if (name === 'settings') renderSettings().catch(showError);
  if (name === 'people') renderPeople().catch(showError);
}

$('#tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) { showTab(b.dataset.tab); window.scrollTo(0, 0); } };

// ---------- robots ----------

let robotsTimer;
function scheduleRobots() { clearTimeout(robotsTimer); robotsTimer = setTimeout(() => loadRobots().catch(showError), 1000); }

async function loadRobots() {
  robots = await api(`/api/robots?${withMall()}`);
  for (const sel of document.querySelectorAll('.robotSelect')) {
    const keep = sel.value;
    sel.innerHTML = '<option value="">Semua robot</option>' + robots.map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
    sel.value = keep;
  }
  renderFleet();
  if (drawerFor?.kind === 'robot') updateRobotDrawer();
}

// ---------- overview: fleet board ----------

const lastState = new Map(); // robot id -> state key, so a bay whose state changed flashes once

/** What a robot is doing, worded for people. Shared by the fleet tiles and the robot detail panel. */
function robotState(r) {
  const s = r.status || {};
  // the robot app sends 0 until it has a real reading (and always 0 when its SDK is not connected), so 0 means no data, not an empty battery
  const pct = typeof s.battery === 'number' && s.battery > 0 ? Math.min(100, Math.round(s.battery)) : null;
  const estop = r.online && s.emergency;
  const level = pct == null ? '' : pct <= 20 ? 'low' : pct <= 40 ? 'mid' : '';
  let task = s.task || 'Menunggu pengunjung';
  if (!r.last_seen) task = 'Belum pernah terhubung. Isi token robot ini di aplikasinya.';
  else if (!r.online) task = `Kabar terakhir ${ago(r.last_seen)}. Periksa daya dan Wi-Fi robot.`;
  else if (s.connected === false) task = 'Aplikasi jalan, tapi tidak terhubung ke robot.';
  const battery = pct == null ? 'Belum ada data baterai' : `Baterai ${pct}%${s.charging ? ', sedang mengisi' : ''}`;
  return { pct, estop, level, task, battery };
}

function renderFleet() {
  const online = robots.filter((r) => r.online).length;
  $('#fleetSummary').textContent = robots.length ? `${online} dari ${robots.length} online. Offline berarti tidak ada kabar lebih dari 3 menit.` : '';
  if (!robots.length) {
    $('#fleet').innerHTML = `<p class="empty">Belum ada robot. ${me.role === 'staff' ? 'Minta pengelola mall menambahkannya.' : 'Tambahkan robot di Pengaturan, lalu isi tokennya di aplikasi robot.'}</p>`;
    return;
  }
  $('#fleet').innerHTML = robots.map((r) => {
    const s = r.status || {};
    const { pct, estop, level, task, battery } = robotState(r);
    const key = `${r.online}|${!!estop}|${level}|${!!s.charging}|${s.task ?? ''}`;
    const changed = lastState.has(r.id) && lastState.get(r.id) !== key;
    lastState.set(r.id, key);
    return `<article data-tone="${r.id % 4}" class="bay ${r.online ? '' : 'off'} ${estop ? 'estop' : ''} ${level} ${changed ? 'changed' : ''}">
      <div class="bay-head"><h3 class="robot-name"><button class="tile-open" data-robot="${r.id}">${esc(r.name)}<span class="sr">, lihat detail</span></button></h3><span class="state ${r.online ? 'on' : 'off'}">${r.online ? 'Online' : 'Offline'}${r.online && /^Patroli/.test(s.task || '') ? '<span class="tag patrol-tag">Patroli</span>' : ''}</span></div>
      ${isAdmin() ? `<p class="bay-mall">${esc(r.mall_name)}</p>` : ''}
      ${estop ? '<p class="estop-flag">Tombol darurat ditekan</p>' : ''}
      <p class="bay-batt"><span class="sr">${battery}</span><span class="big" aria-hidden="true">${pct ?? '–'}</span><span class="unit" aria-hidden="true">${pct == null ? '' : '%'}</span>${pct == null && r.last_seen ? '<span class="note" aria-hidden="true">belum ada data baterai</span>' : s.charging ? '<span class="note" aria-hidden="true">mengisi</span>' : ''}</p>
      <div class="gauge" aria-hidden="true"><i style="width:${pct ?? 0}%"></i></div>
      <p class="bay-task">${esc(task)}</p>
      <p class="bay-meta">${r.app_version ? `Versi ${esc(r.app_version)}` : ''}${r.online ? `, kabar ${ago(r.last_seen)}` : ''}</p>
    </article>`;
  }).join('');
}

// ---------- overview: today vs yesterday, today by hour ----------

let overviewTimer;
function scheduleOverview() { clearTimeout(overviewTimer); overviewTimer = setTimeout(() => loadOverview().catch(showError), 2000); }

async function loadOverview() {
  const today = ymd(new Date());
  const week = withMall(new URLSearchParams({ from: ymd(new Date(Date.now() - 6 * 86400_000)), to: today }));
  const day = withMall(new URLSearchParams({ from: today, to: today }));
  const [w, d] = await Promise.all([api(`/api/stats?${week}`), api(`/api/stats?${day}`)]);
  const days = Array.from({ length: 7 }, (_, i) => ymd(new Date(Date.now() - (6 - i) * 86400_000)));
  const by = Object.fromEntries(w.daily.map((x) => [x.day, x]));
  const value = (dayKey, k) => by[dayKey]?.[k] ?? 0;
  const todayRange = `from=${today}&to=${today}`;
  // the label and number open today's events of that kind in Riwayat
  const figure = (k, type, label, c) => {
    const t = value(days[6], k);
    const y = value(days[5], k);
    const diff = t - y;
    const delta = `Kemarin ${num(y)}<br><b>${diff === 0 ? 'sama' : `Hari ini ${num(Math.abs(diff))} lebih ${diff > 0 ? 'banyak' : 'sedikit'}`}</b>`;
    const max = Math.max(1, ...days.map((x) => value(x, k)));
    const bars = days.map((x, i) => `<i style="height:${Math.max(4, (value(x, k) / max) * 100)}%;${i === 6 ? `background:var(${c})` : ''}"
      data-tip="${esc(`${dayShort(x)}: ${num(value(x, k))} ${label.toLowerCase()}`)}"></i>`).join('');
    return `<div><button class="fig-open" data-hist="type=${type}&${todayRange}"><span class="label">${label}</span><span class="figure">${num(t)}</span><span class="sr">, lihat di Riwayat</span></button>
      <span class="delta">${delta}</span>
      <span class="spark" role="img" aria-label="${esc(`${label} 7 hari terakhir: ${days.map((x) => num(value(x, k))).join(', ')}`)}">${bars}</span></div>`;
  };
  const unknownToday = d.unknown_questions.reduce((a, q) => a + q.n, 0);
  $('#todayFigures').innerHTML = figure('greetings', 'greeting', 'Sapaan', '--s1') + figure('conversations', 'conversation', 'Percakapan', '--s2')
    + figure('trips', 'trip', 'Pengantaran', '--s3')
    + `<div><button class="fig-open" data-hist="type=conversation&unknown=1&${todayRange}"><span class="label">Belum terjawab</span><span class="figure">${num(unknownToday)}</span><span class="sr">, lihat di Riwayat</span></button>
      <span class="delta">${unknownToday ? `Paling sering: “${esc(d.unknown_questions[0].question)}”` : 'Semua pertanyaan hari ini terjawab.'}</span>
      <a href="#unknown" data-go="stats">Tindak lanjuti di Statistik</a></div>`;
  $('#hoursToday').innerHTML = hoursChart(d, new Date().getHours(), todayRange);
}

// ---------- overview: live timeline ----------

let timeline = [];

async function loadTimeline() {
  timeline = await api(`/api/events?${withMall(new URLSearchParams({ limit: 30 }))}`);
  renderTimeline();
}

function upsertTimeline(ev) {
  const i = timeline.findIndex((t) => t.id === ev.id);
  if (i >= 0) timeline[i] = ev;
  else timeline = [ev, ...timeline].slice(0, 30);
  renderTimeline(i < 0 ? ev.id : null);
}

function renderTimeline(newId) {
  const sorted = [...timeline].sort((a, b) => b.at.localeCompare(a.at)); // retried events can arrive late
  $('#timeline').innerHTML = sorted.length ? sorted.map((e) => {
    const d = e.data || {};
    const kind = e.level === 'info' ? `k-${e.type}` : e.ack_at ? '' : `k-${e.level}`;
    let detail = '';
    if (e.type === 'conversation') detail = `“${esc(d.question)}”${d.unknown ? '<span class="tag">belum terjawab</span>' : ''}`;
    else if (e.type === 'trip') detail = `${esc(d.spot)}, ${esc(TRIP_RESULT[d.result] || d.result)}`;
    else if (e.type !== 'greeting') detail = d.question ? `“${esc(d.question)}”` : esc(e.message);
    if (e.level !== 'info' && e.ack_at) detail += ` <span class="tag">ditangani ${esc(e.ack_by)}</span>`;
    return `<li class="${kind} ${e.id === newId ? 'new' : ''}">
      <time datetime="${esc(e.at)}" title="${esc(fmt(e.at))}">${hm(e.at)}</time>
      <p class="what"><button class="tl-open" data-event="${e.id}">${esc(typeLabel(e))}</button> <span>${esc(e.robot_name)}</span></p>
      ${detail ? `<p class="detail">${detail}</p>` : ''}
    </li>`;
  }).join('') : '<li class="empty">Belum ada aktivitas. Sapaan, percakapan, dan pengantaran muncul di sini begitu terjadi.</li>';
}

let pendingAnchor = null; // a section to scroll to once the tab it is on has loaded
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-go]');
  if (!a) return;
  e.preventDefault();
  if (drawer.open) drawer.close();
  pendingAnchor = a.getAttribute('href')?.startsWith('#') ? a.getAttribute('href') : null;
  showTab(a.dataset.go);
  if (!pendingAnchor) window.scrollTo(0, 0);
});

// ---------- wall screen: clock and full screen ----------

function tick() {
  const d = new Date();
  $('#clock').innerHTML = `${hm(d)}<small>${d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long' })}</small>`;
}

$('#modeBtn').onclick = () => setMode(isDark() ? 'light' : 'dark');
$('#fullBtn').hidden = !document.fullscreenEnabled;
$('#fullBtn').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
document.addEventListener('fullscreenchange', () => { $('#fullBtn').textContent = document.fullscreenElement ? 'Keluar layar penuh' : 'Layar penuh'; });

// ---------- alerts ----------

async function loadAlerts() {
  alerts = await api(`/api/events?${withMall(new URLSearchParams({ alerts: 1, limit: 100 }))}`);
  renderAlerts();
}

const where = (a) => esc(a.robot_name) + (isAdmin() ? `, ${esc(a.mall_name)}` : '');

function renderAlerts() {
  const open = alerts.filter((a) => !a.ack_at);
  document.body.classList.toggle('has-urgent', open.some((a) => URGENT.has(a.type)));
  const done = alerts.filter((a) => a.ack_at);
  $('#alertCount').hidden = !open.length;
  $('#alertCount').textContent = open.length;
  document.title = open.length ? `(${open.length}) Timo` : 'Timo';

  $('#urgent').innerHTML = open.filter((a) => URGENT.has(a.type)).map((a) => `
    <div class="urgent-item ${fresh.has(a.id) ? 'new' : ''}">
      <h2>${URGENT_TITLE[a.type]}</h2>
      <p class="where">${where(a)}, ${ago(a.at)} (pukul ${hm(a.at)})</p>
      ${a.data?.question ? `<blockquote>“${esc(a.data.question)}”</blockquote>` : a.message ? `<p>${esc(a.message)}</p>` : ''}
      <button data-ack="${a.id}" aria-keyshortcuts="Shift+D">Tandai ditangani</button>
    </div>`).join('');
  fresh.clear();
  if (drawerFor?.kind === 'robot') updateRobotDrawer();

  $('#tab-alerts').innerHTML = `
    <h1>Peringatan</h1>
    <div class="feed-head"><h2>Belum ditangani</h2><span class="muted">${open.length}</span></div>
    ${open.length ? `<ol class="feed">${open.map(feedItem).join('')}</ol>` : '<p class="empty">Tidak ada yang perlu ditangani.</p>'}
    ${done.length ? `<div class="feed-head"><h2>Sudah ditangani</h2><span class="muted">${done.length} terakhir</span></div>
    <ol class="feed">${done.map(feedItem).join('')}</ol>` : ''}`;
}

function feedItem(a) {
  return `<li class="${a.ack_at ? 'done' : a.level}">
    <p class="time">${hm(a.at)}<small>${dayLabel(a.at)}</small></p>
    <div>
      <h3><button class="link" data-event="${a.id}">${esc(typeLabel(a))}</button></h3>
      <p class="where"><span class="level">${LEVELS[a.level]}</span>, ${where(a)}</p>
      ${a.message ? `<p class="msg">${esc(a.message)}</p>` : ''}
      ${a.data?.question ? `<blockquote>“${esc(a.data.question)}”</blockquote>` : ''}
    </div>
    <div class="act">${a.ack_at
      ? `<span class="muted">Ditangani ${esc(a.ack_by)},<br>${dayLabel(a.ack_at).toLowerCase()} ${hm(a.ack_at)}</span>`
      : `<button data-ack="${a.id}">Tandai ditangani</button>`}</div>
  </li>`;
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ack]');
  if (!b) return;
  for (const x of document.querySelectorAll(`[data-ack="${b.dataset.ack}"]`)) x.disabled = true;
  try {
    const ev = await api(`/api/events/${b.dataset.ack}/ack`, { method: 'POST' });
    upsertAlert(ev);
    upsertTimeline(ev);
    if (drawerFor?.kind === 'event' && drawerFor.id === ev.id) renderEventDrawer(ev);
    toast(`${typeLabel(ev)} dari ${ev.robot_name} ditandai ditangani.`);
  } catch (err) { showError(err); b.disabled = false; }
});

function upsertAlert(ev) {
  const i = alerts.findIndex((a) => a.id === ev.id);
  if (i >= 0) alerts[i] = ev; else alerts.unshift(ev);
  if (i < 0 && URGENT.has(ev.type)) fresh.add(ev.id);
  renderAlerts();
  return i < 0;
}

// ---------- live updates, sound, notifications ----------

function connectStream() {
  const es = new EventSource('/api/stream');
  es.onopen = () => Promise.all([loadAlerts(), loadTimeline()]).catch(showError); // catch up on anything missed while disconnected
  es.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.kind === 'robot') { scheduleRobots(); if (settingsView?.id === msg.robot_id) refreshRobotSettings(msg.robot_id).catch(showError); return; }
    if (msg.kind === 'people') { // only the list is redrawn, so a half-filled form keeps its input
      if (tab === 'people' && me.role !== 'staff') api('/api/people').then((p) => { people = p; renderPeopleList(); }).catch(showError);
      return;
    }
    if (msg.kind === 'pose') { // up to 1/s per moving robot: store it, and only move the marker if this robot's map is open
      storePose(msg.robot_id, msg.pose);
      const r = robots.find((x) => x.id === msg.robot_id);
      if (r && robotDetail?.id === msg.robot_id && robotDetail.map) placeRobot(r, robotDetail.map);
      return;
    }
    if (msg.kind === 'map') { // a robot uploaded a new map: refresh the open panel's map section
      scheduleRobots();
      if (drawerFor?.kind === 'robot' && drawerFor.id === msg.robot_id && robotDetail) {
        api(`/api/robots/${msg.robot_id}/map`).then((map) => {
          // a form being filled in is not wiped; if the spots changed underneath it, saving gets a 409 and reloads
          if (drawerFor?.id !== msg.robot_id || !robotDetail || spotEdit?.form || spotEdit?.drag || spotEdit?.listDrag || laneEdit?.drag) return;
          // our own save echoes back here; re-rendering it again would drop the keyboard focus
          if (map.at === robotDetail.map?.at && map.spots_updated_at === robotDetail.map?.spots_updated_at
            && map.lanes.updated_at === robotDetail.map?.lanes?.updated_at) return;
          const keepDraft = laneEdit && laneDirty(); // an unsaved lane draft stays; saving it then gets a 409 and reloads
          robotDetail.map = keepDraft ? { ...map, lanes: robotDetail.map.lanes } : map;
          if (laneEdit && !keepDraft) startLaneEdit(); else renderMap();
        }).catch(showError);
      }
      return;
    }
    if (msg.kind === 'questions') { // someone marked an unanswered question as added (or undid it)
      if (tab === 'stats') loadStats().catch(showError);
      if (tab === 'overview') scheduleOverview();
      return;
    }
    const ev = msg.event;
    if (mallId() && String(ev.mall_id) !== mallId()) return;
    upsertTimeline(ev);
    if (drawerFor?.kind === 'robot' && drawerFor.id === ev.robot_id && robotDetail) {
      robotDetail.events = [ev, ...robotDetail.events.filter((x) => x.id !== ev.id)].slice(0, 15);
      updateRobotDrawer();
      if (ev.type === 'lanes_applied' && robotDetail.map) { // only the status line changes, so a drawing in progress is untouched
        robotDetail.map.lanes_applied = { at: ev.at, level: ev.level, message: ev.message, data: ev.data };
        if ($('#laneApplied')) $('#laneApplied').innerHTML = laneApplied(robotDetail.map); else if (!spotEdit && !laneEdit) renderMap();
      }
    }
    if (['greeting', 'conversation', 'trip'].includes(ev.type) && tab === 'overview') scheduleOverview();
    if (ev.level === 'info') return;
    if (upsertAlert(ev)) notify(ev);
  };
}

function notify(ev) {
  beep(URGENT.has(ev.type) ? 3 : 1);
  if (soundOn && window.Notification?.permission === 'granted') {
    new Notification(`${URGENT_TITLE[ev.type] || typeLabel(ev)}: ${ev.robot_name}`, {
      body: ev.data?.question || ev.message || '',
      tag: `ev${ev.id}`,
      requireInteraction: URGENT.has(ev.type),
    });
  }
}

function beep(times = 1) {
  if (!soundOn || !audio) return;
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

// Browsers only allow sound and notifications after a click, so this has to be a button.
$('#notifyBtn').onclick = async () => {
  soundOn = !soundOn;
  if (soundOn) {
    audio ??= new AudioContext();
    await audio.resume();
    if (window.Notification && Notification.permission === 'default') await Notification.requestPermission();
    beep();
  }
  $('#notifyBtn').setAttribute('aria-pressed', soundOn);
  $('#notifyBtn').textContent = soundOn ? 'Bunyi menyala' : 'Bunyi mati';
};

// ---------- chart tooltip (hover and keyboard focus) ----------

const tip = $('#tip');
function showTip(el) {
  tip.textContent = el.dataset.tip;
  tip.hidden = false;
  const r = el.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(innerWidth - t.width - 8, Math.max(8, r.left + r.width / 2 - t.width / 2))}px`;
  tip.style.top = `${Math.max(8, r.top - t.height - 8)}px`;
}
function showTipAt(text, x, y) {
  tip.textContent = text;
  tip.hidden = false;
  const t = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(innerWidth - t.width - 8, Math.max(8, x - t.width / 2))}px`;
  tip.style.top = `${Math.max(8, y - t.height - 10)}px`;
}
const onTip = (e) => {
  if (e.target.closest?.('.battery-chart svg')) return; // that chart places its own tooltip
  const el = e.target.closest?.('[data-tip]');
  if (el) showTip(el); else tip.hidden = true;
};
document.addEventListener('pointerover', onTip);
document.addEventListener('focusin', onTip);
document.addEventListener('scroll', () => { tip.hidden = true; }, true);

// ---------- history ----------

// Filters the form has no control for (set by links from Dashboard, Statistik, and the detail panel). Always shown as removable chips.
const hx = { types: '', alerts: '', unknown: '', hour: '', spot: '', question: '' };
const QUICK = [
  ['Semua', {}],
  ['Hanya peringatan', { alerts: '1' }],
  ['Percakapan', { type: 'conversation' }],
  ['Belum terjawab', { type: 'conversation', unknown: '1' }],
  ['Pengantaran', { type: 'trip' }],
  ['Sapaan', { type: 'greeting' }],
];
const hf = () => $('#historyForm');
const defaultFrom = () => ymd(new Date(Date.now() - 6 * 86400_000));

function historyParams() {
  const p = withMall(new URLSearchParams([...new FormData(hf())].filter(([, v]) => v.trim())));
  if (hx.types && !p.get('type')) p.set('type', hx.types);
  for (const k of ['alerts', 'unknown', 'hour', 'spot', 'question']) if (hx[k]) p.set(k, hx[k]);
  return p;
}

/** Opens Riwayat with exactly these filters (anything not given is cleared; dates default to the last 7 days). */
function goHistory(f) {
  const form = hf();
  form.q.value = f.q || '';
  form.robot_id.value = f.robot_id || '';
  const multi = (f.type || '').includes(',');
  form.type.value = multi ? '' : f.type || '';
  form.from.value = f.from || defaultFrom();
  form.to.value = f.to || ymd(new Date());
  for (const k of Object.keys(hx)) hx[k] = '';
  if (multi) hx.types = f.type;
  for (const k of ['alerts', 'unknown', 'hour', 'spot', 'question']) hx[k] = f[k] || '';
  if (drawer.open) drawer.close();
  showTab('history');
  window.scrollTo(0, 0);
}

function renderHistoryFilters() {
  const form = hf();
  const cur = { type: form.type.value, alerts: hx.alerts, unknown: hx.unknown };
  $('#quickChips').innerHTML = QUICK.map(([label, f], i) => {
    const on = (f.type || '') === cur.type && (f.alerts || '') === cur.alerts && (f.unknown || '') === cur.unknown && !hx.types;
    return `<button type="button" data-quick="${i}" aria-pressed="${on}">${label}</button>`;
  }).join('');
  const robot = robots.find((r) => String(r.id) === form.robot_id.value);
  const chips = [
    form.q.value.trim() && ['q', `Cari “${form.q.value.trim()}”`],
    robot && ['robot_id', `Robot: ${robot.name}`],
    form.type.value && ['type', `Jenis: ${typeLabel(form.type.value)}`],
    hx.types && ['types', `Jenis: ${hx.types.split(',').map(typeLabel).join(', ')}`],
    hx.alerts && ['alerts', 'Hanya peringatan'],
    hx.unknown && ['unknown', 'Belum terjawab'],
    hx.hour && ['hour', `Jam ${hourLabel(Number(hx.hour))}–${hourLabel(Number(hx.hour) + 1)}`],
    hx.spot && ['spot', `Tujuan: ${hx.spot}`],
    hx.question && ['question', `Pertanyaan “${hx.question}”`],
  ].filter(Boolean);
  $('#activeFilters').innerHTML = chips.length ? `<span class="muted">Filter aktif:</span>
    ${chips.map(([k, label]) => `<button type="button" class="filter-chip" data-unfilter="${k}" aria-label="Hapus filter ${esc(label)}">${esc(label)}<span aria-hidden="true">×</span></button>`).join('')}
    ${chips.length > 1 ? '<button type="button" class="link" data-unfilter="*">Hapus semua filter</button>' : ''}` : '';
}

document.addEventListener('click', (e) => {
  const q = e.target.closest('[data-quick]');
  const u = e.target.closest('[data-unfilter]');
  if (!q && !u) return;
  const form = hf();
  if (q) {
    const f = QUICK[q.dataset.quick][1];
    form.type.value = f.type || '';
    hx.types = '';
    hx.alerts = f.alerts || '';
    hx.unknown = f.unknown || '';
  } else if (u.dataset.unfilter === '*') {
    goHistory({ from: form.from.value, to: form.to.value });
    return;
  } else if (['q', 'robot_id', 'type'].includes(u.dataset.unfilter)) {
    form[u.dataset.unfilter].value = '';
  } else {
    hx[u.dataset.unfilter] = '';
  }
  loadHistory().catch(showError);
});

hf().addEventListener('submit', (e) => { e.preventDefault(); loadHistory().catch(showError); });
hf().addEventListener('change', (e) => {
  if (e.target.name === 'type') hx.types = '';
  if (e.target.name !== 'q') loadHistory().catch(showError);
});
let searchTimer;
hf().q.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => loadHistory().catch(showError), 350); });
$('#moreBtn').onclick = () => loadHistory(true).catch(showError);

// a click anywhere on a row opens it, like its time button does
$('#historyBody').addEventListener('click', (e) => {
  if (e.target.closest('button, a')) return;
  e.target.closest('tr')?.querySelector('[data-event]')?.click();
});

let historyShown = 0;
// every event matching the current filters, not only the rows on screen; the server sends it as a download
$('#csvBtn').onclick = () => {
  location.href = `/api/events.csv?${historyParams()}`;
  toast('CSV diunduh sesuai filter di atas. Bisa dibuka di Excel atau Google Sheets.');
};

async function loadHistory(more = false) {
  renderHistoryFilters();
  const p = historyParams();
  p.set('limit', 100);
  if (more && historyBefore) p.set('before', historyBefore);
  const rows = await api(`/api/events?${p}`);
  historyShown = more ? historyShown + rows.length : rows.length;
  $('#historyCount').textContent = historyShown ? `${num(historyShown)}${rows.length === 100 ? '+' : ''} event.` : '';
  const html = rows.map((e) => `<tr class="${e.level}">
    <td data-label="Waktu"><button class="link" data-event="${e.id}">${fmt(e.at)}</button></td>
    <td data-label="Robot">${esc(e.robot_name)}</td>
    <td data-label="Jenis">${esc(typeLabel(e))}${e.level !== 'info' ? `<br><span class="muted">${LEVELS[e.level]}</span>` : ''}</td>
    <td data-label="Isi">${detail(e)}</td>
    <td data-label="Ditangani">${e.ack_at ? esc(e.ack_by) : e.level === 'info' ? '' : '<span class="muted">Belum</span>'}</td></tr>`).join('');
  if (more) $('#historyBody').insertAdjacentHTML('beforeend', html);
  else $('#historyBody').innerHTML = html || '<tr><td colspan="5" class="empty">Tidak ada event yang cocok. Hapus salah satu filter atau perluas rentang tanggal.</td></tr>';
  historyBefore = rows.at(-1)?.id;
  $('#moreBtn').hidden = rows.length < 100;
}

function detail(e) {
  const d = e.data || {};
  if (e.type === 'conversation') {
    const tags = [d.unknown && 'belum terjawab', d.guide_to && `antar ke ${d.guide_to}`, d.staff && `petugas: ${d.staff}`, d.channel === 'typed' && 'diketik']
      .filter(Boolean).map((t) => `<span class="tag">${esc(t)}</span>`).join('');
    return `<b>Tanya:</b> ${esc(d.question)}${tags}<br><b>Jawab:</b> ${esc(d.answer)}`;
  }
  if (e.type === 'trip') return `${esc(d.spot)}, ${esc(TRIP_RESULT[d.result] || d.result)}`;
  return esc(e.message) + (d.question ? ` <i>“${esc(d.question)}”</i>` : '');
}

// ---------- statistics ----------

$('#statsForm').addEventListener('submit', (e) => { e.preventDefault(); loadStats().catch(showError); });

const niceMax = (v) => { const p = 10 ** Math.floor(Math.log10(Math.max(v, 1))); return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((x) => x >= v); };
const dayShort = (day) => new Date(`${day}T00:00:00`).toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric' });
const dayLong = (day) => new Date(`${day}T00:00:00`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long' });
const hourLabel = (h) => `${String(h).padStart(2, '0')}.00`;

const table = (head, rows) => `<table class="rows"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
  <tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td data-label="${head[i]}" class="${/^[\d.,]+$/.test(c) ? 'num' : ''}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

function gridLines(max) {
  return [max, max / 2].filter((v) => Number.isInteger(v))
    .map((v) => `<div class="grid" style="bottom:${(v / max) * 100}%"><span>${num(v)}</span></div>`).join('')
    + '<div class="grid" style="bottom:0;border:0"><span>0</span></div>';
}

function dailyChart(s, from, to, extra = '') {
  const days = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400_000) days.push(new Date(t).toISOString().slice(0, 10));
  const by = Object.fromEntries(s.daily.map((d) => [d.day, d]));
  const series = [['greetings', 'Sapaan', '--s1'], ['conversations', 'Percakapan', '--s2'], ['trips', 'Pengantaran', '--s3']];
  const max = niceMax(Math.max(1, ...s.daily.flatMap((d) => series.map(([k]) => d[k]))));
  const every = Math.ceil(days.length / 10);
  const zero = { greetings: 0, conversations: 0, trips: 0 };
  const cols = days.map((day) => {
    const d = by[day] || zero;
    const text = `${dayLong(day)}\n${series.map(([k, name]) => `${name}: ${num(d[k])}`).join('\n')}`;
    return `<div class="col" role="button" tabindex="0" data-hist="from=${day}&to=${day}${extra}" data-tip="${esc(`${text}\nKlik untuk melihat event hari ini`)}" aria-label="${esc(`${text.replace(/\n/g, ', ')}. Lihat di Riwayat`)}">
      ${series.map(([k, , c]) => `<i class="${d[k] ? '' : 'zero'}" style="--c:var(${c});height:${(d[k] / max) * 100}%"></i>`).join('')}</div>`;
  }).join('');
  return `
    <div class="legend" aria-hidden="true">${series.map(([, name, c]) => `<span style="--c:var(${c})">${name}</span>`).join('')}</div>
    <div class="plot">${gridLines(max)}${cols}</div>
    <div class="xaxis" aria-hidden="true">${days.map((day, i) => `<span>${i % every ? '' : esc(dayShort(day))}</span>`).join('')}</div>
    <details class="table-view"><summary>Lihat sebagai tabel</summary>
      ${table(['Tanggal', 'Sapaan', 'Percakapan', 'Pengantaran'], days.map((day) => { const d = by[day] || zero; return [esc(dayShort(day)), num(d.greetings), num(d.conversations), num(d.trips)]; }))}
    </details>`;
}

/** With 
ow (the current hour) the chart emphasises that hour and greys the rest. */
function hoursChart(s, now, range) {
  const by = Object.fromEntries(s.hours.map((h) => [h.hour, h.n]));
  const used = s.hours.map((h) => h.hour);
  const first = Math.min(8, ...used);
  const last = Math.max(22, ...used);
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const peak = s.hours.reduce((a, h) => (h.n > (a?.n ?? 0) ? h : a), null);
  const max = niceMax(Math.max(1, peak?.n ?? 0));
  const cols = hours.map((h) => {
    const n = by[h] || 0;
    const text = `${hourLabel(h)}–${hourLabel(h + 1)}: ${num(n)} sapaan dan percakapan`;
    const pct = (n / max) * 100;
    return `<div class="col" role="button" tabindex="0" data-hist="type=greeting,conversation&hour=${h}&${range}" data-tip="${esc(`${text}\nKlik untuk melihat event jam ini`)}" aria-label="${esc(`${text}. Lihat di Riwayat`)}">
      <i class="${n ? '' : 'zero'}" style="--c:var(${now == null || h === now ? '--s1' : '--quiet-bar'});height:${pct}%"></i>
      ${peak && h === peak.hour ? `<span class="peak" style="--h:${pct}%">${num(n)}</span>` : ''}</div>`;
  }).join('');
  return `
    <p class="muted">${peak ? `Paling ramai pukul ${hourLabel(peak.hour)}–${hourLabel(peak.hour + 1)}, waktu mall.` : 'Belum ada sapaan atau percakapan.'}</p>
    <div class="plot">${gridLines(max)}${cols}</div>
    <div class="xaxis" aria-hidden="true">${hours.map((h) => `<span>${h % 3 ? '' : String(h).padStart(2, '0')}</span>`).join('')}</div>
    <details class="table-view"><summary>Lihat sebagai tabel</summary>
      ${table(['Jam', 'Jumlah'], hours.map((h) => [hourLabel(h), num(by[h])]))}
    </details>`;
}

/** A ranked list; each name opens the matching events in Riwayat (hist gives the filter), with optional buttons per row. */
function ranked(rows, { name, note, cls = '', hist, actions, empty = 'Belum ada data di rentang ini.' }) {
  if (!rows.length) return `<p class="empty">${empty}</p>`;
  const max = Math.max(...rows.map((r) => r.n));
  return `<ol class="ranked ${cls}">${rows.map((r) => `<li>
    <span>${hist ? `<button class="link" data-hist="${esc(hist(r))}">${esc(r[name])}</button>` : esc(r[name])}</span>
    <span class="bar" style="width:${(r.n / max) * 100}%" aria-hidden="true"></span>
    <span class="n">${num(r.n)}<span class="sr"> kali</span></span>
    ${note ? `<small>${note(r)}</small>` : ''}
    ${actions ? `<span class="row-actions">${actions(r)}</span>` : ''}</li>`).join('')}</ol>`;
}

async function loadStats() {
  const f = $('#statsForm');
  const p = withMall(new URLSearchParams([...new FormData(f)].filter(([, v]) => v)));
  const s = await api(`/api/stats?${p}`);
  const sum = (k) => s.daily.reduce((a, d) => a + d[k], 0);
  const unknownTotal = s.unknown_questions.reduce((a, q) => a + q.n, 0);
  const range = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  // every link from here keeps the statistics' date range and robot
  const keep = `&from=${f.from.value}&to=${f.to.value}${f.robot_id.value ? `&robot_id=${f.robot_id.value}` : ''}`;
  const hq = (q) => new URLSearchParams({ question: q }).toString();
  $('#statsTitle').textContent = `Statistik ${range(f.from.value)} sampai ${range(f.to.value)}`;
  $('#statsBody').innerHTML = `
    <div class="figures">
      <div><span class="figure">${num(sum('greetings'))}</span><button class="link" data-hist="type=greeting${keep}">Sapaan</button></div>
      <div><span class="figure">${num(sum('conversations'))}</span><button class="link" data-hist="type=conversation${keep}">Percakapan</button></div>
      <div><span class="figure">${num(sum('trips'))}</span><button class="link" data-hist="type=trip${keep}">Pengantaran</button></div>
      <div><span class="figure">${num(unknownTotal)}</span><a href="#unknown">Pertanyaan belum terjawab</a></div>
    </div>
    <div class="charts">
      <section class="section"><div class="section-head"><h2>Per hari</h2></div>${dailyChart(s, f.from.value, f.to.value, keep.replace(/&from=[^&]*&to=[^&]*/, ''))}</section>
      <section class="section"><div class="section-head"><h2>Jam ramai</h2></div>${hoursChart(s, null, keep.slice(1))}</section>
    </div>
    <section class="section" id="unknown">
      <div class="section-head"><h2>Pertanyaan yang belum bisa dijawab robot</h2>
        <p>Tambahkan jawabannya ke informasi mall di aplikasi robot, lalu tandai di sini supaya daftarnya berkurang. Kalau pertanyaan itu masih belum terjawab setelahnya, pertanyaan itu muncul lagi.</p></div>
      ${ranked(s.unknown_questions, {
        name: 'question',
        cls: 'unknown',
        empty: 'Tidak ada pertanyaan yang belum terjawab di rentang ini.',
        note: (q) => `${isAdmin() && !mallId() ? `${esc(q.mall_name)}, ` : ''}terakhir ditanyakan ${esc(fmt(q.last_at))}`,
        hist: (q) => `type=conversation&unknown=1&${hq(q.question)}${keep}`,
        actions: (q) => `<button class="small" data-copy="${esc(q.question)}">Salin</button>
          <button class="small" data-resolve="${q.mall_id}" data-q="${esc(q.question)}">Sudah ditambahkan ke info mall</button>`,
      })}
      ${s.resolved_questions.length ? `<details class="resolved"><summary>Sudah ditambahkan ke info mall (${s.resolved_questions.length} terakhir)</summary>
        <ul>${s.resolved_questions.map((r) => `<li><span>“${esc(r.question)}”<small>${isAdmin() && !mallId() ? `${esc(r.mall_name)}, ` : ''}ditandai ${esc(r.resolved_by)}, ${esc(fmt(r.resolved_at))}</small></span>
          <button class="small" data-unresolve="${r.mall_id}" data-q="${esc(r.question)}">Batalkan</button></li>`).join('')}</ul></details>` : ''}
    </section>
    <div class="charts pair">
      <section class="section"><div class="section-head"><h2>Pertanyaan paling sering</h2></div>
        ${ranked(s.top_questions, { name: 'question', hist: (q) => `type=conversation&${hq(q.question)}${keep}` })}</section>
      <section class="section"><div class="section-head"><h2>Tujuan pengantaran</h2></div>
        ${ranked(s.spots, { name: 'spot', hist: (x) => `type=trip&${new URLSearchParams({ spot: x.spot })}${keep}`, note: (x) => `${num(x.arrived)} sampai, ${num(x.n - x.arrived)} batal atau gagal` })}</section>
    </div>`;
  if (pendingAnchor) { scrollToSection(document.querySelector(pendingAnchor)); pendingAnchor = null; }
}

/** Scrolls a section into view below whatever is stuck to the top of the screen (top bar, urgent call). */
function scrollToSection(el) {
  if (!el) return;
  el.scrollIntoView();
  const stuck = [...document.querySelectorAll('.side, #urgent')]
    .filter((x) => getComputedStyle(x).position === 'sticky' && x.offsetWidth > innerWidth / 2) // not the side rail
    .map((x) => x.getBoundingClientRect().bottom);
  if (stuck.length) window.scrollBy(0, -Math.max(...stuck) - 16);
}

// ---------- unanswered questions: copy, mark as added to the mall info, undo ----------

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); } catch { // the clipboard API needs https or localhost; a LAN address over http falls back
    const t = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(t);
    t.select();
    document.execCommand('copy');
    t.remove();
  }
}

async function setResolved(mall, question, resolved) {
  await api(`/api/questions/${resolved ? 'resolve' : 'unresolve'}`, { method: 'POST', body: { mall_id: Number(mall), question } });
  if (tab === 'stats') await loadStats();
  scheduleOverview();
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy], [data-resolve], [data-unresolve]');
  if (!b) return;
  try {
    if (b.dataset.copy != null) {
      await copyText(b.dataset.copy);
      toast(`Disalin: “${b.dataset.copy}”`);
    } else if (b.dataset.resolve) {
      b.disabled = true;
      b.closest('li')?.classList.add('leaving');
      const { resolve: mall, q } = b.dataset;
      await setResolved(mall, q, true);
      toast(`“${q}” ditandai sudah ditambahkan.`, { label: 'Batalkan', run: () => setResolved(mall, q, false).catch(showError) });
    } else {
      b.disabled = true;
      await setResolved(b.dataset.unresolve, b.dataset.q, false);
      toast(`“${b.dataset.q}” kembali ke daftar belum terjawab.`);
    }
  } catch (err) { showError(err); b.disabled = false; }
});

// ---------- links into Riwayat, and keyboard use of chart bars ----------

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-hist]');
  if (el) goHistory(Object.fromEntries(new URLSearchParams(el.dataset.hist)));
});
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role="button"][data-hist]')) { e.preventDefault(); e.target.click(); }
});

// ---------- toast ----------

let toastTimer;
function toast(text, action) {
  const t = $('#toast');
  const host = drawer.open ? drawer : document.body; // an open modal makes the rest of the page inert, so its undo button must live inside it
  if (t.parentElement !== host) host.append(t);
  t.innerHTML = `<span>${esc(text)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
  if (action) t.querySelector('button').onclick = () => { t.innerHTML = ''; action.run(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.innerHTML = ''; }, action ? 10_000 : 3500);
}

// ---------- detail panel (robot or event) ----------

const drawer = $('#drawer');
let drawerFor = null; // { kind: 'robot' | 'event' | 'keys', id }
let robotDetail = null;

function openDrawer(what, title, sub, html) {
  drawerFor = what;
  drawer.classList.remove('map-big'); // every panel opens at its normal size
  $('#drawerTitle').textContent = title;
  $('#drawerSub').innerHTML = sub;
  $('#drawerBody').innerHTML = html;
  $('#drawerBody').scrollTop = 0;
  tip.hidden = true;
  if (!drawer.open) drawer.showModal();
}
drawer.addEventListener('close', () => { drawerFor = null; robotDetail = null; spotEdit = null; laneEdit = null; settingsView = null; tip.hidden = true; });
const keepSettings = () => settingsView?.dirty && !confirm('Perubahan pengaturan robot belum disimpan. Buang perubahan itu?');
// Esc closes the spot form (or drops the lane selection) first, then the big map, then the panel
drawer.addEventListener('cancel', (e) => {
  if (keepSettings()) e.preventDefault();
  else if (spotEdit?.form) { e.preventDefault(); closeSpotForm(); } else if (laneEdit?.sel) { e.preventDefault(); laneEdit.sel = null; renderMap(); }
  else if (laneEdit && laneDirty()) { e.preventDefault(); toast('Jalur belum disimpan. Tekan Simpan jalur, atau Selesai untuk membuang perubahan.'); }
  else if (mapBig()) { e.preventDefault(); setMapBig(false); }
});
drawer.addEventListener('click', (e) => { // backdrop or Tutup (which only shrinks the big map back into the panel)
  if (e.target.closest('[data-close]') && mapBig()) setMapBig(false);
  else if ((e.target === drawer || e.target.closest('[data-close]')) && !keepSettings()) drawer.close();
});

// the big map is the same panel grown to fill the screen with only the map in it, so the live marker,
// the spot editor and the scale maths (all based on the image's on-screen box) work unchanged at the larger size
const mapBig = () => drawer.classList.contains('map-big');
function setMapBig(on) {
  drawer.classList.toggle('map-big', on);
  renderMap(); // relabels the toggle
  $('[data-map-big]')?.focus();
  $('#drawerBody').scrollTop = 0;
}

document.addEventListener('click', (e) => {
  const r = e.target.closest('[data-robot]');
  const ev = e.target.closest('[data-event]');
  if (r) openRobot(Number(r.dataset.robot)).catch(showError);
  else if (ev) openEvent(Number(ev.dataset.event)).catch(showError);
});

async function openRobot(id) {
  const r = robots.find((x) => x.id === id);
  if (!r) return;
  const today = ymd(new Date());
  const [events, todayStats, battery, map] = await Promise.all([
    api(`/api/events?${new URLSearchParams({ robot_id: id, limit: 15 })}`),
    api(`/api/stats?${new URLSearchParams({ robot_id: id, from: today, to: today })}`),
    api(`/api/robots/${id}/battery?hours=24`),
    r.map_at ? api(`/api/robots/${id}/map`) : null,
  ]);
  robotDetail = { id, events, todayStats, battery, map };
  spotEdit = null;
  laneEdit = null;
  storePose(id, map?.pose);
  openDrawer({ kind: 'robot', id }, r.name, '', `
    <dl id="robotFacts" class="facts"></dl>
    ${me.role !== 'staff' ? `<div class="drawer-actions"><button data-robot-settings="${id}">Pengaturan robot</button></div>` : ''}
    <section id="robotMap">${mapSection(r, map)}</section>
    <section><h3>Baterai 24 jam terakhir</h3>${batteryChart(battery)}</section>
    <section><h3>Hari ini</h3>${robotToday(id, todayStats)}</section>
    <section id="robotAlerts"></section>
    <section><h3>Aktivitas terakhir</h3><ol id="robotActivity" class="mini-list"></ol>
      <div class="drawer-actions"><button data-hist="robot_id=${id}">Lihat semua riwayat robot ini</button></div></section>`);
  updateRobotDrawer();
}

/** Refreshes only the live parts of the open robot panel, so focus and scroll stay put. */
function updateRobotDrawer() {
  const r = robots.find((x) => x.id === drawerFor?.id);
  if (!r || !robotDetail || !$('#robotFacts')) return;
  const s = r.status || {};
  const st = robotState(r);
  $('#drawerSub').innerHTML = `<span class="state ${r.online ? 'on' : 'off'}">${r.online ? 'Online' : 'Offline'}</span>${isAdmin() ? ` ${esc(r.mall_name)}` : ''}`;
  const yesNo = (v, yes, no) => (r.online && typeof v === 'boolean' ? (v ? yes : no) : 'Tidak diketahui');
  $('#robotFacts').innerHTML = [
    ['Baterai', st.pct == null ? 'Belum ada data' : `${st.pct}%${s.charging ? ', sedang mengisi' : ''}`],
    ['Kabar terakhir', r.last_seen ? `${ago(r.last_seen)}` : 'Belum pernah'],
    ['Sedang', st.task, 'wide'],
    ['Terhubung ke robot', yesNo(s.connected, 'Ya', 'Tidak')],
    ['Tombol darurat', yesNo(s.emergency, 'Ditekan', 'Tidak ditekan')],
    ['Versi aplikasi', r.app_version || '–'],
    ['ID perangkat', r.device_id || '–'],
  ].map(([k, v, cls]) => `<div class="${cls || ''}"><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
  if (robotDetail.map && $('#mapMarks')) updateMapMarks(r, robotDetail.map);
  const open = alerts.filter((a) => a.robot_id === r.id && !a.ack_at);
  $('#robotAlerts').innerHTML = open.length ? `<h3>Perlu ditangani</h3><ol class="feed">${open.map(feedItem).join('')}</ol>` : '';
  $('#robotActivity').innerHTML = robotDetail.events.length ? robotDetail.events.map((e) => `<li>
    <button class="link" data-event="${e.id}"><time datetime="${esc(e.at)}">${dayLabel(e.at) === 'Hari ini' ? '' : `${dayLabel(e.at)} `}${hm(e.at)}</time> ${esc(typeLabel(e))}</button>
    <span class="muted">${eventSummary(e)}</span></li>`).join('') : '<li class="empty">Belum ada aktivitas.</li>';
}

// ---------- robot settings (managers and admin; the robot sends them with every heartbeat and polls ours) ----------
// The form is built from /robotsettings.js, the same keys and ranges the server validates against.

let settingsView = null; // { id, data: GET /api/robots/:id/settings, dirty }

async function openRobotSettings(id) {
  const r = robots.find((x) => x.id === id);
  if (!r) return;
  let data = null;
  let missing = '';
  try { data = await api(`/api/robots/${id}/settings`); } catch (e) { if (e.status !== 404) throw e; missing = e.message; }
  settingsView = { id, data, dirty: false };
  robotDetail = null; // the robot panel (map, editors) is gone from the drawer now
  spotEdit = null;
  laneEdit = null;
  openDrawer({ kind: 'settings', id }, `Pengaturan ${r.name}`, '', `
    <div class="drawer-actions settings-back"><button data-settings-back="${id}">← Kembali ke ${esc(r.name)}</button></div>
    ${data ? '<div id="settingsBody"></div>' : `<p class="empty">${esc(missing)}</p>`}`);
  if (data) renderSettingsForm();
}

function settingsStatus(d) {
  const reported = `Robot terakhir melaporkan pengaturannya ${esc(ago(d.reported_at))}.`;
  if (!d.updated_at) return `${reported} Belum pernah diubah.`;
  return `${reported} Versi terbaru: ${esc(fmt(d.updated_at))}. ${d.applied
    ? '<span class="lane-ok">✓ Sudah diterapkan robot.</span>'
    : '<b>Menunggu robot menerapkannya</b> (langsung kalau robot online; kalau tidak, begitu robot tersambung lagi).'}`;
}

function renderSettingsForm() {
  const { KEYS, MIC, GROUPS } = RobotSettings;
  const s = settingsView.data.settings;
  const hint = (d) => (d.hint ? `<small class="muted">${esc(d.hint)}</small>` : '');
  const field = (k, d) => {
    const v = s[k];
    if (d.type === 'bool') return `<label class="check"><input type="checkbox" name="${k}" ${v ? 'checked' : ''}><span>${esc(d.label)}${hint(d)}</span></label>`;
    if (d.type === 'text') return `<label>${esc(d.label)}<textarea name="${k}" rows="${d.rows}" maxlength="${d.max}">${esc(v)}</textarea>${hint(d)}</label>`;
    if (d.type === 'enum') {
      return `<label>${esc(d.label)}<select name="${k}">${Object.entries(d.values).map(([val, txt]) => `<option value="${val}" ${val === v ? 'selected' : ''}>${esc(txt)}</option>`).join('')}
        ${Object.hasOwn(d.values, v) ? '' : `<option value="${esc(v)}" selected>${esc(v)} (tidak dikenal)</option>`}</select>${hint(d)}</label>`;
    }
    return `<label>${esc(d.label)}<input type="number" name="${k}" min="${d.min}" max="${d.max}" step="any" required value="${esc(v)}">
      <small class="muted">${d.min.toLocaleString('id-ID')}–${d.max.toLocaleString('id-ID')}${d.hint ? `. ${esc(d.hint)}` : ''}</small></label>`;
  };
  // both mic profiles side by side, one row per threshold; "batas menunggu ucapan" only matters while talking
  const micTable = () => {
    const profiles = ['mic_idle', 'mic_talk'].filter((k) => s[k]);
    return `<div class="table-scroll"><table class="mic-table"><thead><tr><th scope="col">Ambang</th>${profiles.map((k) => `<th scope="col">${esc(KEYS[k].label)}</th>`).join('')}</tr></thead>
      <tbody>${Object.entries(MIC).map(([mk, md]) => `<tr><th scope="row">${esc(md.label)}<small class="muted">${md.min.toLocaleString('id-ID')}–${md.max.toLocaleString('id-ID')}${md.hint ? `. ${esc(md.hint)}` : ''}</small></th>
        ${profiles.map((k) => (md.talkOnly && k === 'mic_idle') || s[k][mk] === undefined ? '<td class="muted">—</td>'
          : `<td><input type="number" name="${k}.${mk}" min="${md.min}" max="${md.max}" step="any" required value="${esc(s[k][mk])}"
            aria-label="${esc(`${md.label}, ${KEYS[k].label.toLowerCase()}`)}"></td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  };
  const groups = Object.entries(GROUPS).map(([g, title]) => {
    const keys = Object.entries(KEYS).filter(([k, d]) => d.group === g && s[k] !== undefined); // only what the robot reported
    if (!keys.length) return '';
    return `<fieldset class="settings-group"><legend>${esc(title)}</legend>${g === 'mic' ? micTable() : keys.map(([k, d]) => field(k, d)).join('')}</fieldset>`;
  }).join('');
  $('#settingsBody').innerHTML = `<p id="settingsStatus" class="muted settings-status" aria-live="polite">${settingsStatus(settingsView.data)}</p>
    <form id="settingsForm" class="settings-form">${groups}
      <p id="settingsError" class="error" role="alert"></p>
      <div class="drawer-actions"><button class="primary">Simpan pengaturan</button></div>
      <p class="muted">Kunci API, PIN, kamera, dan kanal mikrofon hanya bisa diubah di robot.</p></form>`;
  settingsView.dirty = false;
}

function readSettingsForm(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    const [k, mk] = el.name.split('.');
    const d = RobotSettings.KEYS[k];
    const v = d.type === 'bool' ? el.checked : el.type === 'number' ? (el.value === '' ? NaN : Number(el.value)) : el.value;
    if (mk) (out[k] ??= {})[mk] = v; else out[k] = v;
  }
  return out;
}

$('#drawerBody').addEventListener('input', (e) => { if (settingsView && e.target.closest('#settingsForm')) settingsView.dirty = true; });
$('#drawerBody').addEventListener('submit', async (e) => {
  if (e.target.id !== 'settingsForm') return;
  e.preventDefault();
  const id = settingsView.id;
  const err = $('#settingsError');
  err.textContent = '';
  let settings;
  try { settings = RobotSettings.validate(readSettingsForm(e.target)); } catch (x) { err.textContent = x.message; return; }
  try {
    const data = await api(`/api/robots/${id}/settings`, { method: 'PUT', body: { base_updated_at: settingsView.data.updated_at, settings } });
    if (settingsView?.id !== id) return;
    settingsView.data = data;
    renderSettingsForm();
    $('#settingsStatus').scrollIntoView({ block: 'nearest' });
    toast('Pengaturan disimpan. Robot menerapkannya dalam beberapa detik.');
  } catch (x) {
    if (settingsView?.id !== id) return;
    if (x.status === 409) { // changed on the robot since the form was opened: show its values
      settingsView.data = await api(`/api/robots/${id}/settings`);
      renderSettingsForm();
      toast(x.message);
    } else err.textContent = x.message;
  }
});
$('#drawerBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-robot-settings], [data-settings-back]');
  if (!b) return;
  if (b.dataset.robotSettings) {
    if (laneDirty() && !confirm('Jalur yang sedang digambar belum disimpan. Buang dan buka pengaturan robot?')) return;
    openRobotSettings(Number(b.dataset.robotSettings)).catch(showError);
  }
  else if (!keepSettings()) { settingsView = null; openRobot(Number(b.dataset.settingsBack)).catch(showError); }
});

/** A heartbeat arrived for the robot whose settings are open: refresh the status line; the form too, unless it is being edited. */
async function refreshRobotSettings(robotId) {
  if (settingsView?.id !== robotId || !settingsView.data) return;
  const data = await api(`/api/robots/${robotId}/settings`);
  if (settingsView?.id !== robotId) return;
  const changed = data.updated_at !== settingsView.data.updated_at;
  if (changed && settingsView.dirty) { $('#settingsStatus').innerHTML = settingsStatus(data); return; } // saving then gets 409 and reloads
  settingsView.data = data;
  if (changed) renderSettingsForm(); else $('#settingsStatus').innerHTML = settingsStatus(data);
}

// ---------- robot map (uploaded by the robot app, POST /api/robot/map) ----------

// The scale (meters ↔ pixels) lives in /mapmath.js, shared with the server and matching the robot app.
const calibrated = (map) => map.resolution != null && map.origin != null;
const canEditSpots = (map) => me.role !== 'staff' && calibrated(map);
let spotEdit = null; // the manager's point editor: { robotId, form: null | { i (-1 = new), x, y }, drag: null | { i, x0, y0, moved, p } }
const editingSpots = (r, map) => spotEdit?.robotId === r.id && canEditSpots(map);
const mm = (v) => Math.round(v * 1000) / 1000; // positions from a click are kept to the millimeter

// ---------- 3D view: the floor plan tilted in CSS perspective, walls (dark cells) stacked up, pins standing upright ----------
// Pure CSS 3D, no library. Clicking a pin ticks it in or out of the patrol; editing points or lanes switches back to flat.
const VIEW3D = { rot: -20, tilt: 50, zoom: 1, px: 0, py: 0 };
const WALL_LAYERS = 8;
let view3d = localStorage.getItem('timo-map3d') ? { ...VIEW3D } : null;
let drag3d = null;
let justDragged = false; // the click that ends a drag must not tick a pin
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const view3dStyle = () => `--rot:${view3d.rot}deg;--tilt:${view3d.tilt}deg;--zoom:${view3d.zoom};--px:${view3d.px}px;--py:${view3d.py}px`;
const apply3d = () => { const f = $('#robotMap .map3d'); if (f) f.style.cssText = view3dStyle(); };
function step3d(what, by) {
  if (what === 'reset') Object.assign(view3d, VIEW3D);
  else if (what === 'rot') view3d.rot += by;
  else if (what === 'tilt') view3d.tilt = clamp(view3d.tilt + by, 0, 75);
  else view3d.zoom = clamp(view3d.zoom * by, 0.5, 4);
  apply3d();
}
const wallCache = new Map(); // map image URL → promise of a PNG with only its walls (occupied cells are black, see NavBoard.cellColor)
function wallsOf(src) {
  if (!wallCache.has(src)) wallCache.set(src, (async () => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight });
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height);
    for (let i = 0; i < d.data.length; i += 4) d.data.set(d.data[i] < 70 && d.data[i + 1] < 70 && d.data[i + 2] < 70 ? [58, 70, 92, 255] : [0, 0, 0, 0], i);
    g.putImageData(d, 0, 0);
    return c.toDataURL();
  })());
  return wallCache.get(src);
}
/** Upright pins in the 3D view; for managers each is a toggle button: in the patrol or not. */
const pins3d = (map, manage) => `<div class="pins3d">${map.spots.map((s, i) => {
  const p = MapMath.mapToPixel(map, s.x, s.y);
  if (!MapMath.inside(map, p)) return '';
  const style = `left:${(p.px / map.width * 100).toFixed(3)}%;top:${(p.py / map.height * 100).toFixed(3)}%`;
  const cls = `pin3d${s.patrol ? ' on' : ''}${s.home ? ' home' : ''}`;
  const body = `<span class="pin3d-name">${esc(s.name)}</span><span class="pin3d-head" aria-hidden="true">${s.home ? '★' : i + 1}</span>`;
  const label = `${i + 1}. ${s.name}${s.home ? ' (titik tunggu)' : ''}`;
  return manage
    ? `<button type="button" class="${cls}" style="${style}" data-pin3d="${i}" aria-pressed="${s.patrol}" aria-label="${esc(label)}: ikut patroli"
        title="Klik untuk ${s.patrol ? 'mengeluarkan dari' : 'memasukkan ke'} patroli">${body}</button>`
    : `<span class="${cls}" style="${style}" title="${esc(label)}${s.patrol ? ', ikut patroli' : ''}">${body}</span>`;
}).join('')}</div>`;

/** Ticks spots in or out of the patrol (list checkbox, 3D pin, all/none) and saves, with undo. */
function setPatrol(idx, on, focus) {
  const before = robotDetail.map.spots;
  const list = before.map((s, i) => (idx.includes(i) ? { ...s, patrol: on } : s));
  if (list.every((s, i) => s.patrol === before[i].patrol)) return;
  const done = idx.length === 1 ? `“${before[idx[0]].name}” ${on ? 'ikut' : 'tidak ikut'} patroli.` : on ? 'Semua titik ikut patroli.' : 'Tidak ada titik yang ikut patroli.';
  saveSpots(list, done, { label: 'Urungkan', run: () => saveSpots(before, 'Pilihan patroli dikembalikan.') }, focus);
}

function mapSection(r, map) {
  if (!map) return `<h3>Peta</h3><p class="empty">Robot belum mengirim peta. Peta dikirim aplikasi robot (versi 0.5.0 ke atas) saat tersambung ke robot.</p>
    <div class="map-tools"><button class="small" data-map-load>Muat peta dari robot</button></div>`;
  const src = `/api/robots/${r.id}/map.png?v=${encodeURIComponent(map.at)}`;
  const ed = editingSpots(r, map);
  const f = ed && spotEdit.form;
  // the list order is the patrol route: the robot visits the ticked spots in this order, then starts again
  const n = map.spots.length;
  const np = map.spots.filter((s) => s.patrol).length;
  const manage = canEditSpots(map);
  const patrolBox = (s, i) => (manage
    ? `<label class="patrol-check"><input type="checkbox" data-spot-patrol="${i}" ${s.patrol ? 'checked' : ''}> Patroli</label>`
    : s.patrol ? '<span class="tag">patroli</span>' : '');
  const spots = n ? `<p class="muted route-note">Saat patroli, robot mendatangi titik yang dicentang (${np} dari ${n}) sesuai nomor ini, lalu kembali ke yang pertama.
      Robot memakai pilihan baru mulai titik berikutnya.${np < 2 ? ' <b>Centang minimal 2 titik agar patroli bisa dimulai.</b>' : ''}</p>
    ${manage ? `<div class="map-tools"><button class="small" data-patrol-all="1" ${np === n ? 'disabled' : ''}>Semua ikut patroli</button>
      <button class="small" data-patrol-all="0" ${np === 0 ? 'disabled' : ''}>Kosongkan patroli</button></div>` : ''}
    <ol class="spot-list${ed ? ' editing' : ''}">${map.spots.map((s, i) => `<li data-i="${i}" class="${s.patrol ? '' : 'no-patrol'}">
      ${ed ? '<span class="drag-handle" aria-hidden="true" title="Seret untuk mengubah urutan">⠿</span>' : ''}<span class="spot-no" aria-hidden="true">${i + 1}</span>
      <span class="spot-name">${s.home ? '<span aria-hidden="true">★</span> ' : ''}${esc(s.name)}${s.home ? '<span class="tag">titik tunggu</span>' : ''}
        ${s.note ? `<small class="muted spot-note">${esc(s.note)}</small>` : ''}</span>
      ${patrolBox(s, i)}
      ${ed ? `<span class="spot-actions">
          <button class="small" data-spot-move="${i}" data-by="-1" aria-label="Naikkan ${esc(s.name)} ke urutan ${i}" ${i === 0 ? 'disabled' : ''}>Naik</button>
          <button class="small" data-spot-move="${i}" data-by="1" aria-label="Turunkan ${esc(s.name)} ke urutan ${i + 2}" ${i === n - 1 ? 'disabled' : ''}>Turun</button>
          <button class="small" data-spot-open="${i}" aria-label="Ubah ${esc(s.name)}">Ubah</button>
          <button class="small" data-spot-del="${i}" aria-label="Hapus ${esc(s.name)}">Hapus</button></span>`
        : `<small class="muted">x ${num(s.x)} m, y ${num(s.y)} m</small>`}</li>`).join('')}</ol>`
    : '<p class="empty">Belum ada titik lokasi di peta ini.</p>';
  const big = mapBig();
  const led = editingLanes(r, map);
  const v3 = view3d && !ed && !led && calibrated(map); // editing points or lanes needs the flat map (clicks → meters)
  const tools = `<div class="map-tools"><button class="small" data-map-big aria-label="${big ? 'Kecilkan peta, kembali ke panel robot' : 'Perbesar peta ke layar penuh'}">${big ? 'Kecilkan peta' : 'Perbesar peta'}</button>
    ${ed || led || !calibrated(map) ? '' : `<button class="small" data-map-3d aria-pressed="${!!view3d}">Tampilan 3D</button>`}
    ${ed || led ? '' : '<button class="small" data-map-load title="Robot mengirim peta yang sedang dipakainya sekarang">Muat ulang dari robot</button>'}
    ${!canEditSpots(map) ? '' : ed ?'<button class="small" data-spot-add>Tambah titik</button><button class="small" data-spot-done>Selesai mengubah</button>'
      : led ? laneTools() : '<button class="small" data-spot-edit>Ubah titik lokasi</button><button class="small" data-lane-edit>Ubah jalur</button>'}</div>
    ${v3 ? `<div class="map-tools" role="group" aria-label="Kendali peta 3D">
      <button class="small" data-v3="rot" data-by="-45" aria-label="Putar peta ke kiri">⟲ Putar</button>
      <button class="small" data-v3="rot" data-by="45" aria-label="Putar peta ke kanan">Putar ⟳</button>
      <button class="small" data-v3="tilt" data-by="15">Lebih miring</button>
      <button class="small" data-v3="tilt" data-by="-15">Lebih tegak</button>
      <button class="small" data-v3="zoom" data-by="1.25" aria-label="Perbesar">＋</button>
      <button class="small" data-v3="zoom" data-by="0.8" aria-label="Perkecil">－</button>
      <button class="small" data-v3="reset">Atur ulang</button></div>` : ''}`;
  const img = `<img id="mapImg" src="${src}" width="${map.width}" height="${map.height}" alt="${esc(`Peta ${map.map_name || ''} dari ${r.name}`)}">
    <svg id="mapMarks" ${ed || led ? 'class="editable"' : ''} viewBox="0 0 ${map.width} ${map.height}" preserveAspectRatio="none" aria-hidden="true"></svg>
    ${calibrated(map) ? `<svg class="robot-layer" viewBox="0 0 ${map.width} ${map.height}" preserveAspectRatio="none" aria-hidden="true">${robotMarkerSvg(map)}</svg>` : ''}`;
  const spot = f && (f.i >= 0 ? map.spots[f.i] : { name: '', note: '', home: false });
  const form = !f ? '' : `<form id="spotForm" class="spot-form" aria-labelledby="spotFormTitle">
      <h4 id="spotFormTitle">${f.i < 0 ? 'Titik baru' : `Ubah “${esc(spot.name)}”`}</h4>
      <p class="muted">Klik atau ketuk peta untuk memindahkan titik ini.</p>
      <label>Nama tempat <input name="name" required maxlength="60" autocomplete="off" value="${esc(spot.name)}"></label>
      <label>Keterangan untuk AI (boleh kosong)
        <textarea name="note" rows="2" maxlength="500" placeholder="Misalnya: di samping eskalator timur, lantai dasar">${esc(spot.note || '')}</textarea></label>
      <div class="spot-xy"><label>x (meter) <input name="x" type="number" step="any" required value="${f.x}"></label>
        <label>y (meter) <input name="y" type="number" step="any" required value="${f.y}"></label></div>
      <label class="check"><input type="checkbox" name="home" ${spot.home ? 'checked' : ''}> Jadikan titik tunggu (★): tempat robot menunggu pengunjung</label>
      <p id="spotError" class="error" role="alert"></p>
      <div class="drawer-actions"><button type="submit">Simpan titik</button><button type="button" data-spot-cancel>Batal</button></div>
    </form>`;
  // the two .map-side wrappers only matter in the big map (they become the right-hand column); elsewhere they are display: contents
  return `<div class="map-side map-head"><h3>Peta${map.map_name ? ` “${esc(map.map_name)}”` : ''}</h3>
    <p class="muted map-meta">Dikirim robot ${esc(ago(map.at))}. Gambar ${num(map.width)} × ${num(map.height)} piksel.</p>${tools}</div>
    <figure class="map-view" style="--ar: ${map.width / map.height}">
      <div class="map-stage${v3 ? ' stage3d' : ''}">${v3 ? `<div class="map-frame map3d" style="${view3dStyle()}">${img}
          <div class="walls" aria-hidden="true">${Array.from({ length: WALL_LAYERS }, (_, k) => `<img alt="" style="transform: translateZ(${(k + 1) * 1.5}px)">`).join('')}</div>${pins3d(map, manage)}</div>`
        : ed || led ? `<div class="map-frame">${img}</div>` : `<a class="map-frame" href="${src}" target="_blank" rel="noopener" title="Buka peta ukuran penuh">${img}</a>`}</div>
      <figcaption>${calibrated(map) ? '<span id="robotWhere" class="robot-where"></span>' : ''}<span id="mapNote" class="muted"></span></figcaption>
    </figure>
    <div class="map-side map-rest">${form}${calibrated(map) ? lanePanel(map, led) : ''}<h4 class="spot-head">Titik lokasi dan urutan patroli (${n})</h4>${spots}</div>`;
}

/** Asks the robot, over its live socket, to send its current map now; the 'map' broadcast then redraws this panel. */
async function loadMapFromRobot(b) {
  b.disabled = true;
  try {
    await api(`/api/robots/${robotDetail.id}/map/refresh`, { method: 'POST' });
    toast('Peta diminta dari robot. Biasanya tampil dalam 5–30 detik (aplikasi robot 0.23.0 ke atas).');
  } catch (e) {
    toast(e.message);
  } finally {
    b.disabled = false;
  }
}

/** Lanes from an older map: save an empty, switched-off network, which also ties the lanes to the current map. */
async function clearOldLanes(b) {
  if (!confirm(`Hapus jalur yang digambar di peta “${robotDetail.map.lanes.map_name}”? Robot berjalan bebas sampai jalur baru digambar.`)) return;
  const id = robotDetail.id;
  b.disabled = true;
  try {
    await api(`/api/robots/${id}/lanes`, { method: 'PUT', body: { base_updated_at: robotDetail.map.lanes.updated_at, enabled: false, nodes: [], edges: [], routes: robotDetail.map.lanes.routes } });
    if (robotDetail?.id !== id) return;
    robotDetail.map = await api(`/api/robots/${id}/map`);
    renderMap();
    toast('Jalur lama dihapus. Klik “Ubah jalur” untuk menggambar di peta ini.');
  } catch (e) {
    toast(e.message);
    b.disabled = false;
  }
}

function renderMap() {
  const r = robots.find((x) => x.id === robotDetail?.id);
  if (!r || !$('#robotMap')) return;
  storePose(r.id, robotDetail.map?.pose);
  $('#robotMap').innerHTML = mapSection(r, robotDetail.map);
  if (robotDetail.map) updateMapMarks(r, robotDetail.map);
  const walls = document.querySelectorAll('#robotMap .walls img');
  if (walls.length) wallsOf($('#mapImg').src).then((url) => walls.forEach((w) => { w.src = url; }), () => {}); // flat floor if it fails
}

function openSpotForm(i, at) {
  const s = robotDetail.map.spots[i];
  spotEdit.form = { i, x: s ? s.x : at.x, y: s ? s.y : at.y };
  renderMap();
  $('#spotForm').scrollIntoView({ block: 'nearest' });
  $('#spotForm [name=name]').focus();
}
function closeSpotForm() {
  spotEdit.form = null;
  renderMap();
  $('[data-spot-add]')?.focus();
}

/** Saves the whole list; the robot takes it within a minute (it polls GET /api/robot/spots). */
async function saveSpots(spots, done, undo, focus = '[data-spot-add]') {
  const id = robotDetail.id;
  try {
    const res = await api(`/api/robots/${id}/spots`, { method: 'PUT', body: { base_updated_at: robotDetail.map.spots_updated_at, spots } });
    if (robotDetail?.id !== id) return;
    Object.assign(robotDetail.map, { spots: res.spots, spots_updated_at: res.updated_at });
    if (spotEdit) Object.assign(spotEdit, { form: null, drag: null }); // null: a patrol tick, outside the point editor
    renderMap();
    ($(focus) && !$(focus).disabled ? $(focus) : $('[data-spot-add]'))?.focus();
    toast(`${done} Robot memperbaruinya dalam beberapa detik.`, undo);
  } catch (e) {
    if (robotDetail?.id !== id) return;
    if (spotEdit) spotEdit.drag = null;
    if (e.status === 409) { // someone else (or the robot) changed the spots first: show theirs
      robotDetail.map = await api(`/api/robots/${id}/map`);
      if (spotEdit) spotEdit.form = null;
      renderMap();
      toast(e.message);
    } else if ($('#spotError')) $('#spotError').textContent = e.message;
    else { renderMap(); toast(e.message); }
  }
}

const imagePoint = (e) => MapMath.clientToImage(robotDetail.map, $('#mapImg').getBoundingClientRect(), e.clientX, e.clientY);
const worldAt = (p) => { const w = MapMath.pixelToMap(robotDetail.map, p.px, p.py); return { x: mm(w.x), y: mm(w.y) }; };
const redrawMarks = () => updateMapMarks(robots.find((x) => x.id === robotDetail.id), robotDetail.map);

$('#drawerBody').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !robotDetail) return;
  const map = robotDetail.map;
  if (b.matches('[data-map-big]')) setMapBig(!mapBig());
  else if (b.matches('[data-map-3d]')) {
    view3d = view3d ? null : { ...VIEW3D };
    if (view3d) localStorage.setItem('timo-map3d', '1'); else localStorage.removeItem('timo-map3d');
    renderMap();
    $('[data-map-3d]')?.focus();
  }
  else if (b.matches('[data-v3]')) step3d(b.dataset.v3, Number(b.dataset.by));
  else if (b.matches('[data-pin3d]')) { if (!justDragged) setPatrol([Number(b.dataset.pin3d)], b.getAttribute('aria-pressed') !== 'true', `[data-pin3d="${b.dataset.pin3d}"]`); }
  else if (b.matches('[data-patrol-all]')) setPatrol(map.spots.map((_, i) => i), b.dataset.patrolAll === '1', '[data-spot-patrol="0"]');
  else if (b.matches('[data-map-load]')) loadMapFromRobot(b);
  else if (b.matches('[data-lane-clear-old]')) clearOldLanes(b);
  else if (b.matches('[data-spot-edit]')) { spotEdit = { robotId: robotDetail.id, form: null, drag: null }; renderMap(); $('[data-spot-add]').focus(); }
  else if (b.matches('[data-lane-edit]')) startLaneEdit();
  else if (b.matches('[data-lane-undo]')) laneUndo();
  else if (b.matches('[data-lane-del]')) laneDeleteSelected();
  else if (b.matches('[data-lane-save]')) saveLanes();
  else if (b.matches('[data-route-add]')) {
    laneChange(() => laneEdit.routes.push(newRoute()));
    $(`[data-route-from="${laneEdit.routes.length - 1}"]`)?.focus();
  } else if (b.matches('[data-route-del]')) {
    laneChange(() => laneEdit.routes.splice(Number(b.dataset.routeDel), 1));
    $('[data-route-add]')?.focus();
  }
  else if (b.matches('[data-lane-restore]')) { // the undo: switch off and save; the lanes stay stored for next time
    if (!confirm('Kembalikan jalur asli AlphaMap di robot? Sakelar "Robot wajib lewat jalur" dimatikan dan disimpan, lalu robot berjalan bebas lagi dalam beberapa detik. Lorong yang digambar tetap tersimpan.'
      + (laneDirty() ? ' Perubahan lain yang belum disimpan ikut tersimpan.' : ''))) return;
    laneChange(() => { laneEdit.enabled = false; });
    saveLanes();
  }
  else if (b.matches('[data-lane-done]')) {
    if (laneDirty() && !confirm('Perubahan jalur belum disimpan. Buang perubahan itu?')) return;
    laneEdit = null; renderMap(); $('[data-lane-edit]')?.focus();
  }
  else if (b.matches('[data-spot-done]')) { spotEdit = null; renderMap(); $('[data-spot-edit]').focus(); }
  else if (b.matches('[data-spot-add]')) openSpotForm(-1, worldAt({ px: map.width / 2, py: map.height / 2 }));
  else if (b.matches('[data-spot-open]')) openSpotForm(Number(b.dataset.spotOpen));
  else if (b.matches('[data-spot-cancel]')) closeSpotForm();
  else if (b.matches('[data-spot-move]')) {
    const from = Number(b.dataset.spotMove);
    const to = from + Number(b.dataset.by);
    // keep focus on the same button of the moved spot, so pressing it again keeps moving it
    reorderSpots(from, to, `[data-spot-move="${to}"][data-by="${b.dataset.by}"]`);
  }
  else if (b.matches('[data-spot-del]')) {
    const before = map.spots;
    const gone = before[Number(b.dataset.spotDel)];
    saveSpots(before.filter((s) => s !== gone), `Titik “${gone.name}” dihapus.`, { label: 'Urungkan', run: () => saveSpots(before, `Titik “${gone.name}” dikembalikan.`) });
  }
});

$('#drawerBody').addEventListener('submit', (e) => {
  if (e.target.id !== 'spotForm') return;
  e.preventDefault();
  const fd = new FormData(e.target);
  const { i } = spotEdit.form;
  const home = fd.has('home');
  const spot = { ...(i >= 0 ? robotDetail.map.spots[i] : { rotation: 0 }), name: fd.get('name').trim(), note: fd.get('note').trim(),
    x: Number(fd.get('x')), y: Number(fd.get('y')), home };
  const list = robotDetail.map.spots.map((s) => (home ? { ...s, home: false } : s)); // only one titik tunggu
  if (i >= 0) list[i] = spot; else list.push(spot);
  saveSpots(list, i < 0 ? `Titik “${spot.name}” ditambahkan.` : `Titik “${spot.name}” disimpan.`);
});

$('#drawerBody').addEventListener('input', (e) => { // typing x/y moves the draft pin
  if (!spotEdit?.form || !e.target.matches('#spotForm [name=x], #spotForm [name=y]')) return;
  spotEdit.form[e.target.name] = Number(e.target.value);
  redrawMarks();
});

// on the map: click/tap = new point there (or move the open form's point), drag a pin = move it, click a pin = edit it
$('#drawerBody').addEventListener('pointerdown', (e) => {
  const svg = e.target.closest?.('#mapMarks.editable');
  if (!svg || e.button > 0 || !spotEdit) return; // the lane editor has its own handlers
  const pin = !spotEdit.form && e.target.closest('[data-i]');
  spotEdit.drag = { i: pin ? Number(pin.dataset.i) : null, x0: e.clientX, y0: e.clientY, moved: false, p: null };
  svg.setPointerCapture(e.pointerId);
  e.preventDefault();
});
$('#drawerBody').addEventListener('pointermove', (e) => {
  const d = spotEdit?.drag;
  if (!d || (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 5)) return;
  d.moved = true;
  if (d.i == null) return;
  d.p = imagePoint(e);
  redrawMarks();
});
$('#drawerBody').addEventListener('pointerup', (e) => {
  const d = spotEdit?.drag;
  if (!d) return;
  const map = robotDetail.map;
  const p = imagePoint(e);
  spotEdit.drag = null;
  if (d.i != null && !d.moved) return openSpotForm(d.i);
  if (!MapMath.inside(map, p)) { redrawMarks(); return toast('Titik harus berada di dalam peta.'); }
  if (d.i != null) {
    const before = map.spots;
    const moved = before[d.i];
    spotEdit.drag = { ...d, p }; // keep the pin where it was dropped while saving
    return saveSpots(before.map((s) => (s === moved ? { ...s, ...worldAt(p) } : s)), `Titik “${moved.name}” dipindahkan.`,
      { label: 'Urungkan', run: () => saveSpots(before, `Titik “${moved.name}” dikembalikan.`) });
  }
  if (d.moved) return;
  const w = worldAt(p);
  if (!spotEdit.form) return openSpotForm(-1, w);
  Object.assign(spotEdit.form, w);
  $('#spotForm [name=x]').value = w.x;
  $('#spotForm [name=y]').value = w.y;
  redrawMarks();
});
$('#drawerBody').addEventListener('pointercancel', () => { if (spotEdit?.drag) { spotEdit.drag = null; redrawMarks(); } });

$('#drawerBody').addEventListener('change', (e) => {
  const c = e.target.closest?.('[data-spot-patrol]');
  if (c && robotDetail?.map) setPatrol([Number(c.dataset.spotPatrol)], c.checked, `[data-spot-patrol="${c.dataset.spotPatrol}"]`);
});

// 3D view: drag = turn and tilt, Shift + drag or right-drag = move, wheel = zoom
$('#drawerBody').addEventListener('pointerdown', (e) => {
  if (!view3d || !e.target.closest?.('.stage3d')) return;
  drag3d = { x: e.clientX, y: e.clientY, moved: false, pan: e.shiftKey || e.button === 2 };
});
document.addEventListener('pointermove', (e) => {
  const d = drag3d;
  if (!d) return;
  const dx = e.clientX - d.x;
  const dy = e.clientY - d.y;
  if (!d.moved && Math.hypot(dx, dy) < 5) return;
  Object.assign(d, { moved: true, x: e.clientX, y: e.clientY });
  if (d.pan) { view3d.px += dx; view3d.py += dy; }
  else { view3d.rot += dx * 0.4; view3d.tilt = clamp(view3d.tilt - dy * 0.3, 0, 75); }
  apply3d();
});
const endDrag3d = () => {
  if (drag3d?.moved) { justDragged = true; setTimeout(() => { justDragged = false; }); } // cleared after the click that follows
  drag3d = null;
};
document.addEventListener('pointerup', endDrag3d);
document.addEventListener('pointercancel', endDrag3d);
$('#drawerBody').addEventListener('contextmenu', (e) => { if (view3d && e.target.closest?.('.stage3d')) e.preventDefault(); });
$('#drawerBody').addEventListener('wheel', (e) => {
  if (!view3d || !e.target.closest?.('.stage3d')) return;
  e.preventDefault();
  view3d.zoom = clamp(view3d.zoom * Math.exp(-e.deltaY * 0.0015), 0.5, 4);
  apply3d();
}, { passive: false });

/** Moves one spot in the patrol order and saves (with undo). */
function reorderSpots(from, to, focus) {
  const before = robotDetail.map.spots;
  if (from === to || to < 0 || to >= before.length) return;
  const list = [...before];
  const [s] = list.splice(from, 1);
  list.splice(to, 0, s);
  saveSpots(list, `“${s.name}” sekarang urutan ${to + 1}.`, { label: 'Urungkan', run: () => saveSpots(before, 'Urutan patroli dikembalikan.') }, focus);
}

// dragging a list row by its handle: the row moves in the list while dragging, the order is saved on release
$('#drawerBody').addEventListener('pointerdown', (e) => {
  const handle = e.target.closest?.('.spot-list.editing .drag-handle');
  if (!handle || e.button > 0) return;
  const li = handle.closest('li');
  spotEdit.listDrag = { li, from: Number(li.dataset.i) };
  li.classList.add('dragging');
  handle.setPointerCapture(e.pointerId);
  e.preventDefault();
});
document.addEventListener('pointermove', (e) => {
  const d = spotEdit?.listDrag;
  if (!d) return;
  const list = d.li.parentElement;
  const over = [...list.children].find((li) => li !== d.li && e.clientY < li.getBoundingClientRect().top + li.offsetHeight / 2);
  if (over !== d.li.nextElementSibling) list.insertBefore(d.li, over ?? null);
});
const endListDrag = (save) => {
  const d = spotEdit?.listDrag;
  if (!d) return;
  spotEdit.listDrag = null;
  d.li.classList.remove('dragging');
  const to = [...d.li.parentElement.children].indexOf(d.li);
  if (save && to !== d.from) reorderSpots(d.from, to);
  else renderMap();
};
// on the document: moving the row in the DOM drops the handle's pointer capture, so the release can land anywhere
document.addEventListener('pointerup', () => endListDrag(true));
document.addEventListener('pointercancel', () => endListDrag(false));

/** Draws spot pins and the robot (from the latest heartbeat) over the map; only possible once the robot reports resolution and origin. */
function updateMapMarks(r, map) {
  const note = $('#mapNote');
  if (!calibrated(map)) {
    $('#mapMarks').innerHTML = '';
    note.textContent = 'Posisi lokasi dan robot belum bisa digambar di peta, karena robot belum mengirim data kalibrasi peta (skala dan titik asal). Daftar lokasinya ada di bawah.'
      + (me.role === 'staff' ? '' : ' Titik juga baru bisa ditambah dan diubah di sini setelah data itu ada (aplikasi robot 0.5.1 ke atas).');
    return;
  }
  const ed = editingSpots(r, map);
  const u = Math.max(map.width, map.height) / 70; // marks keep the same size relative to the image
  const inside = (p) => MapMath.inside(map, p);
  const { mapToPixel } = MapMath;
  const star = (cx, cy, s) => Array.from({ length: 10 }, (_, i) => {
    const a = (Math.PI / 5) * i - Math.PI / 2;
    const rr = i % 2 ? s * 0.45 : s;
    return `${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`;
  }).join(' ');
  const at = map.spots.map((s, i) => (ed && spotEdit.drag?.i === i && spotEdit.drag.p) || mapToPixel(map, s.x, s.y));
  const v3 = !!$('#robotMap .map3d'); // pins stand up as HTML there (pins3d), the floor keeps route, lanes and dock
  // the patrol route: through the ticked spots in list order, back to the first
  const route = at.filter((p, i) => map.spots[i].patrol && inside(p));
  const lanes = laneMarks(r, map, u); // under the pins; while drawing lanes, their nodes go on top so they can be grabbed
  let marks = lanes.under + (route.length > 1
    ? `<polygon class="route" points="${route.map((p) => `${p.px.toFixed(1)},${p.py.toFixed(1)}`).join(' ')}" stroke-width="${u / 5}" stroke-dasharray="${u / 1.2} ${u / 2}"/>` : '');
  marks += map.spots.map((s, i) => {
    if (v3 || (ed && spotEdit.form?.i === i)) return ''; // drawn as the draft below
    const p = at[i];
    if (!inside(p)) return '';
    const off = s.patrol ? '' : ' off';
    const pin = s.home
      ? `<polygon class="pin home${off}" points="${star(p.px, p.py, u * 1.3)}" stroke-width="${u / 4}"><title>${i + 1}. ${esc(s.name)} (titik tunggu)</title></polygon>`
      : `<circle class="pin${off}" cx="${p.px}" cy="${p.py}" r="${u * 0.75}" stroke-width="${u / 4}"><title>${i + 1}. ${esc(s.name)}</title></circle>`;
    const label = `<text class="pin-no" x="${p.px + u * 1.1}" y="${p.py - u * 0.6}" font-size="${u * 1.5}" stroke-width="${u / 3}">${i + 1}</text>`;
    // while editing, a bigger invisible circle makes the pin easy to grab with a finger
    return ed ? `<g class="spot${spotEdit.drag?.i === i ? ' dragging' : ''}" data-i="${i}"><circle class="hit" cx="${p.px}" cy="${p.py}" r="${u * 2.2}"/>${pin}${label}</g>` : pin + label;
  }).join('');
  if (ed && spotEdit.form) {
    const p = mapToPixel(map, spotEdit.form.x, spotEdit.form.y);
    if (Number.isFinite(p.px) && Number.isFinite(p.py) && inside(p)) {
      marks += `<circle class="draft" cx="${p.px}" cy="${p.py}" r="${u * 1.2}" stroke-width="${u / 3}" stroke-dasharray="${u / 1.5} ${u / 2.5}"/>`;
    }
  }
  // the dock: where the robot stands while charging (robot app 0.25.4+); the tick points the way the robot faces there
  const dp = map.dock && mapToPixel(map, map.dock.x, map.dock.y);
  if (dp && inside(dp)) {
    const s = u * 1.1;
    marks += `<g class="dock"><rect x="${dp.px - s}" y="${dp.py - s}" width="${s * 2}" height="${s * 2}" rx="${u / 3}" stroke-width="${u / 4}"/>`
      + `<line x1="${dp.px}" y1="${dp.py}" x2="${(dp.px + Math.cos(map.dock.yaw) * s * 2).toFixed(1)}" y2="${(dp.py - Math.sin(map.dock.yaw) * s * 2).toFixed(1)}" stroke-width="${u / 3}"/>`
      + `<title>Dock: posisi robot saat mengisi daya</title></g>`;
  }
  $('#mapMarks').innerHTML = marks + lanes.over;
  const tracksNote = map.board_tracks?.length ? ' Abu-abu putus-putus: jalur bawaan papan navigasi (hanya dilihat).' : '';
  note.textContent = (ed
    ? (spotEdit.form ? 'Lingkaran putus-putus: posisi titik yang sedang diisi. Klik atau ketuk peta untuk memindahkannya.'
      : 'Klik atau ketuk peta untuk menambah titik di sana. Seret pin untuk memindahkannya, klik pin untuk mengubah nama atau keterangannya.')
    : editingLanes(r, map) ? 'Klik tempat kosong untuk menambah simpang; kalau ada simpang terpilih, lorong langsung tersambung ke sana. Klik simpang lalu simpang lain untuk menyambungnya. Seret simpang untuk memindahkannya. Esc melepas pilihan.'
      : v3 ? `Seret untuk memutar dan memiringkan peta, roda mouse untuk zoom, Shift + seret untuk menggeser. Pin biru ikut patroli, pin putih tidak${canEditSpots(map) ? ': klik pin untuk mengubahnya' : ''}.${dp && inside(dp) ? ' Kotak hijau: dock.' : ''}${route.length > 1 ? ' Garis putus-putus biru: rute patroli.' : ''}`
      : `Pin biru: lokasi tersimpan, bintang: titik tunggu.${map.spots.some((s) => !s.patrol) ? ' Pin putih: tidak ikut patroli.' : ''}${dp && inside(dp) ? ' Kotak hijau: dock (posisi robot saat mengisi).' : ''} ${route.length > 1 ? 'Nomor dan garis putus-putus biru: urutan patroli.' : ''}${laneView(map).edges.length ? ' Garis hijau: jalur perjalanan.' : ''}`) + tracksNote;
  placeRobot(r, map);
}

// ---------- lane network ("Jalur perjalanan"; the robot polls GET /api/robot/lanes and drives along them) ----------
// Edits stay a local draft until "Simpan jalur", so a half-drawn network never reaches the robot.

let laneEdit = null; // { robotId, enabled, nodes, edges, base (updated_at it started from), sel: null | {node} | {edge}, drag, past: [] }
const editingLanes = (r, map) => laneEdit?.robotId === r.id && canEditSpots(map) && !spotEdit;
const laneView = (map) => (laneEdit?.robotId === robotDetail?.id ? laneEdit : map.lanes ?? { nodes: [], edges: [], enabled: false, routes: null });
const laneDirty = () => {
  const l = laneEdit && robotDetail?.map?.lanes;
  return !!l && JSON.stringify([laneEdit.enabled, laneEdit.nodes, laneEdit.edges, laneEdit.routes]) !== JSON.stringify([l.enabled, l.nodes, l.edges, l.routes ?? null]);
};
const nextId = (prefix, list) => `${prefix}${Math.max(0, ...list.map((x) => Number(x.id.slice(prefix.length)) || 0)) + 1}`;
const laneLength = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const meters = (v) => `${v.toLocaleString('id-ID', { maximumFractionDigits: 1 })} m`;
/** Where along a lane (0–1) the robot puts its waypoints: every `spacing` m (robot default 1 m), always ending on the far node. */
const lanePointsOn = (len, spacing = 1) => {
  const n = Math.max(1, Math.ceil(len / spacing - 1e-9));
  return Array.from({ length: n }, (_, i) => Math.min(1, ((i + 1) * spacing) / (len || 1)));
};

function startLaneEdit() {
  const l = robotDetail.map.lanes;
  laneEdit = { robotId: robotDetail.id, enabled: l.enabled, nodes: structuredClone(l.nodes), edges: structuredClone(l.edges), routes: structuredClone(l.routes ?? null), base: l.updated_at, sel: null, drag: null, past: [] };
  renderMap();
  $('[data-lane-done]')?.focus();
}

/** Remembers the network before a change, for Batalkan. */
function laneChange(fn) {
  laneEdit.past.push(structuredClone({ enabled: laneEdit.enabled, nodes: laneEdit.nodes, edges: laneEdit.edges, routes: laneEdit.routes }));
  fn();
  renderMap();
}
function laneUndo() {
  const prev = laneEdit.past.pop();
  if (!prev) return;
  Object.assign(laneEdit, prev, { sel: null });
  renderMap();
  $('[data-lane-undo]:not(:disabled)')?.focus();
}
function laneDeleteSelected() {
  const s = laneEdit.sel;
  if (!s) return;
  laneChange(() => {
    if (s.node) {
      laneEdit.nodes = laneEdit.nodes.filter((n) => n.id !== s.node);
      laneEdit.edges = laneEdit.edges.filter((e) => e.from !== s.node && e.to !== s.node); // its lanes go with it
    } else laneEdit.edges = laneEdit.edges.filter((e) => e.id !== s.edge);
    laneEdit.sel = null;
  });
}
function laneConnect(a, b) {
  if (a === b || laneEdit.edges.some((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a))) return false;
  laneEdit.edges.push({ id: nextId('e', laneEdit.edges), from: a, to: b });
  return true;
}

async function saveLanes() {
  const id = robotDetail.id;
  const { enabled, nodes, edges, routes, base } = laneEdit;
  try {
    const lanes = await api(`/api/robots/${id}/lanes`, { method: 'PUT', body: { base_updated_at: base, enabled, nodes, edges, routes } });
    if (robotDetail?.id !== id || !laneEdit) return;
    robotDetail.map.lanes = lanes;
    Object.assign(laneEdit, { base: lanes.updated_at, past: [] });
    renderMap();
    $('[data-lane-done]')?.focus();
    toast(enabled && edges.length ? `Jalur disimpan (${edges.length} ruas). Robot menerapkannya dalam beberapa detik.`
      : 'Jalur disimpan tanpa kewajiban. Robot berjalan bebas lagi dan mengembalikan jalur asli AlphaMap dalam beberapa detik.');
  } catch (e) {
    if (robotDetail?.id !== id) return;
    if (e.status === 409) { // changed elsewhere (another manager): show theirs, the draft is dropped
      robotDetail.map = await api(`/api/robots/${id}/map`);
      startLaneEdit();
    }
    toast(e.message);
  }
}

function laneTools() {
  const sel = laneEdit.sel;
  return `<button class="small" data-lane-undo ${laneEdit.past.length ? '' : 'disabled'}>Batalkan</button>
    <button class="small" data-lane-del ${sel ? '' : 'disabled'}>${sel?.edge ? 'Hapus ruas' : 'Hapus simpang'}</button>
    <button class="small primary" data-lane-save ${laneDirty() ? '' : 'disabled'}>Simpan jalur</button>
    <button class="small" data-lane-done>Selesai</button>`;
}

/** Spots further than 1.5 m from every lane may be out of reach when the robot must keep to the lanes. */
function farSpots(map, l) {
  const byId = new Map(l.nodes.map((n) => [n.id, n]));
  const segs = l.edges.map((e) => [byId.get(e.from), byId.get(e.to)]).filter(([a, b]) => a && b);
  if (!segs.length) return [];
  const dist = (p, a, b) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  };
  return map.spots.map((s) => ({ s, d: Math.min(...segs.map(([a, b]) => dist(s, a, b))) })).filter((x) => x.d > 1.5);
}

function laneApplied(map) {
  const a = map.lanes_applied;
  if (!map.lanes?.updated_at && !a) return '';
  if (!a) return 'Belum pernah diterapkan ke robot. Robot mengambil jalur baru begitu disimpan (kalau offline: saat tersambung lagi).';
  const ok = a.data?.ok === true;
  // an undo carries no lanes version, so it never marks the latest lanes as applied
  if (a.data?.restored === true) {
    return `Jalur asli AlphaMap dikembalikan: ${esc(fmt(a.at))} <span class="${ok ? 'lane-ok' : 'lane-fail'}">${ok ? '✓ berhasil' : '✗ gagal'}</span>`
      + `${!ok && a.message ? ` (${esc(a.message)})` : ''}${map.lanes?.enabled && map.lanes.edges.length ? '. Jalur yang tersimpan sekarang belum diterapkan.' : ''}`;
  }
  const old = map.lanes?.updated_at && a.data?.updated_at && a.data.updated_at !== map.lanes.updated_at;
  return `Terakhir diterapkan ke robot: ${esc(fmt(a.at))} <span class="${ok ? 'lane-ok' : 'lane-fail'}">${ok ? '✓ berhasil' : '✗ gagal'}</span>`
    + `${a.message && (!ok || a.data?.mode === 'points') ? ` (${esc(a.message)})` : ''}${old ? '. Itu versi sebelumnya; versi terbaru belum diterapkan.' : ''}`;
}

// routes: which trips use the lanes. null = every trip; [] = none; {from, to} works both ways, "*" = anywhere
const routeName = (v) => (v === '*' ? 'Mana saja' : v);
const laneRoutesText = (routes) => (!routes ? 'Dipakai untuk semua perjalanan.'
  : routes.length ? `Dipakai hanya untuk: ${routes.map((r) => `${esc(routeName(r.from))} ↔ ${esc(routeName(r.to))}`).join(', ')}.`
    : 'Tidak dipakai untuk perjalanan apa pun (belum ada rute).');

function laneRoutesForm(map, routes) {
  const opts = (v) => {
    const names = map.spots.map((s) => s.name);
    const known = v === '*' || names.some((n) => n.toLowerCase() === v.toLowerCase()); // the robot ignores case too
    return `<option value="*" ${v === '*' ? 'selected' : ''}>Mana saja</option>${names.map((n) => `<option ${n.toLowerCase() === v.toLowerCase() ? 'selected' : ''}>${esc(n)}</option>`).join('')}
      ${known ? '' : `<option value="${esc(v)}" selected>${esc(v)} (tidak ada di peta)</option>`}`;
  };
  return `<fieldset class="lane-routes"><legend>Jalur dipakai untuk</legend>
    <label class="check"><input type="radio" name="laneRoutes" value="all" data-lane-routes ${routes ? '' : 'checked'}> Semua perjalanan</label>
    <label class="check"><input type="radio" name="laneRoutes" value="some" data-lane-routes ${routes ? 'checked' : ''}> Hanya antara lokasi tertentu</label>
    ${routes ? `<p class="muted">Patroli, mengantar, dan kembali ke titik tunggu memakai jalur hanya pada rute ini, dua arah. Perjalanan lain berjalan bebas.</p>
      ${routes.length ? `<ul class="route-rows">${routes.map((r, i) => `<li>
        <select data-route-from="${i}" aria-label="Dari, rute ${i + 1}">${opts(r.from)}</select><span aria-hidden="true">↔</span>
        <select data-route-to="${i}" aria-label="Ke, rute ${i + 1}">${opts(r.to)}</select>
        <button type="button" class="small" data-route-del="${i}" aria-label="Hapus rute ${i + 1}">Hapus</button></li>`).join('')}</ul>`
        : '<p class="lane-warn" role="note">Belum ada rute: jalur tidak dipakai untuk perjalanan apa pun.</p>'}
      <button type="button" class="small" data-route-add ${routes.length >= 50 ? 'disabled' : ''}>Tambah rute</button>` : ''}
  </fieldset>`;
}
const newRoute = () => { const s = robotDetail.map.spots; return { from: s[0]?.name ?? '*', to: s[1]?.name ?? '*' }; };

function lanePanel(map, led) {
  const l = laneView(map);
  if (!led && !l.edges.length && !map.lanes_applied) return ''; // nothing drawn yet: only the "Ubah jalur" button
  const byId = new Map(l.nodes.map((n) => [n.id, n]));
  const total = l.edges.reduce((sum, e) => sum + laneLength(byId.get(e.from), byId.get(e.to)), 0);
  // lanes are stored with the map they were drawn on; after a re-scan in AlphaMap they lie on nothing
  const oldMap = map.lanes?.map_name && map.map_name && map.lanes.map_name !== map.map_name && l.edges.length ? map.lanes.map_name : null;
  const far = oldMap ? [] : farSpots(map, l);
  const sel = led && laneEdit.sel;
  const selEdge = sel?.edge && l.edges.find((e) => e.id === sel.edge);
  return `<section class="lane-panel" aria-labelledby="laneTitle"><h4 id="laneTitle">Jalur perjalanan</h4>
    ${oldMap ? `<div class="lane-warn" role="alert"><b>Jalur ini digambar di peta lain (“${esc(oldMap)}”).</b>
      Robot sekarang memakai peta “${esc(map.map_name)}”, jadi jalurnya tidak tergambar di sini dan tidak dipakai robot.
      Hapus jalur lama, lalu gambar ulang di peta ini.
      <p><button type="button" class="small" data-lane-clear-old>Hapus jalur lama</button></p></div>` : ''}
    ${led ?`<label class="check"><input type="checkbox" data-lane-enabled ${l.enabled ? 'checked' : ''}> Robot wajib lewat jalur</label>
      ${l.enabled ? '' : '<p class="muted">Belum dicentang: robot tetap berjalan bebas, jalurnya hanya disimpan. Centang lalu simpan kalau jalurnya sudah siap.</p>'}
      <p class="muted">Mematikan sakelar atau menghapus semua lorong, lalu menyimpan, membuat robot mengembalikan jalur asli AlphaMap (undo) dalam beberapa detik.</p>
      ${map.lanes?.enabled && map.lanes.edges.length ? '<p><button type="button" class="small" data-lane-restore>Kembalikan jalur asli robot</button></p>' : ''}`
      : `<p>${l.enabled ? 'Robot wajib lewat jalur ini saat mengantar, berpatroli, dan kembali ke titik tunggu.' : 'Tersimpan, tapi tidak wajib: robot berjalan bebas.'}</p>`}
    <p class="muted">${num(l.nodes.length)} simpang, ${num(l.edges.length)} ruas, total ${meters(total)}.${led ? (laneDirty() ? ' <b>Belum disimpan.</b>' : ' Tersimpan.') : ''}</p>
    ${led ? laneRoutesForm(map, l.routes) : `<p>${laneRoutesText(l.routes)}</p>`}
    ${sel ? `<p class="lane-sel" role="status">${sel.node ? `Simpang ${esc(sel.node)} dipilih. Klik tempat kosong untuk menarik lorong dari sini, atau klik simpang lain untuk menyambungnya.`
      : selEdge ? `Ruas ${esc(selEdge.from)}–${esc(selEdge.to)} dipilih (${meters(laneLength(byId.get(selEdge.from), byId.get(selEdge.to)))}).` : ''}</p>` : ''}
    ${selEdge ? `<label class="lane-spacing">Jarak antar titik di ruas ini (m)
      <input type="number" data-lane-spacing min="0.3" max="5" step="0.1" value="${selEdge.spacing ?? 1}">
      <small class="muted">0,3–5 m, bawaan 1 m. Robot melewati ruas ini sebagai ${num(lanePointsOn(laneLength(byId.get(selEdge.from), byId.get(selEdge.to)), selEdge.spacing).length)} titik (pratinjau di peta). Lebih rapat = lebih menempel ke jalur.</small></label>` : ''}
    ${far.length ? `<div class="lane-warn" role="note"><b>Mungkin tidak terjangkau lewat jalur</b> (lebih dari 1,5 m dari lorong terdekat):
      <ul>${far.map(({ s, d }) => `<li>${esc(s.name)}: ${meters(d)}</li>`).join('')}</ul></div>` : ''}
    <p id="laneApplied" class="muted">${laneApplied(map)}</p></section>`;
}

/** Lines for the board's own tracks (grey, read-only) and the lanes; while editing, also the grab-able nodes. */
function laneMarks(r, map, u) {
  const P = (p) => MapMath.mapToPixel(map, p.x, p.y);
  const line = (a, b, cls, w, extra = '') => `<line class="${cls}" x1="${a.px.toFixed(1)}" y1="${a.py.toFixed(1)}" x2="${b.px.toFixed(1)}" y2="${b.py.toFixed(1)}" stroke-width="${w}"${extra}/>`;
  let under = (map.board_tracks ?? []).map((t) => line(P(t.start), P(t.end), 'board-track', u / 4, ` stroke-dasharray="${u / 1.5} ${u / 2}"`)).join('');
  const led = editingLanes(r, map);
  const l = laneView(map);
  const d = led && laneEdit.drag;
  const at = new Map(l.nodes.map((n) => [n.id, d?.node === n.id && d.p ? d.p : P(n)]));
  under += l.edges.map((e) => {
    const a = at.get(e.from);
    const b = at.get(e.to);
    if (!a || !b) return '';
    const sel = led && laneEdit.sel?.edge === e.id;
    const lane = line(a, b, `lane${sel ? ' selected' : ''}${l.enabled ? '' : ' off'}`, u / (sel ? 1.6 : 2.6));
    return led ? `<g data-edge="${esc(e.id)}">${line(a, b, 'hit-line', u * 2.4)}${lane}</g>` : lane;
  }).join('');
  if (!led) return { under, over: '' };
  const se = laneEdit.sel?.edge && l.edges.find((e) => e.id === laneEdit.sel.edge);
  const [wa, wb] = se ? [se.from, se.to].map((id) => l.nodes.find((n) => n.id === id)) : [];
  const dots = se && wa && wb ? lanePointsOn(laneLength(wa, wb), se.spacing).map((t) => {
    const [a, b] = [at.get(se.from), at.get(se.to)];
    return `<circle class="lane-dot" cx="${(a.px + (b.px - a.px) * t).toFixed(1)}" cy="${(a.py + (b.py - a.py) * t).toFixed(1)}" r="${u * 0.35}"/>`;
  }).join('') : '';
  const over = dots + l.nodes.map((n) => {
    const p = at.get(n.id);
    const sel = laneEdit.sel?.node === n.id;
    return `<g class="lane-node${sel ? ' selected' : ''}" data-node="${esc(n.id)}"><circle class="hit" cx="${p.px}" cy="${p.py}" r="${u * 2}"/>
      <circle cx="${p.px}" cy="${p.py}" r="${u * (sel ? 0.95 : 0.7)}" stroke-width="${u / 4}"><title>Simpang ${esc(n.id)}</title></circle></g>`;
  }).join('');
  return { under, over };
}

// on the map while drawing lanes: click empty = new node (joined to the selected one), click node = select or join, drag node = move it
$('#drawerBody').addEventListener('pointerdown', (e) => {
  const svg = e.target.closest?.('#mapMarks.editable');
  if (!svg || e.button > 0 || !laneEdit) return;
  laneEdit.drag = { node: e.target.closest('[data-node]')?.dataset.node, edge: e.target.closest('[data-edge]')?.dataset.edge, x0: e.clientX, y0: e.clientY, moved: false, p: null };
  svg.setPointerCapture(e.pointerId);
  e.preventDefault();
});
$('#drawerBody').addEventListener('pointermove', (e) => {
  const d = laneEdit?.drag;
  if (!d || (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 5)) return;
  d.moved = true;
  if (!d.node) return;
  d.p = imagePoint(e);
  redrawMarks();
});
$('#drawerBody').addEventListener('pointerup', (e) => {
  const d = laneEdit?.drag;
  if (!d) return;
  laneEdit.drag = null;
  const p = imagePoint(e);
  const sel = laneEdit.sel;
  if (d.node && d.moved) {
    if (!MapMath.inside(robotDetail.map, p)) { renderMap(); return toast('Simpang harus berada di dalam peta.'); }
    return laneChange(() => { Object.assign(laneEdit.nodes.find((n) => n.id === d.node), worldAt(p)); laneEdit.sel = { node: d.node }; });
  }
  if (d.moved) return redrawMarks();
  if (d.node) { // join the selected node to this one (drawing on from here), or just select it
    if (sel?.node && sel.node !== d.node && !laneEdit.edges.some((x) => [x.from, x.to].includes(sel.node) && [x.from, x.to].includes(d.node))) {
      return laneChange(() => { laneConnect(sel.node, d.node); laneEdit.sel = { node: d.node }; });
    }
    laneEdit.sel = sel?.node === d.node ? null : { node: d.node };
    return renderMap();
  }
  if (d.edge) { laneEdit.sel = { edge: d.edge }; return renderMap(); }
  if (!MapMath.inside(robotDetail.map, p)) return toast('Simpang harus berada di dalam peta.');
  laneChange(() => {
    const n = { id: nextId('n', laneEdit.nodes), ...worldAt(p) };
    laneEdit.nodes.push(n);
    if (sel?.node) laneConnect(sel.node, n.id);
    laneEdit.sel = { node: n.id };
  });
});
$('#drawerBody').addEventListener('pointercancel', () => { if (laneEdit?.drag) { laneEdit.drag = null; redrawMarks(); } });
$('#drawerBody').addEventListener('change', (e) => {
  if (laneEdit && e.target.matches('[data-lane-enabled]')) { laneChange(() => { laneEdit.enabled = e.target.checked; }); $('[data-lane-enabled]')?.focus(); }
  if (laneEdit && e.target.matches('[data-lane-routes]')) {
    laneChange(() => { laneEdit.routes = e.target.value === 'all' ? null : [newRoute()]; });
    $(`[data-lane-routes][value="${e.target.value}"]`)?.focus();
  }
  const ri = e.target.dataset?.routeFrom ?? e.target.dataset?.routeTo;
  if (laneEdit && ri !== undefined) {
    const key = e.target.dataset.routeFrom !== undefined ? 'from' : 'to';
    laneChange(() => { laneEdit.routes[Number(ri)][key] = e.target.value; });
    $(`[data-route-${key}="${ri}"]`)?.focus();
  }
  if (laneEdit?.sel?.edge && e.target.matches('[data-lane-spacing]')) {
    const v = Number(e.target.value);
    const edge = laneEdit.edges.find((x) => x.id === laneEdit.sel.edge);
    if (!(v >= 0.3 && v <= 5)) { e.target.value = edge.spacing ?? 1; return toast('Jarak antar titik harus 0,3–5 m.'); }
    laneChange(() => { if (v === 1) delete edge.spacing; else edge.spacing = v; }); // 1 m is the robot's default: leave it unset
    $('[data-lane-spacing]')?.focus();
  }
});
document.addEventListener('keydown', (e) => { // Delete removes the selected node or lane
  if (laneEdit?.sel && ['Delete', 'Backspace'].includes(e.key) && !e.target.matches('input, textarea, select')) { e.preventDefault(); laneDeleteSelected(); }
});

// ---------- live robot position (robot WebSocket /api/robot/live → SSE 'pose') ----------
// The robot marker is its own element on its own layer, so a new position only moves it:
// the pins, the spot editor, its focus and any drag in progress are never re-rendered.

const livePoses = new Map(); // robot id → { x, y, rotation, moving, localAt (this browser's clock) }
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let marker = null; // { el, cur, from, to, t0, dur, poseAt } for the marker on screen

function storePose(robotId, pose) {
  if (!pose) return;
  const localAt = Date.now() - pose.age_ms;
  const prev = livePoses.get(robotId);
  if (!prev || localAt > prev.localAt) livePoses.set(robotId, { ...pose, localAt });
}

/** Live pose (navigation board, same frame as the map); before the first one arrives, the last heartbeat's. */
function robotPose(r) {
  const live = livePoses.get(r.id);
  if (live) return live;
  const p = r.status?.board_pose || r.status?.pose;
  return p && r.last_seen ? { ...p, moving: false, localAt: Date.parse(r.last_seen) } : null;
}

function robotMarkerSvg(map) {
  const u = Math.max(map.width, map.height) / 70;
  // drawn facing +x at 0,0; placeRobot moves and turns it with one transform
  return `<g id="robotMarker" class="robot-dot" style="display:none">
    <line x1="0" y1="0" x2="${u * 2}" y2="0" stroke-width="${u / 2.5}"/>
    <polygon points="${u * 3},0 ${u * 1.8},${-u * 0.8} ${u * 1.8},${u * 0.8}"/>
    <circle r="${u}" stroke-width="${u / 3}"/></g>`;
}

const drawMarker = (m) => m.el.setAttribute('transform', `translate(${m.cur.px.toFixed(2)} ${m.cur.py.toFixed(2)}) rotate(${m.cur.rot.toFixed(1)})`);

function animateMarker(t) {
  const m = marker;
  if (!m?.to || !m.el.isConnected) return;
  const k = Math.min(1, (t - m.t0) / m.dur);
  const turn = ((m.to.rot - m.from.rot + 540) % 360) - 180; // the short way round
  m.cur = { px: m.from.px + (m.to.px - m.from.px) * k, py: m.from.py + (m.to.py - m.from.py) * k, rot: m.from.rot + turn * k };
  drawMarker(m);
  if (k < 1) requestAnimationFrame(animateMarker);
}

function placeRobot(r, map) {
  const el = $('#robotMarker');
  if (!el || !calibrated(map)) return;
  const pose = robotPose(r);
  const sameMap = !r.status?.map_name || !map.map_name || r.status.map_name === map.map_name;
  const p = pose && MapMath.mapToPixel(map, pose.x, pose.y);
  const show = !!(pose && sameMap && MapMath.inside(map, p));
  el.style.display = show ? '' : 'none';
  if (show) {
    const to = { px: p.px, py: p.py, rot: -(pose.rotation || 0) }; // rotation is counter-clockwise in the map, and y is flipped in the image
    if (marker?.el !== el || reduceMotion.matches) { // a freshly drawn map, or no animation wanted: snap
      marker = { el, cur: to, to: null, poseAt: pose.localAt };
      drawMarker(marker);
    } else if (pose.localAt !== marker.poseAt) { // a new position (5/s while moving): glide there over about the time since the last one
      const dur = Math.min(300, Math.max(80, pose.localAt - marker.poseAt));
      marker = { ...marker, from: { ...marker.cur }, to, t0: performance.now(), dur, poseAt: pose.localAt };
      requestAnimationFrame(animateMarker);
    }
  }
  updateRobotWhere(r, map, pose, show, sameMap);
}

function updateRobotWhere(r, map, pose, show, sameMap) {
  const out = $('#robotWhere');
  if (!out) return;
  const age = pose ? Math.max(0, Math.round((Date.now() - pose.localAt) / 1000)) : 0;
  const stale = !r.online || age > 15; // the robot sends at least every 5 s, even standing still
  $('#robotMarker')?.classList.toggle('stale', stale);
  const when = age < 60 ? `${age} detik lalu` : ago(new Date(pose.localAt).toISOString());
  out.textContent = !pose ? 'Posisi robot belum diketahui.'
    : !sameMap ? `Robot sedang memakai peta lain (“${r.status.map_name}”), jadi posisinya tidak digambar.`
      : !show ? 'Posisi robot ada di luar gambar peta.'
        : !r.online ? `Robot offline. Penanda abu-abu: posisi terakhirnya, ${when}.`
          : stale ? `Robot tidak mengirim posisi baru sejak ${when}. Penanda abu-abu: posisi terakhirnya.`
            : `Penanda oranye: posisi robot ${when}${pose.moving ? ', sedang bergerak' : ''}. Panahnya menunjukkan arah hadap.`;
}

setInterval(() => { // keeps "n detik lalu" and the grey-out current
  const r = robots.find((x) => x.id === robotDetail?.id);
  if (r && robotDetail.map) placeRobot(r, robotDetail.map);
}, 1000);

function robotToday(id, s) {
  const today = ymd(new Date());
  const d = s.daily[0] || { greetings: 0, conversations: 0, trips: 0 };
  const unknown = s.unknown_questions.reduce((a, q) => a + q.n, 0);
  const base = `robot_id=${id}&from=${today}&to=${today}`;
  return `<div class="mini-figs">${[
    ['Sapaan', d.greetings, 'type=greeting'], ['Percakapan', d.conversations, 'type=conversation'],
    ['Pengantaran', d.trips, 'type=trip'], ['Belum terjawab', unknown, 'type=conversation&unknown=1'],
  ].map(([label, n, f]) => `<button data-hist="${f}&${base}"><b>${num(n)}</b>${label}</button>`).join('')}</div>`;
}

/** One line of what an event was about, as plain escaped text. */
function eventSummary(e) {
  const d = e.data || {};
  if (e.type === 'conversation') return `“${esc(d.question)}”${d.unknown ? ', belum terjawab' : ''}`;
  if (e.type === 'trip') return `${esc(d.spot)}, ${esc(TRIP_RESULT[d.result] || d.result)}`;
  if (e.type === 'greeting') return '';
  return d.question ? `“${esc(d.question)}”` : esc(e.message);
}

/** Battery over the last 24 hours as a line; gaps over 15 minutes (robot off or offline) break the line. */
function batteryChart(samples) {
  if (samples.length < 2) {
    return '<p class="empty">Grafik muncul setelah robot mengirim status baterai beberapa kali (satu titik tiap 5 menit). Robot yang belum terhubung ke SDK tidak mengirim baterai.</p>';
  }
  const W = 480, H = 150, L = 34, R = 10, T = 10, B = 22;
  const t1 = Date.now(), t0 = t1 - 24 * 3600_000;
  const x = (at) => L + ((Date.parse(at) - t0) / (t1 - t0)) * (W - L - R);
  const y = (b) => T + (1 - b / 100) * (H - T - B);
  let d = '';
  samples.forEach((s, i) => {
    const gap = i === 0 || Date.parse(s.at) - Date.parse(samples[i - 1].at) > 15 * 60_000;
    d += `${gap ? 'M' : 'L'}${x(s.at).toFixed(1)} ${y(s.battery).toFixed(1)}`;
  });
  const last = samples.at(-1);
  const low = Math.min(...samples.map((s) => s.battery));
  const ticks = [0, 6, 12, 18, 24].map((h) => t0 + h * 3600_000);
  const points = samples.map((s) => [Number(x(s.at).toFixed(1)), Number(y(s.battery).toFixed(1)), `${hm(s.at)}: ${s.battery}%${s.charging ? ', mengisi' : ''}`]);
  return `<figure class="battery-chart">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`Baterai 24 jam terakhir: sekarang ${last.battery}%, terendah ${low}%. Detailnya ada di tabel di bawah.`)}" data-points="${esc(JSON.stringify(points))}">
      ${[0, 50, 100].map((v) => `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('')}
      <line class="lowline" x1="${L}" x2="${W - R}" y1="${y(20)}" y2="${y(20)}"/>
      ${ticks.map((t, i) => `<text class="axis" x="${x(new Date(t).toISOString())}" y="${H - 5}" text-anchor="${i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'}">${hm(new Date(t))}</text>`).join('')}
      <path class="line" d="${d}"/>
      <circle class="now" cx="${x(last.at)}" cy="${y(last.battery)}" r="4"/>
      <circle class="hover" r="5" cx="-20" cy="-20"/>
    </svg>
    <figcaption class="muted">Garis putus-putus: batas baterai lemah (20%). Sekarang ${last.battery}%, terendah ${low}%.</figcaption>
    <details class="table-view"><summary>Lihat sebagai tabel</summary>
      ${table(['Waktu', 'Baterai', 'Mengisi'], samples.map((s) => [hm(s.at), `${s.battery}%`, s.charging ? 'Ya' : 'Tidak']))}
    </details></figure>`;
}

document.addEventListener('pointermove', (e) => {
  const svg = e.target.closest?.('.battery-chart svg');
  if (!svg) return;
  const pts = JSON.parse(svg.dataset.points);
  const box = svg.getBoundingClientRect();
  const vx = ((e.clientX - box.left) / box.width) * svg.viewBox.baseVal.width;
  const p = pts.reduce((a, b) => (Math.abs(b[0] - vx) < Math.abs(a[0] - vx) ? b : a));
  const dot = svg.querySelector('.hover');
  dot.setAttribute('cx', p[0]);
  dot.setAttribute('cy', p[1]);
  const scale = box.width / svg.viewBox.baseVal.width;
  showTipAt(p[2], box.left + p[0] * scale, box.top + p[1] * scale);
});
document.addEventListener('pointerout', (e) => {
  if (e.target.closest?.('.battery-chart svg') && !e.relatedTarget?.closest?.('.battery-chart svg')) {
    tip.hidden = true;
    e.target.closest('.battery-chart svg').querySelector('.hover')?.setAttribute('cx', -20);
  }
});

async function openEvent(id) {
  renderEventDrawer(await api(`/api/events/${id}`));
}

function renderEventDrawer(e) {
  const d = e.data || {};
  const rows = [
    ['Waktu', `${fmt(e.at)} (${ago(e.at)})`],
    ['Robot', `<button class="link" data-robot="${e.robot_id}">${esc(e.robot_name)}</button>`],
    ...(isAdmin() ? [['Mall', esc(e.mall_name)]] : []),
  ];
  if (e.type === 'conversation') {
    rows.push(['Pertanyaan', `“${esc(d.question)}”`, 'wide'], ['Jawaban robot', esc(d.answer) || '–', 'wide'],
      ['Status', d.unknown ? 'Belum bisa dijawab robot' : 'Terjawab'], ['Cara bertanya', d.channel === 'typed' ? 'Diketik' : 'Suara']);
    if (d.guide_to) rows.push(['Diantar ke', esc(d.guide_to)]);
    if (d.staff) rows.push(['Petugas dipanggil', esc(d.staff)]);
  } else if (e.type === 'trip') {
    rows.push(['Tujuan', esc(d.spot)], ['Hasil', esc(TRIP_RESULT[d.result] || d.result)]);
  } else if (e.type !== 'greeting') {
    if (e.message) rows.push(['Pesan', esc(e.message), 'wide']);
    if (d.question) rows.push(['Kata pengunjung', `“${esc(d.question)}”`, 'wide']);
  }
  if (e.level !== 'info') rows.push(['Penanganan', e.ack_at ? `Ditangani ${esc(e.ack_by)}, ${esc(fmt(e.ack_at))}` : 'Belum ditangani', 'wide']);

  const actions = [];
  if (e.level !== 'info' && !e.ack_at) actions.push(`<button class="primary" data-ack="${e.id}">Tandai ditangani</button>`);
  if (d.question) actions.push(`<button data-copy="${esc(d.question)}">Salin pertanyaan</button>`);
  if (e.type === 'conversation' && d.unknown) actions.push(`<button data-resolve="${e.mall_id}" data-q="${esc(d.question)}">Sudah ditambahkan ke info mall</button>`);
  if (e.type === 'conversation' && d.question) actions.push(`<button data-hist="${esc(`type=conversation&${new URLSearchParams({ question: d.question })}&from=${defaultFrom()}`)}">Percakapan lain dengan pertanyaan ini</button>`);
  if (e.type === 'trip' && d.spot) actions.push(`<button data-hist="${esc(`type=trip&${new URLSearchParams({ spot: d.spot })}`)}">Pengantaran lain ke tujuan ini</button>`);
  actions.push(`<button data-hist="robot_id=${e.robot_id}">Riwayat robot ini</button>`);

  openDrawer({ kind: 'event', id: e.id }, typeLabel(e), e.level === 'info' ? '' : `<span class="level-tag ${e.level}">${LEVELS[e.level]}</span>`, `
    <dl class="facts">${rows.map(([k, v, cls]) => `<div class="${cls || ''}"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    <div class="drawer-actions">${actions.join('')}</div>
    <details class="raw"><summary>Data mentah dari robot</summary><pre>${esc(JSON.stringify({ type: e.type, level: e.level, message: e.message, at: e.at, data: d }, null, 2))}</pre></details>`);
}

// ---------- keyboard shortcuts ----------

const KEYS = [
  ['1 sampai 5', 'Pindah ke Dashboard, Peringatan, Riwayat, Statistik, atau Pengaturan'],
  ['/', 'Cari di Riwayat'],
  ['Shift + D', 'Tandai panggilan mendesak teratas sudah ditangani'],
  ['?', 'Tampilkan daftar pintasan ini'],
  ['Esc', 'Tutup panel detail'],
];
const TAB_ORDER = ['overview', 'alerts', 'history', 'stats', 'settings'];
document.addEventListener('click', (e) => { if (e.target.closest('[data-keys]')) showKeys(); });

function showKeys() {
  openDrawer({ kind: 'keys' }, 'Pintasan keyboard', '', `<dl class="keys">${KEYS.map(([k, v]) => `<div><dt>${k.split(' ').map((x) => (/^(sampai|\+)$/.test(x) ? ` ${x} ` : `<kbd>${esc(x)}</kbd>`)).join('')}</dt><dd>${v}</dd></div>`).join('')}</dl>
    <p class="muted">Pintasan tidak aktif saat sedang mengetik di kolom isian.</p>`);
}

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || $('#main').hidden || drawer.open) return;
  if (e.target.closest?.('input, select, textarea, [contenteditable]')) return;
  if (/^[1-5]$/.test(e.key)) {
    showTab(TAB_ORDER[Number(e.key) - 1]);
    window.scrollTo(0, 0);
  } else if (e.key === '/') {
    e.preventDefault();
    showTab('history');
    hf().q.focus();
  } else if (e.key === 'D' && e.shiftKey) {
    const top = $('#urgent [data-ack]');
    if (top) top.click(); else toast('Tidak ada panggilan mendesak yang perlu ditangani.');
  } else if (e.key === '?') {
    showKeys();
  }
});

// ---------- known people (face recognition; managers and admin) ----------
// The server never sends the face vector to a browser; this page only knows whether a face is enrolled, from which robot and when.

let people = [];
let personEdit = null; // id of the person in the form, or null for a new one
// what the robot may tell OTHER people about this person (robot-ai STATUS.md, visibility); the person themself is always greeted by name
const VISIBILITY = {
  name: ['Nama dan peran saja', 'Bawaan. Keterangan hanya dipakai saat robot berbicara dengan orang ini sendiri.'],
  public: ['Nama, peran, dan keterangan', 'Keterangan bisa didengar siapa pun yang sedang berada di depan robot.'],
  hidden: ['Jangan sebut ke orang lain', 'Robot tetap mengenali dan menyapa orang ini sendiri, tapi tidak menyebutnya kepada orang lain.'],
};
const VISIBILITY_SHORT = { name: 'Nama dan peran', public: 'Nama, peran, keterangan', hidden: 'Tidak disebut' };

async function renderPeople() {
  people = await api('/api/people');
  const p = people.find((x) => x.id === personEdit);
  if (!p) personEdit = null;
  $('#tab-people').innerHTML = `
    <h1>Orang dikenal</h1>
    <p class="muted people-intro">Robot menyapa orang di daftar ini dengan namanya. Daftar ini berlaku untuk semua robot.
      Dari wajah, yang disimpan hanya sidik wajah berupa angka, tidak pernah foto. Kalau orang atau data wajahnya dihapus di sini,
      robot ikut melupakannya paling lambat 1 menit kemudian.</p>
    <section class="section">
      <div class="section-head"><h2>${p ? `Ubah ${esc(p.name)}` : 'Tambah orang'}</h2></div>
      <form id="personForm" class="person-form">
        <label>Nama <input name="name" required maxlength="100" autocomplete="off" value="${esc(p?.name)}"></label>
        <label>Panggilan <input name="title" maxlength="20" list="titleList" placeholder="Pak, Bu, atau Kak" value="${esc(p?.title)}"></label>
        <label>Peran <input name="role" maxlength="60" placeholder="Staf, tamu VIP, pelanggan" value="${esc(p?.role)}"></label>
        <label class="wide">Keterangan untuk AI (boleh kosong)
          <textarea name="note" rows="2" maxlength="500" placeholder="Misalnya: manajer operasional, kantornya di lantai 2">${esc(p?.note)}</textarea></label>
        <label class="wide">Sapaan khusus (boleh kosong)
          <input name="greeting" maxlength="200" placeholder="Kosongkan untuk sapaan biasa dengan nama" value="${esc(p?.greeting)}"></label>
        <fieldset class="wide visibility"><legend>Yang boleh robot ceritakan ke orang lain</legend>
          ${Object.entries(VISIBILITY).map(([v, [label, hint]]) => `<label class="check"><input type="radio" name="visibility" value="${v}"
            ${(p?.visibility ?? 'name') === v ? 'checked' : ''}><span>${label}<small class="muted">${hint}</small></span></label>`).join('')}
        </fieldset>
        ${p ? `<p class="wide muted">Persetujuan dicatat ${esc(fmt(p.consent_at))} oleh ${esc(p.consent_by)}.</p>`
          : '<label class="check wide"><input type="checkbox" name="consent" required> Orang ini sudah setuju wajahnya dikenali</label>'}
        <div class="wide form-actions"><button class="primary">${p ? 'Simpan perubahan' : 'Tambah orang'}</button>
          ${p ? '<button type="button" data-person-cancel>Batal</button>' : ''}</div>
      </form>
      <datalist id="titleList"><option value="Pak"></option><option value="Bu"></option><option value="Kak"></option></datalist>
    </section>
    <section class="section"><div class="section-head history-bar"><h2>Daftar</h2>
      <button type="button" class="small" data-people-csv>Unduh CSV</button></div>
      <p class="muted">CSV berisi nama, keterangan, izin cerita ke orang lain, status wajah, persetujuan, dan terakhir terlihat. Sidik wajah tidak pernah ikut diunduh.</p>
      <div id="peopleList"></div></section>`;
  renderPeopleList();
}

function renderPeopleList() {
  if (!$('#peopleList')) return;
  $('#peopleList').innerHTML = people.length ? table(['Nama', 'Peran', 'Wajah', 'Terakhir terlihat', ''], people.map((p) => [
    `<b>${esc([p.title, p.name].filter(Boolean).join(' '))}</b>${p.note ? `<br><small class="muted">${esc(p.note)}</small>` : ''}`,
    `${esc(p.role || '–')}<br><small class="vis-tag vis-${esc(p.visibility)}" title="${esc(VISIBILITY[p.visibility]?.[1])}">Ke orang lain: ${VISIBILITY_SHORT[p.visibility] ?? VISIBILITY_SHORT.name}</small>`,
    p.face ? `Terdaftar dari ${esc(p.face.robot_name)}, ${esc(fmt(p.face.enrolled_at))}`
      : '<span class="muted">Belum didaftarkan — daftarkan lewat robot: menu staf → Kenali orang</span>',
    p.last_seen ? `${esc(ago(p.last_seen))}${p.last_seen_robot ? `, ${esc(p.last_seen_robot)}` : ''}` : '<span class="muted">Belum pernah</span>',
    `<span class="row-actions"><button class="small" data-person-edit="${esc(p.id)}" aria-label="Ubah ${esc(p.name)}">Ubah</button>
      ${p.face ? `<button class="small" data-person-unface="${esc(p.id)}" aria-label="Hapus data wajah ${esc(p.name)}">Hapus data wajah</button>` : ''}
      <button class="small" data-person-del="${esc(p.id)}" aria-label="Hapus ${esc(p.name)} dari daftar">Hapus</button></span>`,
  ])) : '<p class="empty">Belum ada orang di daftar. Tambahkan di atas, lalu daftarkan wajahnya lewat robot: menu staf → Kenali orang.</p>';
}

document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'personForm') return;
  e.preventDefault();
  showError();
  const fd = new FormData(e.target);
  const body = Object.fromEntries(['name', 'title', 'role', 'note', 'greeting', 'visibility'].map((k) => [k, fd.get(k)]));
  try {
    if (personEdit) await api(`/api/people/${encodeURIComponent(personEdit)}`, { method: 'PUT', body });
    else await api('/api/people', { method: 'POST', body: { ...body, consent: fd.has('consent') } });
    toast(personEdit ? `${body.name} disimpan.` : `${body.name} ditambahkan. Daftarkan wajahnya lewat robot: menu staf → Kenali orang.`);
    personEdit = null;
    await renderPeople();
  } catch (err) { showError(err); }
});

document.addEventListener('click', (e) => { if (e.target.closest('[data-people-csv]')) location.href = '/api/people.csv'; });

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-person-edit], [data-person-cancel], [data-person-unface], [data-person-del]');
  if (!b) return;
  const p = people.find((x) => x.id === (b.dataset.personEdit || b.dataset.personUnface || b.dataset.personDel));
  try {
    if (b.dataset.personEdit) {
      personEdit = p.id;
      await renderPeople();
      $('#personForm').scrollIntoView({ block: 'nearest' });
      $('#personForm [name=name]').focus();
    } else if (b.matches('[data-person-cancel]')) {
      personEdit = null;
      await renderPeople();
    } else if (b.dataset.personUnface) {
      if (!confirm(`Hapus data wajah ${p.name}? Robot tidak akan mengenalinya lagi sampai wajahnya didaftarkan ulang.`)) return;
      await api(`/api/people/${encodeURIComponent(p.id)}/face`, { method: 'DELETE' });
      toast(`Data wajah ${p.name} dihapus.`);
      await renderPeople();
    } else {
      if (!confirm(`Hapus ${p.name} dari daftar? Robot melupakan nama dan wajahnya paling lambat 1 menit lagi.`)) return;
      await api(`/api/people/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
      if (personEdit === p.id) personEdit = null;
      toast(`${p.name} dihapus dari daftar.`);
      await renderPeople();
    }
  } catch (err) { showError(err); }
});

// ---------- settings ----------

async function renderSettings() {
  const manage = me.role !== 'staff';
  const users = manage ? await api(`/api/users?${withMall()}`) : [];
  const mallOptions = malls.map((m) => `<option value="${m.id}" ${String(m.id) === mallId() ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
  const mallField = isAdmin() ? `<label>Mall <select name="mall_id" required>${mallOptions}</select></label>` : '';
  const roleOptions = (isAdmin() ? ['staff', 'manager', 'admin'] : ['staff', 'manager'])
    .map((r) => `<option value="${r}">${ROLES[r]}</option>`).join('');

  $('#tab-settings').innerHTML = `
    <h1>Pengaturan</h1>
    ${manage ? `
    <section class="section">
      <div class="section-head"><h2>Robot</h2><p>Setiap robot punya token sendiri. Token dipakai aplikasi robot untuk mengirim status dan peringatan ke sini.</p></div>
      <div id="tokenOut"></div>
      ${isAdmin() && !malls.length ? '<p class="empty">Tambahkan mall dulu di bagian Mall di bawah.</p>' : `
      <form id="robotForm" class="filters">
        ${mallField}
        <label>Nama robot <input name="name" required placeholder="Timo Lobi Utama"></label>
        <button class="primary">Tambah robot</button>
      </form>`}
      ${robots.length ? table(['Nama', ...(isAdmin() ? ['Mall'] : []), 'ID perangkat', 'Nama di aplikasi', 'Token'], robots.map((r) => [
        `<span class="robot-name">${esc(r.name)}</span>`, ...(isAdmin() ? [esc(r.mall_name)] : []), esc(r.device_id ?? 'Belum terhubung'), esc(r.reported_name ?? ''),
        `<button data-token="${r.id}" data-name="${esc(r.name)}">Buat token baru</button>`])) : ''}
    </section>
    <section class="section">
      <div class="section-head"><h2>Pengguna</h2></div>
      <form id="userForm" class="filters">
        <label>Nama <input name="name" required></label>
        <label>Email <input name="email" type="email" required></label>
        <label>Kata sandi awal <input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
        <label>Peran <select name="role">${roleOptions}</select></label>
        ${mallField}
        <button class="primary">Tambah pengguna</button>
      </form>
      ${table(['Nama', 'Email', 'Peran', 'Mall', ''], users.map((u) => [esc(u.name), esc(u.email), ROLES[u.role], esc(u.mall_name ?? 'Semua mall'),
        u.id === me.id ? '<span class="muted">Anda</span>' : `<button data-deluser="${u.id}" data-name="${esc(u.name)}">Hapus</button>`]))}
    </section>` : ''}
    ${isAdmin() ? `
    <section class="section">
      <div class="section-head"><h2>Mall</h2><p>Zona waktu dipakai untuk statistik per hari dan per jam.</p></div>
      <form id="mallForm" class="filters">
        <label>Nama mall <input name="name" required></label>
        <label>Zona waktu <select name="utc_offset">${Object.entries(ZONES).map(([v, z]) => `<option value="${v}">${z}</option>`).join('')}</select></label>
        <button class="primary">Tambah mall</button>
      </form>
      ${malls.length ? table(['Nama', 'Zona waktu'], malls.map((m) => [esc(m.name), ZONES[m.utc_offset]])) : ''}
    </section>` : ''}
    <section class="section">
      <div class="section-head"><h2>Tampilan</h2><p>Gaya tampilan dashboard. Hanya berlaku di browser ini.</p></div>
      <label>Gaya <select id="styleSelect">${Object.entries(STYLES).map(([k, v]) => `<option value="${k}" ${document.documentElement.dataset.style === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <p><button type="button" data-keys>Lihat pintasan keyboard</button></p>
      <label>Mode <select id="modeSelect">${Object.entries(MODES).map(([k, v]) => `<option value="${k}" ${(document.documentElement.dataset.mode || 'auto') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    </section>
    <section class="section">
      <div class="section-head"><h2>Ganti kata sandi</h2></div>
      <form id="pwForm" class="filters">
        <label>Kata sandi lama <input type="password" name="old" required autocomplete="current-password"></label>
        <label>Kata sandi baru <input type="password" name="new" minlength="8" required autocomplete="new-password"></label>
        <button class="primary">Ganti kata sandi</button>
      </form>
    </section>`;
}

function showToken(name, token) {
  $('#tokenOut').innerHTML = `<div class="token" role="status">
    <p><b>Token untuk ${esc(name)}.</b> Salin sekarang; token ini hanya ditampilkan sekali.</p>
    <p>Di aplikasi robot buka Pengaturan, bagian Dashboard pengelola, lalu isi:</p>
    <p>Alamat dashboard <code>${esc(location.origin)}</code></p>
    <p>Token <code>${esc(token)}</code></p>
    <p class="muted">Kalau robot menjangkau dashboard lewat alamat lain (IP laptop atau Cloudflare Tunnel), isi alamat itu.</p>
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
      alert('Kata sandi sudah diganti.');
    }
  } catch (err) { showError(err); }
});

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-token], [data-deluser]');
  if (!t) return;
  try {
    if (t.dataset.token) {
      if (!confirm(`Buat token baru untuk ${t.dataset.name}? Token lama langsung tidak berlaku, jadi aplikasi robot harus diisi token baru.`)) return;
      const r = await api(`/api/robots/${t.dataset.token}/token`, { method: 'POST' });
      showToken(t.dataset.name, r.token);
    } else {
      if (!confirm(`Hapus pengguna ${t.dataset.name}? Dia tidak bisa masuk lagi.`)) return;
      await api(`/api/users/${t.dataset.deluser}`, { method: 'DELETE' });
      await renderSettings();
    }
  } catch (err) { showError(err); }
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'modeSelect') return setMode(e.target.value);
  if (e.target.id !== 'styleSelect') return;
  document.documentElement.dataset.style = e.target.value;
  localStorage.setItem('timo-style', e.target.value);
});

boot();
