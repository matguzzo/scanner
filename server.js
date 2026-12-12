// Scanner preview server: plain node:http, password-protected, JSON API + static files.
import http from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve, sep, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDb } from './lib/db.js';
import { makeLlm } from './lib/llm.js';
import { validBarcode, getProduct, getPrices } from './lib/off.js';
import { pickResearchBrand, seedOwnerForBrand } from './lib/owners.js';
import { startResearch, getResearch, recoverStale } from './lib/research.js';
import { PROMPT_VERSION, SYSTEM_PROMPT } from './lib/prompt.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const SESSION_MS = 30 * 86400000;
const LOGIN_WINDOW_MS = 10 * 60000;
const MAX_FAILS = 10;
const BODY_LIMIT = 10 * 1024;

const SECURITY_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), geolocation=(self), microphone=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https://images.openfoodfacts.org data: blob:; " +
    "media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8',
};
// login.js and i18n.js are needed by the login page itself; the manifest, icons and
// service worker must load without a session so the app can be installed.
const OPEN_PATHS = new Set(['/login.html', '/login.js', '/i18n.js', '/styles.css', '/icon.svg', '/manifest.webmanifest', '/sw.js', '/api/login', '/healthz']);

const sha256 = (s) => createHash('sha256').update(s).digest();

export function createApp(env = {}, { fetchImpl = globalThis.fetch, llm, publicDir } = {}) {
  const password = env.PREVIEW_PASSWORD || '';
  if (!password && env.ALLOW_OPEN !== '1') {
    throw new Error('PREVIEW_PASSWORD is not set. Refusing to start an open server (set ALLOW_OPEN=1 to override for local use).');
  }
  const pub = resolve(publicDir || join(ROOT, 'public'));
  const db = openDb(env.DATA_DIR || './data');
  const ctx = {
    db, fetch: fetchImpl, llm: llm || makeLlm(env, fetchImpl),
    userAgent: env.OFF_USER_AGENT || 'ScannerPreview/0.1 (private test app)',
    maxPerDay: Number(env.MAX_RESEARCH_PER_DAY || 40), ttlDays: Number(env.RESEARCH_TTL_DAYS || 30),
    jobs: new Map(),
  };
  recoverStale(ctx);

  const sessionKey = sha256(password + '|scanner-session');
  const sign = (exp) => createHmac('sha256', sessionKey).update(String(exp)).digest('hex');
  const fails = new Map(); // ip → timestamps of failed logins

  function authed(req) {
    if (!password) return true;
    const m = /(?:^|;\s*)sp=([^;]+)/.exec(req.headers.cookie || '');
    if (!m) return false;
    const [exp, mac] = decodeURIComponent(m[1]).split('.');
    if (!/^\d+$/.test(exp || '') || Number(exp) < Date.now() || !mac) return false;
    const a = Buffer.from(mac), b = Buffer.from(sign(exp));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';
  const isHttps = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';

  function cookie(req, value, maxAgeS) {
    return `sp=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeS}${isHttps(req) ? '; Secure' : ''}`;
  }

  function recentFails(ip) {
    const now = Date.now();
    const list = (fails.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
    if (list.length) fails.set(ip, list); else fails.delete(ip);
    return list;
  }

  async function login(req, res) {
    if (!password) return json(res, 200, { ok: true });
    const ip = clientIp(req);
    if (recentFails(ip).length >= MAX_FAILS) return json(res, 429, { error: 'rate_limited' });
    const body = await readJson(req);
    const given = typeof body?.password === 'string' ? body.password : '';
    if (!timingSafeEqual(sha256(given), sha256(password))) {
      fails.set(ip, [...recentFails(ip), Date.now()]);
      return json(res, 401, { error: 'wrong_password' });
    }
    fails.delete(ip);
    const exp = Date.now() + SESSION_MS;
    return json(res, 200, { ok: true }, { 'Set-Cookie': cookie(req, `${exp}.${sign(exp)}`, SESSION_MS / 1000) });
  }

  async function product(res, code) {
    if (!validBarcode(code)) return json(res, 400, { error: 'bad_barcode' });
    let p;
    try { p = await getProduct(ctx, code); } catch { return json(res, 502, { error: 'upstream' }); }
    if (!p.found) return json(res, 200, { found: false, code });
    const { at, ...out } = p;
    const pick = pickResearchBrand(p.brands, p.brand_owner);
    const seed = pick.brand ? seedOwnerForBrand(pick.brand) : null;
    out.research_brand = pick.brand;
    out.owner_hint = seed || (pick.ownerHint ? { name: pick.ownerHint, country: null } : null);
    return json(res, 200, out);
  }

  async function prices(res, code) {
    if (!validBarcode(code)) return json(res, 400, { error: 'bad_barcode' });
    try {
      const { at, ...out } = await getPrices(ctx, code);
      return json(res, 200, out);
    } catch { return json(res, 502, { error: 'upstream' }); }
  }

  async function research(req, res) {
    const body = await readJson(req);
    const brand = typeof body?.brand === 'string' ? body.brand.trim() : '';
    const market = typeof body?.market === 'string' ? body.market.trim() : '';
    if (!brand || brand.length > 80 || market.length > 60) return json(res, 400, { error: 'bad_brand' });
    return json(res, 200, startResearch(ctx, { brand, market: market || null }));
  }

  async function api(req, res, path) {
    const m = req.method;
    if (path === '/api/login' && m === 'POST') return login(req, res);
    if (path === '/api/logout' && m === 'POST') return json(res, 200, { ok: true }, { 'Set-Cookie': cookie(req, '', 0) });
    if (path === '/api/config' && m === 'GET') {
      return json(res, 200, {
        method: 'v0.1', prompt_version: PROMPT_VERSION, contact_email: env.CONTACT_EMAIL || null,
        research_available: !!ctx.llm.configured, provider: ctx.llm.provider,
      });
    }
    if (path === '/api/prompt' && m === 'GET') return send(res, 200, SYSTEM_PROMPT, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
    if (path === '/api/research' && m === 'POST') return research(req, res);
    let r;
    if (m === 'GET' && (r = /^\/api\/product\/([^/]+)$/.exec(path))) return product(res, r[1]);
    if (m === 'GET' && (r = /^\/api\/prices\/([^/]+)$/.exec(path))) return prices(res, r[1]);
    if (m === 'GET' && (r = /^\/api\/research\/([^/]+)$/.exec(path))) {
      const key = r[1];
      if (!/^[ob]:[a-z0-9-]{1,80}$/.test(key)) return json(res, 404, { error: 'not_found' });
      const rec = getResearch(ctx, key);
      return rec ? json(res, 200, rec) : json(res, 404, { error: 'not_found' });
    }
    return json(res, 404, { error: 'not_found' });
  }

  async function serveFile(req, res, file, status = 200) {
    const ext = extname(file).toLowerCase();
    const body = await readFile(file);
    const rel = file.slice(pub.length).split(sep).join('/');
    const cache = ['.html', '.js', '.css'].includes(ext) && !rel.startsWith('/vendor/') ? 'no-cache'
      : rel.startsWith('/fonts/') || rel.startsWith('/vendor/') ? 'public, max-age=31536000, immutable'
      : 'public, max-age=3600';
    return send(res, status, req.method === 'HEAD' ? null : body, {
      'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': cache,
    });
  }

  async function fileFor(path) {
    if (path.includes('\0')) return null;
    const file = resolve(pub, '.' + path);
    if (file !== pub && !file.startsWith(pub + sep)) return null;
    try { return (await stat(file)).isFile() ? file : null; } catch { return null; }
  }

  async function page(req, res, path, ok) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method' });
    if (!ok) {
      const f = (OPEN_PATHS.has(path) || path.startsWith('/fonts/') || path.startsWith('/icons/')) && await fileFor(path);
      if (f) return serveFile(req, res, f);
      return serveSpecial(req, res, 'login.html');
    }
    const f = await fileFor(path);
    if (f) return serveFile(req, res, f);
    if (/\.[a-z0-9]{1,12}$/i.test(path)) return json(res, 404, { error: 'not_found' }); // missing asset, not an app route
    return serveSpecial(req, res, 'index.html');
  }

  async function serveSpecial(req, res, name) {
    const f = await fileFor('/' + name);
    if (f) return serveFile(req, res, f);
    return send(res, 200, `<!doctype html><title>Scanner</title><p>${name} is missing.</p>`, { 'Content-Type': 'text/html; charset=utf-8' });
  }

  const server = http.createServer(async (req, res) => {
    try {
      let path;
      try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return json(res, 400, { error: 'bad_path' }); }
      if (path === '/healthz') return json(res, 200, { ok: true });
      const ok = authed(req);
      if (path.startsWith('/api/')) {
        if (!ok && path !== '/api/login') return json(res, 401, { error: 'auth' });
        return await api(req, res, path);
      }
      return await page(req, res, path, ok);
    } catch (err) {
      if (err?.status === 413) return json(res, 413, { error: 'too_large' });
      if (err?.status === 400) return json(res, 400, { error: 'bad_json' });
      console.error('request failed:', err?.message || err);
      if (!res.headersSent) json(res, 500, { error: 'server' });
    }
  });
  server.on('close', () => { try { db.close(); } catch { /* already closed */ } });
  return { server, ctx };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body ?? undefined);
}

function json(res, status, obj, headers = {}) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
}

function readJson(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > BODY_LIMIT) return reject(Object.assign(new Error('too large'), { status: 413 }));
      chunks.push(c);
    });
    req.on('end', () => {
      if (size > BODY_LIMIT) return;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolveBody({});
      try { resolveBody(JSON.parse(text)); } catch { reject(Object.assign(new Error('bad json'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const env = process.env;
  const { server, ctx } = createApp(env);
  const port = Number(env.PORT || 8080);
  server.listen(port, () => console.log(`Scanner listening on :${port} (research: ${ctx.llm.provider})`));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
