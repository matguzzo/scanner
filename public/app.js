import { t, getLang, setLang, locale } from './i18n.js';

const app = document.getElementById('app');
const AREA_IDS = [1, 2, 3, 4, 5, 6];
const LEVELS = ['high', 'concern', 'some', 'none_found', 'not_enough'];
const POLL_MS = 3000, POLL_MAX_MS = 5 * 60 * 1000;

let config = { contact_email: '', research_available: true };
let userLoc = null; // memory only, never sent anywhere
let currentRecord = null;
let lastResultHash = '#/';
let cleanup = null;
let routeTok = 0;
const cache = { product: new Map(), prices: new Map(), research: new Map() };

try {
  const r = sessionStorage.getItem('rec'); if (r) currentRecord = JSON.parse(r);
  const h = sessionStorage.getItem('backHash'); if (h) lastResultHash = h;
} catch {}

/* ---------- installable app ---------- */
let installPrompt = null;
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); installPrompt = e;
  const b = document.getElementById('install'); if (b) b.hidden = false;
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  const b = document.getElementById('install'); if (b) b.hidden = true;
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : null);
const $ = (sel, root = app) => root.querySelector(sel);
const levelOf = (l) => (LEVELS.includes(l) ? l : 'not_enough');

const ICON = {
  chev: '<svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  back: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  ext: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  scan: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><path d="M8 9v6M12 9v6M16 9v6"/></svg>',
  pin: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11z"/><circle cx="12" cy="10" r="2"/></svg>'
};

/* level glyphs: the fuller the circle, the stronger the concern */
function glyph(level, size = 16) {
  const l = level === 'running' ? 'running' : levelOf(level);
  let g;
  if (l === 'not_enough') g = '<circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.2 2.2"/>';
  else if (l === 'none_found') g = '<circle cx="8" cy="8" r="6.75" fill="currentColor"/><path d="M5.3 8.2 7.1 10 10.7 6.3" style="stroke:var(--bg)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>';
  else if (l === 'running') g = '<circle cx="8" cy="8" r="6" stroke="currentColor" stroke-opacity=".25" stroke-width="1.5"/><path d="M8 2a6 6 0 0 1 6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>';
  else {
    g = '<circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5"/>';
    if (l === 'some') g += '<path d="M8 8V4.5A3.5 3.5 0 0 1 8 11.5Z" fill="currentColor"/>';
    if (l === 'concern') g += '<path d="M8 8V4.5A3.5 3.5 0 1 1 4.5 8Z" fill="currentColor"/>';
    if (l === 'high') g += '<circle cx="8" cy="8" r="3.5" fill="currentColor"/>';
  }
  return `<svg class="g g-${l}" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" aria-hidden="true">${g}</svg>`;
}
function lvlHTML(level) {
  const l = levelOf(level);
  return `<span class="lvl">${glyph(l)}${esc(t('lvl_' + l))}</span>`;
}
const listJoin = (xs) => { try { return new Intl.ListFormat(locale(), { type: 'conjunction' }).format(xs); } catch { return xs.join(', '); } };
// The overall answer: the strongest level found in any area.
function overallOf(res) {
  const lv = AREA_IDS.map((id) => { const a = (res.areas || []).find((x) => Number(x.id) === id); return { id, l: levelOf(a && a.level) }; });
  for (const L of ['high', 'concern', 'some']) {
    const hit = lv.filter((x) => x.l === L);
    if (hit.length) return { level: L, sub: t('overall_in', { areas: listJoin(hit.map((x) => t('area_' + x.id))) }) };
  }
  const nf = lv.filter((x) => x.l === 'none_found').length;
  if (nf === AREA_IDS.length) return { level: 'none_found', sub: t('overall_none_all') };
  if (nf > 0) return { level: 'none_found', sub: t('overall_none_some', { n: nf, m: AREA_IDS.length - nf }) };
  return { level: 'not_enough', sub: t('overall_empty') };
}
function linkHTML(url, text, cls = '') {
  const u = safeUrl(url);
  if (!u) return '';
  return `<a class="${cls}" href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${esc(text)}</a>`;
}
function fmtDate(d) {
  if (!d) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(d)) {
    const dt = new Date(d.slice(0, 10) + 'T12:00:00');
    if (!isNaN(dt)) return new Intl.DateTimeFormat(locale(), { dateStyle: 'medium' }).format(dt);
  }
  return String(d);
}
function fmtMoney(v, cur) {
  try { return new Intl.NumberFormat(locale(), { style: 'currency', currency: cur }).format(v); }
  catch { return `${Number(v).toFixed(2)} ${cur || ''}`.trim(); }
}
const fmtNum = (v) => new Intl.NumberFormat(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
function distKm(a, b) {
  const R = 6371, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const fmtKm = (k) => `${k < 10 ? new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(k) : Math.round(k)} km`;

async function api(path, opts) {
  const r = await fetch(path, { credentials: 'same-origin', ...opts });
  if (r.status === 401 && !path.startsWith('/api/login')) { location.replace('/login.html'); throw new Error('unauthorized'); }
  let data = null;
  try { data = await r.json(); } catch {}
  return { ok: r.ok, status: r.status, data };
}
const postJSON = (path, body) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

function reportHref(what) {
  if (!config.contact_email) return '';
  return `mailto:${encodeURIComponent(config.contact_email).replace(/%40/g, '@')}?subject=${encodeURIComponent(t('report_subject', { what }))}`;
}
function footHTML(what) {
  const rep = reportHref(what);
  return `<nav class="foot" aria-label="Links">
    <a href="#/about">${esc(t('how'))}</a>
    ${rep ? `<a href="${esc(rep)}">${esc(t('report'))}</a>` : ''}
    ${standalone ? '' : `<button type="button" id="install"${installPrompt ? '' : ' hidden'}>${esc(t('install'))}</button>`}
    <button type="button" id="signout">${esc(t('signout'))}</button></nav>`;
}
function bindFoot() {
  const b = $('#signout');
  if (b) b.addEventListener('click', async () => { try { await api('/api/logout', { method: 'POST' }); } catch {} location.replace('/login.html'); });
  const ib = $('#install');
  if (ib) ib.addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    try { await installPrompt.userChoice; } catch {}
    installPrompt = null; ib.hidden = true;
  });
}

/* ---------- theme: auto (device), light, dark ---------- */
const THEMES = ['auto', 'light', 'dark'];
let theme = 'auto';
try { const v = localStorage.getItem('theme'); if (THEMES.includes(v)) theme = v; } catch {}
function applyTheme() {
  if (theme === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme;
}
applyTheme();
const THEME_ICON = {
  auto: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></svg>',
  light: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  dark: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>'
};

/* ---------- shell ---------- */
function shell(inner) {
  const l = getLang();
  app.innerHTML = `<header class="topbar">
    <a class="wordmark" href="#/" aria-label="${esc(t('home'))}"><span class="mark" aria-hidden="true"></span>Scanner</a>
    <span class="pill">${esc(t('pill'))}</span><span class="spacer"></span>
    <button type="button" class="iconbtn" id="theme" aria-label="${esc(t('theme_' + theme))}" title="${esc(t('theme_' + theme))}">${THEME_ICON[theme]}</button>
    <div class="lang" role="group" aria-label="${esc(t('lang'))}">
      <button type="button" data-l="en" aria-pressed="${l === 'en'}" lang="en">EN</button>
      <button type="button" data-l="pt" aria-pressed="${l === 'pt'}" lang="pt-BR">PT</button></div></header>
    <main class="wrap" id="main">${inner}</main>`;
  app.querySelectorAll('.lang button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.l !== getLang()) { setLang(b.dataset.l); route(); }
  }));
  const tb = $('#theme');
  tb.addEventListener('click', () => {
    theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    try { localStorage.setItem('theme', theme); } catch {}
    applyTheme();
    tb.innerHTML = THEME_ICON[theme];
    tb.setAttribute('aria-label', t('theme_' + theme)); tb.title = t('theme_' + theme);
  });
}

/* ---------- router ---------- */
function route() {
  if (cleanup) { try { cleanup(); } catch {} cleanup = null; }
  const tok = ++routeTok;
  const h = (location.hash || '#/').slice(1) || '/';
  const parts = h.split('/').filter(Boolean);
  window.scrollTo(0, 0);
  try {
    if (!parts.length) home();
    else if (parts[0] === 'p' && parts[1]) result(decodeURIComponent(parts[1]), tok);
    else if (parts[0] === 'b' && parts[1]) brandScreen(decodeURIComponent(parts.slice(1).join('/')), tok);
    else if (parts[0] === 'area' && parts[1]) areaScreen(parts[1]);
    else if (parts[0] === 'about') about();
    else home();
  } catch (e) { console.error(e); home(); }
  const hd = $('h1'); if (hd) { hd.setAttribute('tabindex', '-1'); }
  document.title = 'Scanner — ' + t('tagline');
}
window.addEventListener('hashchange', route);
window.addEventListener('pagehide', () => { if (cleanup) { try { cleanup(); } catch {} } });

/* ---------- home ---------- */
let qrLoad = null;
function loadQr() {
  if (window.Html5Qrcode) return Promise.resolve();
  if (qrLoad) return qrLoad;
  qrLoad = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = '/vendor/html5-qrcode.min.js';
    s.onload = () => res(); s.onerror = () => { qrLoad = null; rej(new Error('load')); };
    document.head.appendChild(s);
  });
  return qrLoad;
}

function home() {
  shell(`<section class="hero"><h1>${esc(t('tagline'))}</h1><p class="sub">${esc(t('sub'))}</p></section>
    <div class="stack" style="margin-top:24px">
      <button type="button" class="btn primary block" id="scan">${ICON.scan}${esc(t('scan'))}</button>
      <div id="cam" hidden><div id="reader"></div><p class="small-print" id="camMsg" role="status"></p>
        <button type="button" class="btn block" id="camCancel" style="margin-top:12px">${esc(t('cancel'))}</button></div>
      <p class="err" id="camErr" role="alert"></p>
    </div>
    <form id="codeForm" class="field" style="margin-top:20px" novalidate>
      <label for="code">${esc(t('barcode'))}</label>
      <div class="row"><input id="code" inputmode="numeric" pattern="[0-9]*" autocomplete="off" maxlength="20" placeholder="${esc(t('barcode_hint'))}">
      <button class="btn" type="submit">${esc(t('lookup'))}</button></div>
      <p class="err" id="codeErr" role="alert" style="margin-top:6px"></p>
    </form>
    <div class="divider" role="separator">${esc(t('or'))}</div>
    <form id="brandForm" class="field" novalidate>
      <label for="brand">${esc(t('brand'))}</label>
      <div class="row"><input id="brand" type="text" autocomplete="off" placeholder="${esc(t('brand_ph'))}">
      <button class="btn" type="submit">${esc(t('check_brand'))}</button></div>
    </form>
    ${isIOS && !standalone ? `<p class="fine" style="margin-top:28px">${esc(t('install_ios'))}</p>` : ''}
    ${footHTML('')}`);
  bindFoot();

  $('#codeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#code').value.replace(/[\s-]/g, '');
    if (!/^\d{8,14}$/.test(v)) { $('#codeErr').textContent = t('bad_barcode'); $('#code').focus(); return; }
    location.hash = '#/p/' + v;
  });
  $('#brandForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#brand').value.trim();
    if (v) location.hash = '#/b/' + encodeURIComponent(v);
  });

  let scanner = null, active = false, myTok = routeTok;
  async function stopCam() {
    active = false;
    const s = scanner; scanner = null;
    if (s) {
      try { if (s.isScanning) await s.stop(); } catch {}
      try { s.clear(); } catch {}
    }
    const cam = $('#cam'); if (cam) cam.hidden = true;
    const sb = $('#scan'); if (sb) sb.hidden = false;
  }
  cleanup = () => { stopCam(); };
  $('#camCancel').addEventListener('click', () => { stopCam(); const b = $('#scan'); if (b) b.focus(); });
  $('#scan').addEventListener('click', async () => {
    $('#camErr').textContent = '';
    if (active) return;
    active = true;
    $('#scan').hidden = true; $('#cam').hidden = false; $('#camMsg').textContent = t('cam_starting');
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('nocam');
      await loadQr();
      if (!active || myTok !== routeTok) return;
      const F = window.Html5QrcodeSupportedFormats;
      scanner = new window.Html5Qrcode('reader', { formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E], verbose: false });
      const mine = scanner;
      let done = false;
      await mine.start({ facingMode: 'environment' },
        { fps: 10, qrbox: (w, h) => ({ width: Math.floor(w * 0.9), height: Math.floor(Math.min(h, w) * 0.5) }) },
        (text) => {
          if (done) return; done = true;
          const code = String(text).replace(/\D/g, '');
          stopCam().then(() => { location.hash = '#/p/' + (code.length >= 8 ? code : text); });
        }, () => {});
      if (!active) { await stopCam(); return; }
      $('#camMsg').textContent = t('cam_aim');
    } catch (e) {
      await stopCam();
      const ce = $('#camErr'); if (ce) ce.textContent = t('cam_denied');
      const c = $('#code'); if (c) c.focus();
    }
  });
}

/* ---------- ethics card ---------- */
function ethicsHTML(ctx) {
  const rec = ctx.rec;
  const status = rec ? rec.status : 'running';
  const msg = (txt, retry) => `<section class="sect" id="ethics"><p class="status" role="status">${esc(txt)}</p>
    ${retry ? `<div class="actions"><button type="button" class="btn primary" data-retry>${esc(t('retry'))}</button></div>` : ''}</section>`;
  if (ctx.timedOut) return msg(t('r_timeout'), true);
  if (status === 'unavailable') return msg(t('r_unavailable'));
  if (status === 'limit') return msg(t('r_limit'));
  if (status === 'error') return msg(t('r_error'), true);

  const res = status === 'done' ? rec.result : null;
  const owner = res ? res.brand_owner : (rec && rec.owner_name) || (ctx.hint && ctx.hint.name) || '';
  const showOwner = owner && owner.trim().toLowerCase() !== String(ctx.title || '').trim().toLowerCase();
  const notes = [];
  if (res && res.ownership_verified === false) notes.push(t('owner_unverified'));
  if (res && res.ownership_note) notes.push(res.ownership_note);
  if (res && res.local_operator) notes.push(`${t('local_op')}: ${typeof res.local_operator === 'string' ? res.local_operator : (res.local_operator.name || '')}`);
  let verdict, rows;
  if (res) {
    const o = overallOf(res);
    verdict = `${glyph(o.level, 44)}<h2>${esc(t('lvl_' + o.level))}</h2><p>${esc(o.sub)}</p>`;
    rows = AREA_IDS.map((id) => {
      const a = (res.areas || []).find((x) => Number(x.id) === id);
      const l = levelOf(a && a.level);
      return `<li><a class="r" href="#/area/${id}">${glyph(l)}<span class="nm">${esc(t('area_' + id))}</span><span class="lv">${esc(t('lvl_' + l))}</span>${ICON.chev}</a></li>`;
    }).join('');
  } else {
    verdict = `${glyph('running', 44)}<p role="status">${esc(t('researching', { brand: ctx.brand }))}</p>`;
    rows = AREA_IDS.map((id) => `<li><div class="r">${glyph('not_enough')}<span class="nm">${esc(t('area_' + id))}</span></div></li>`).join('');
  }
  const tail = res
    ? `${res.summary ? `<p class="summary">${esc(res.summary)}</p>` : ''}
       <p class="fine">${esc(t('researched', { date: fmtDate(res.researched_at || rec.finished_at), model: rec.model || '' }))}. ${esc(t('disclaimer'))}</p>`
    : '';
  return `<section class="sect" id="ethics">
    ${ctx.title ? `<h1 class="title">${esc(ctx.title)}</h1>${showOwner ? `<p class="meta">${esc(owner)}</p>` : ''}`
      : showOwner ? `<p class="kicker">${esc(owner)}</p>` : ''}${notes.map((n) => `<p class="note">${esc(n)}</p>`).join('')}
    <div class="verdict">${verdict}</div><ul class="rows">${rows}</ul>${tail}</section>`;
}

function setRecord(rec) {
  if (rec && rec.status === 'done') {
    currentRecord = rec;
    try { sessionStorage.setItem('rec', JSON.stringify(rec)); } catch {}
  }
}

function runResearch(ctx, tok) {
  // ctx: {brand, hint}; renders into #ethics and polls
  let timer = null, stopped = false;
  const stop = () => { stopped = true; clearTimeout(timer); };
  const paint = (extra = {}) => {
    if (stopped || tok !== routeTok) return;
    const el = $('#ethics'); if (!el) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = ethicsHTML({ ...ctx, ...extra });
    el.replaceWith(wrap.firstElementChild);
    const rb = $('#ethics [data-retry]'); if (rb) rb.addEventListener('click', () => start(true));
  };
  async function start(force) {
    const cached = cache.research.get(ctx.brand.toLowerCase());
    if (!force && cached && cached.status === 'done') { ctx.rec = cached; setRecord(cached); paint(); return; }
    ctx.rec = null; paint();
    try {
      const r = await postJSON('/api/research', { brand: ctx.brand });
      if (stopped) return;
      if (!r.ok || !r.data) { ctx.rec = { status: 'error' }; paint(); return; }
      ctx.rec = r.data; handle();
    } catch { if (!stopped) { ctx.rec = { status: 'error' }; paint(); } }
  }
  function handle() {
    if (stopped) return;
    const rec = ctx.rec;
    if (rec.status === 'done') { cache.research.set(ctx.brand.toLowerCase(), rec); setRecord(rec); }
    paint();
    if (rec.status === 'running') poll(Date.now());
  }
  function poll(t0) {
    timer = setTimeout(async () => {
      if (stopped) return;
      if (Date.now() - t0 > POLL_MAX_MS) { paint({ timedOut: true }); return; }
      try {
        const r = await api('/api/research/' + encodeURIComponent(ctx.rec.key));
        if (stopped) return;
        if (r.ok && r.data) {
          ctx.rec = r.data;
          if (r.data.status !== 'running') { handle(); return; }
        }
      } catch {}
      poll(t0);
    }, POLL_MS);
  }
  start(false);
  return stop;
}

/* ---------- result ---------- */
function setBack() {
  lastResultHash = location.hash || '#/';
  try { sessionStorage.setItem('backHash', lastResultHash); } catch {}
}

function priceCardHTML(p, state) {
  const label = '';
  const credit = `<p class="fine">${esc(t('prices_credit'))}</p>`;
  if (state === 'loading') return `<section class="sect" id="price">${label}<p class="muted">${esc(t('loading'))}</p></section>`;
  if (!p) return `<section class="sect" id="price">${label}<p class="muted">${esc(t('prices_fail'))}</p></section>`;
  const obs = (p.observations || []).filter((o) => typeof o.price === 'number');
  if (!obs.length) {
    const add = safeUrl(p.add_url);
    return `<section class="sect" id="price">${label}<p>${esc(t('no_prices'))}</p>
      ${add ? `<div class="actions"><a class="btn primary" href="${esc(add)}" target="_blank" rel="noopener noreferrer nofollow">${esc(t('add_first'))}</a></div>` : ''}
      <p class="small-print">${esc(t('op_blurb'))}</p>${credit}</section>`;
  }
  const byDate = [...obs].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  let head = byDate[0], kicker = t('latest'), km = null;
  if (userLoc) {
    let best = null;
    for (const o of obs) {
      if (typeof o.lat === 'number' && typeof o.lon === 'number') {
        const d = distKm(userLoc, o);
        if (!best || d < best.d) best = { o, d };
      }
    }
    if (best) { head = best.o; km = best.d; kicker = t('closest'); }
  }
  const where = [kicker, head.store, head.city, fmtDate(head.date), km != null ? fmtKm(km) : ''].filter(Boolean).map(esc).join(' · ');
  // typical
  const cutoff = Date.now() - 365 * 86400000;
  const pool = obs.filter((o) => !o.discounted && o.currency === head.currency && new Date(String(o.date).slice(0, 10) + 'T12:00:00').getTime() >= cutoff).map((o) => o.price).sort((a, b) => a - b);
  let typical = '';
  if (pool.length >= 3) {
    const m = pool.length % 2 ? pool[(pool.length - 1) / 2] : (pool[pool.length / 2 - 1] + pool[pool.length / 2]) / 2;
    typical = `<p class="typical">${esc(t('typical', { min: fmtNum(pool[0]), max: fmtNum(pool[pool.length - 1]), cur: head.currency, med: fmtNum(m), n: pool.length }))}</p>`;
  }
  const list = byDate.slice(0, 8).map((o) => {
    const inner = `<span class="p">${esc(fmtMoney(o.price, o.currency))}${o.discounted ? `<span class="tag">${esc(t('promo'))}</span>` : ''}</span>
      <span class="m">${[o.store, o.city, fmtDate(o.date)].filter(Boolean).map(esc).join(' · ')}</span>`;
    const u = safeUrl(o.url);
    return `<li>${u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${inner}</a>` : inner}</li>`;
  }).join('');
  const all = safeUrl(p.product_url), add = safeUrl(p.add_url);
  const locBtn = userLoc ? '' : `<button type="button" class="link" id="useLoc">${esc(t('use_loc'))}</button>`;
  return `<section class="sect" id="price">${label}<p class="price">${esc(fmtMoney(head.price, head.currency))}</p><p class="where">${where}</p>${typical}
    <details><summary>${esc(t('see_prices'))}</summary><ul class="obs">${list}</ul></details>
    <div class="actions">${add ? `<a class="btn small" href="${esc(add)}" target="_blank" rel="noopener noreferrer nofollow">${esc(t('add_price'))}</a>` : ''}${all ? `<a class="link" href="${esc(all)}" target="_blank" rel="noopener noreferrer nofollow">${esc(t('all_prices_short'))}</a>` : ''}
    ${locBtn}</div>
    <p class="fine" id="locMsg">${userLoc ? '' : esc(t('loc_note')) + ' '}${esc(t('prices_credit'))}</p></section>`;
}

function brandFieldHTML() {
  return `<form id="brandForm" class="field" novalidate style="margin-top:16px"><label for="brand">${esc(t('brand'))}</label>
    <div class="row"><input id="brand" type="text" autocomplete="off" placeholder="${esc(t('brand_ph'))}">
    <button class="btn primary" type="submit">${esc(t('check_brand'))}</button></div></form>`;
}
function bindBrandForm() {
  const f = $('#brandForm'); if (!f) return;
  f.addEventListener('submit', (e) => { e.preventDefault(); const v = $('#brand').value.trim(); if (v) location.hash = '#/b/' + encodeURIComponent(v); });
}

async function result(code, tok) {
  setBack();
  shell(`<div id="prod" class="stack"><p class="muted" role="status">${esc(t('loading'))}</p></div><div id="below"></div>${footHTML(code)}`);
  bindFoot();
  let stopR = null;
  cleanup = () => { if (stopR) stopR(); };
  let pr; // product
  try {
    pr = cache.product.get(code);
    if (!pr) {
      const r = await api('/api/product/' + encodeURIComponent(code));
      if (tok !== routeTok) return;
      if (r.status === 400) { $('#prod').innerHTML = `<h1 class="page">${esc(t('bad_barcode'))}</h1>`; return; }
      if (!r.ok || !r.data) throw new Error('up');
      pr = r.data;
      if (pr.found) cache.product.set(code, pr);
    }
  } catch {
    if (tok !== routeTok) return;
    $('#prod').innerHTML = `<p role="alert">${esc(t('upstream'))}</p><button class="btn primary" id="again" type="button">${esc(t('retry'))}</button>`;
    $('#again').addEventListener('click', route);
    return;
  }
  if (tok !== routeTok) return;
  if (!pr.found) {
    $('#prod').innerHTML = `<h1 class="page">${esc(t('unknown_product'))}</h1>
      <p class="mono muted" style="font-size:13px">${esc(code)}</p>
      <div class="actions"><a class="btn primary" href="#/" id="bi">${esc(t('brand_instead'))}</a></div>
      <p><a href="https://world.openfoodfacts.org/cgi/product.pl?type=search_or_add&code=${encodeURIComponent(code)}" target="_blank" rel="noopener noreferrer nofollow" class="muted" style="display:inline-flex;min-height:44px;align-items:center">${esc(t('add_off'))}</a></p>`;
    return;
  }
  const brandName = (pr.brands && pr.brands.length ? pr.brands.join(', ') : '');
  const img = typeof pr.image === 'string' && /^https:\/\/images\.openfoodfacts\.org\//.test(pr.image) ? pr.image : null;
  $('#prod').innerHTML = `<div class="product">${img ? `<img src="${esc(img)}" alt="" width="72" height="72" loading="lazy">` : ''}
    <div><h1 class="name">${esc(pr.name || code)}</h1>
    <p class="meta">${[pr.quantity, brandName].filter(Boolean).map(esc).join(' · ')}</p></div></div>`;
  const im = $('.product img'); if (im) im.addEventListener('error', () => im.remove());
  const below = $('#below');
  below.innerHTML = `${priceCardHTML(null, 'loading')}<div id="ethics"></div>`;
  let prices = null;
  const paintPrice = () => {
    if (tok !== routeTok) return;
    const el = $('#price'); if (!el) return;
    const w = document.createElement('div'); w.innerHTML = priceCardHTML(prices, 'ready'); el.replaceWith(w.firstElementChild);
    const lb = $('#useLoc');
    if (lb) lb.addEventListener('click', () => {
      if (!navigator.geolocation) { $('#locMsg').textContent = t('loc_denied'); return; }
      lb.disabled = true;
      navigator.geolocation.getCurrentPosition(
        (pos) => { userLoc = { lat: pos.coords.latitude, lon: pos.coords.longitude }; paintPrice(); },
        () => { lb.disabled = false; const m = $('#locMsg'); if (m) m.textContent = t('loc_denied'); },
        { maximumAge: 600000, timeout: 15000 });
    });
  };
  // research (in parallel)
  if (pr.research_brand) {
    stopR = runResearch({ brand: pr.research_brand, hint: pr.owner_hint }, tok);
  } else {
    $('#ethics').outerHTML = `<section class="sect" id="ethics"><h2 class="kicker">${esc(t('no_brand'))}</h2><p class="note">${esc(t('no_brand_sub'))}</p>${brandFieldHTML()}</section>`;
    bindBrandForm();
  }
  try {
    prices = cache.prices.get(code);
    if (!prices) {
      const r = await api('/api/prices/' + encodeURIComponent(code));
      prices = r.ok ? r.data : null;
      if (prices) cache.prices.set(code, prices);
    }
  } catch { prices = null; }
  paintPrice();
}

/* ---------- brand ---------- */
function brandScreen(brand, tok) {
  setBack();
  shell(`<div id="ethics"></div>${footHTML(brand)}`);
  bindFoot();
  const stop = runResearch({ brand, hint: null, title: brand }, tok);
  cleanup = stop;
}

/* ---------- area ---------- */
function areaScreen(idStr) {
  const id = Number(idStr);
  const rec = currentRecord;
  const res = rec && rec.result;
  if (!res || !AREA_IDS.includes(id)) { location.replace('#/'); return; }
  const a = (res.areas || []).find((x) => Number(x.id) === id) || { id, level: 'not_enough', why: '', evidence: [] };
  const ev = a.evidence || [];
  const lvl = levelOf(a.level);
  const items = ev.map((e) => {
    const stl = String(e.status || '');
    const u = safeUrl(e.source);
    let host = '';
    if (u) { try { host = new URL(u).hostname.replace(/^www\./, ''); } catch {} }
    const st = stl ? (t('st_' + stl) === 'st_' + stl ? stl : t('st_' + stl)) : '';
    const meta = [e.tier ? t('tier', { t: e.tier }) : '', e.date || '', e.scope || '', e.ongoing ? t('ongoing') : ''].filter(Boolean).map(esc).join(' · ');
    const title = e.source_title || host || t('source');
    return `<li class="ev"><p class="evmeta">${st ? `<strong class="st st-${esc(stl)}">${esc(st)}</strong>` : ''}${meta ? ` ${meta}` : ''}</p>
      <p class="claim">${esc(e.claim)}</p>
      ${e.company_response ? `<p class="resp">${esc(t('company_response'))}: ${esc(e.company_response)}</p>` : ''}
      ${u ? `<a class="src" href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${esc(title)}${ICON.ext}</a>` : ''}</li>`;
  }).join('');
  const empty = !ev.length ? `<p class="note">${esc(lvl === 'not_enough' ? t('not_enough_txt') : t('nothing_found'))}</p>` : '';
  shell(`<a class="back" href="${esc(lastResultHash)}">${ICON.back}${esc(t('back'))}</a>
    <p class="kicker" style="margin-top:12px">${esc(t('area_' + id))}</p>
    <div class="verdict">${glyph(lvl, 44)}<h1>${esc(t('lvl_' + lvl))}</h1></div>
    ${a.why ? `<p class="why">${esc(a.why)}</p>` : ''}
    ${items ? `<ul class="evs">${items}</ul>` : empty}
    <p class="fine">${esc(t('disclaimer'))}</p>${footHTML(res.brand || '')}`);
  bindFoot();
}

/* ---------- about ---------- */
function about() {
  const lv = LEVELS.map((l) => `<li>${lvlHTML(l)}<p>${esc(t('lvl_d_' + l))}</p></li>`).join('');
  shell(`<div class="about"><a class="back" href="#/">${ICON.back}${esc(t('back'))}</a>
    <h1>${esc(t('about_title'))}</h1>
    <h2>${esc(t('about_steps_h'))}</h2>
    <ol>${[1, 2, 3, 4, 5].map((i) => `<li>${esc(t('about_s' + i))}</li>`).join('')}</ol>
    <h2>${esc(t('about_levels_h'))}</h2><ul class="lv">${lv}</ul>
    <h2>${esc(t('about_not_h'))}</h2><ul class="plain">${[1, 2, 3].map((i) => `<li>${esc(t('about_n' + i))}</li>`).join('')}</ul>
    <p style="margin-top:16px"><a href="/api/prompt" target="_blank" rel="noopener noreferrer" style="display:inline-flex;min-height:44px;align-items:center">${esc(t('about_prompt'))}</a></p>
    <h2>${esc(t('about_credits_h'))}</h2><p class="muted" style="margin-top:8px">${esc(t('about_credits'))}</p>
    <p class="fine" id="meth"></p></div>${footHTML('')}`);
  bindFoot();
  if (config.prompt_version) $('#meth').textContent = t('method', { v: config.method || '', p: config.prompt_version });
}

/* ---------- boot ---------- */
(async () => {
  try {
    const r = await api('/api/config');
    if (r.ok && r.data) config = { ...config, ...r.data };
  } catch (e) { if (e && e.message === 'unauthorized') return; }
  route();
})();
