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
  test: 'Tes dari aplikasi',
};
const URGENT = new Set(['staff_requested', 'emergency_pressed']);
const URGENT_TITLE = { staff_requested: 'Pengunjung minta petugas', emergency_pressed: 'Tombol darurat robot ditekan' };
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
const typeLabel = (t) => TYPES[t] || t;
const rtf = new Intl.RelativeTimeFormat('id', { numeric: 'auto' });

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
let tab = 'robots';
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
  if (!r.ok) throw new Error(j.error || `Server membalas ${r.status}`);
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
    await Promise.all([loadRobots(), loadAlerts()]);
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
  if (name === 'history') loadHistory().catch(showError);
  if (name === 'stats') loadStats().catch(showError);
  if (name === 'settings') renderSettings().catch(showError);
}

$('#tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); };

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
  const online = robots.filter((r) => r.online).length;
  $('#tab-robots').innerHTML = `
    <div class="section-head">
      <h1>Robot</h1>
      <p>${robots.length ? `${online} dari ${robots.length} robot online. ` : ''}Robot dianggap offline kalau tidak memberi kabar lebih dari 3 menit.</p>
    </div>
    ${robots.length ? `<table class="rows">
      <thead><tr><th>Robot</th><th>Status</th><th>Baterai</th><th>Tombol darurat</th><th>Sedang</th><th>Versi aplikasi</th><th>Kabar terakhir</th></tr></thead>
      <tbody>${robots.map(robotRow).join('')}</tbody>
    </table>` : `<p class="empty">Belum ada robot. ${me.role === 'staff' ? 'Minta pengelola mall menambahkannya.' : 'Tambahkan robot di Pengaturan, lalu isi tokennya di aplikasi robot.'}</p>`}`;
}

function robotRow(r) {
  const s = r.status || {};
  return `<tr class="${r.online ? '' : 'off'}">
    <td class="lead"><span class="robot-name">${esc(r.name)}</span>${isAdmin() ? `<br><span class="muted">${esc(r.mall_name)}</span>` : ''}</td>
    <td data-label="Status"><span class="state ${r.online ? 'on' : 'off'}">${r.online ? 'Online' : 'Offline'}</span>
      ${r.online && s.connected === false ? '<br><span class="muted">Aplikasi jalan, tapi tidak terhubung ke robot</span>' : ''}</td>
    <td data-label="Baterai">${batteryCell(s)}</td>
    <td data-label="Tombol darurat">${!r.status ? '' : s.emergency ? '<span class="flag">Ditekan</span>' : 'Normal'}</td>
    <td data-label="Sedang">${!r.status ? '' : s.task ? esc(s.task) : '<span class="muted">Menunggu pengunjung</span>'}</td>
    <td data-label="Versi aplikasi">${esc(r.app_version ?? '')}</td>
    <td data-label="Kabar terakhir">${r.last_seen ? `<span title="${esc(fmt(r.last_seen))}">${ago(r.last_seen)}</span>` : 'Belum pernah terhubung'}</td>
  </tr>`;
}

function batteryCell(s) {
  if (typeof s.battery !== 'number' || s.battery < 0) return '<span class="muted">Tidak diketahui</span>';
  const pct = Math.min(100, Math.round(s.battery));
  const cls = pct <= 20 ? 'low' : pct <= 40 ? 'mid' : '';
  return `<span class="battery"><span class="meter ${cls}" aria-hidden="true"><i style="width:${pct}%"></i></span>
    <span>${pct}%${s.charging ? ', mengisi' : ''}</span></span>`;
}

// ---------- alerts ----------

async function loadAlerts() {
  alerts = await api(`/api/events?${withMall(new URLSearchParams({ alerts: 1, limit: 100 }))}`);
  renderAlerts();
}

const where = (a) => esc(a.robot_name) + (isAdmin() ? `, ${esc(a.mall_name)}` : '');

function renderAlerts() {
  const open = alerts.filter((a) => !a.ack_at);
  const done = alerts.filter((a) => a.ack_at);
  $('#alertCount').hidden = !open.length;
  $('#alertCount').textContent = open.length;
  document.title = open.length ? `(${open.length}) Timo` : 'Timo';

  $('#urgent').innerHTML = open.filter((a) => URGENT.has(a.type)).map((a) => `
    <div class="urgent-item ${fresh.has(a.id) ? 'new' : ''}">
      <h2>${URGENT_TITLE[a.type]}</h2>
      <p class="where">${where(a)}, ${ago(a.at)} (pukul ${hm(a.at)})</p>
      ${a.data?.question ? `<blockquote>“${esc(a.data.question)}”</blockquote>` : a.message ? `<p>${esc(a.message)}</p>` : ''}
      <button data-ack="${a.id}">Tandai ditangani</button>
    </div>`).join('');
  fresh.clear();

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
      <h3>${esc(typeLabel(a.type))}</h3>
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
    upsertAlert(await api(`/api/events/${b.dataset.ack}/ack`, { method: 'POST' }));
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
  if (soundOn && window.Notification?.permission === 'granted') {
    new Notification(`${URGENT_TITLE[ev.type] || typeLabel(ev.type)}: ${ev.robot_name}`, {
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
const onTip = (e) => { const el = e.target.closest?.('[data-tip]'); if (el) showTip(el); else tip.hidden = true; };
document.addEventListener('pointerover', onTip);
document.addEventListener('focusin', onTip);
document.addEventListener('scroll', () => { tip.hidden = true; }, true);

// ---------- history ----------

$('#historyForm').addEventListener('submit', (e) => { e.preventDefault(); loadHistory().catch(showError); });
$('#moreBtn').onclick = () => loadHistory(true).catch(showError);

async function loadHistory(more = false) {
  const p = withMall(new URLSearchParams([...new FormData($('#historyForm'))].filter(([, v]) => v)));
  p.set('limit', 100);
  if (more && historyBefore) p.set('before', historyBefore);
  const rows = await api(`/api/events?${p}`);
  const html = rows.map((e) => `<tr class="${e.level}">
    <td data-label="Waktu">${fmt(e.at)}</td>
    <td data-label="Robot">${esc(e.robot_name)}</td>
    <td data-label="Jenis">${esc(typeLabel(e.type))}${e.level !== 'info' ? `<br><span class="muted">${LEVELS[e.level]}</span>` : ''}</td>
    <td data-label="Isi">${detail(e)}</td>
    <td data-label="Ditangani">${e.ack_at ? esc(e.ack_by) : e.level === 'info' ? '' : '<span class="muted">Belum</span>'}</td></tr>`).join('');
  if (more) $('#historyBody').insertAdjacentHTML('beforeend', html);
  else $('#historyBody').innerHTML = html || '<tr><td colspan="5" class="empty">Tidak ada event di rentang ini. Ubah filter di atas.</td></tr>';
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

function dailyChart(s, from, to) {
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
    return `<div class="col" tabindex="0" data-tip="${esc(text)}" aria-label="${esc(text.replace(/\n/g, ', '))}">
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

function hoursChart(s) {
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
    return `<div class="col" tabindex="0" data-tip="${esc(text)}" aria-label="${esc(text)}">
      <i class="${n ? '' : 'zero'}" style="--c:var(--s1);height:${pct}%"></i>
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

function ranked(rows, nameKey, note, cls = '') {
  if (!rows.length) return '<p class="empty">Belum ada data di rentang ini.</p>';
  const max = Math.max(...rows.map((r) => r.n));
  return `<ol class="ranked ${cls}">${rows.map((r) => `<li>
    <span>${esc(r[nameKey])}</span>
    <span class="bar" style="width:${(r.n / max) * 100}%" aria-hidden="true"></span>
    <span class="n">${num(r.n)}<span class="sr"> kali</span></span>
    ${note ? `<small>${note(r)}</small>` : ''}</li>`).join('')}</ol>`;
}

async function loadStats() {
  const f = $('#statsForm');
  const p = withMall(new URLSearchParams([...new FormData(f)].filter(([, v]) => v)));
  const s = await api(`/api/stats?${p}`);
  const sum = (k) => s.daily.reduce((a, d) => a + d[k], 0);
  const unknownTotal = s.unknown_questions.reduce((a, q) => a + q.n, 0);
  const range = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  $('#statsTitle').textContent = `Statistik ${range(f.from.value)} sampai ${range(f.to.value)}`;
  $('#statsBody').innerHTML = `
    <div class="figures">
      <div><span class="figure">${num(sum('greetings'))}</span>Sapaan</div>
      <div><span class="figure">${num(sum('conversations'))}</span>Percakapan</div>
      <div><span class="figure">${num(sum('trips'))}</span>Pengantaran</div>
      <div><span class="figure">${num(unknownTotal)}</span><a href="#unknown">Pertanyaan belum terjawab</a></div>
    </div>
    <div class="charts">
      <section class="section"><div class="section-head"><h2>Per hari</h2></div>${dailyChart(s, f.from.value, f.to.value)}</section>
      <section class="section"><div class="section-head"><h2>Jam ramai</h2></div>${hoursChart(s)}</section>
    </div>
    <section class="section" id="unknown">
      <div class="section-head"><h2>Pertanyaan yang belum bisa dijawab robot</h2>
        <p>Tambahkan jawabannya ke informasi mall di aplikasi robot supaya pertanyaan ini terjawab lain kali.</p></div>
      ${ranked(s.unknown_questions, 'question', (q) => `terakhir ditanyakan ${esc(fmt(q.last_at))}`, 'unknown')}
    </section>
    <div class="charts pair">
      <section class="section"><div class="section-head"><h2>Pertanyaan paling sering</h2></div>${ranked(s.top_questions, 'question')}</section>
      <section class="section"><div class="section-head"><h2>Tujuan pengantaran</h2></div>
        ${ranked(s.spots, 'spot', (x) => `${num(x.arrived)} sampai, ${num(x.n - x.arrived)} batal atau gagal`)}</section>
    </div>`;
}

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

boot();
