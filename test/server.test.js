import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';
import { fakeFetch, fakeLlm } from './dev-server.js';

let dir, pub, app, base, cookie;

async function start(env, opts = {}) {
  const a = createApp({ DATA_DIR: ':memory:', ...env }, { fetchImpl: fakeFetch, llm: fakeLlm(5), publicDir: pub, ...opts });
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  return { ...a, base: `http://127.0.0.1:${a.server.address().port}` };
}
const req = (path, opts = {}) => fetch(base + path, { ...opts, headers: { ...(cookie ? { cookie } : {}), ...opts.headers } });
const post = (path, body, headers = {}) => req(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'scanner-test-'));
  pub = join(dir, 'public');
  mkdirSync(join(pub, 'fonts'), { recursive: true });
  writeFileSync(join(pub, 'index.html'), '<p>APP</p>');
  writeFileSync(join(pub, 'login.html'), '<p>LOGIN</p>');
  writeFileSync(join(pub, 'styles.css'), 'body{}');
  writeFileSync(join(pub, 'app.js'), 'export {}');
  writeFileSync(join(pub, 'fonts', 'f.woff2'), 'x');
  mkdirSync(join(pub, 'icons'), { recursive: true });
  writeFileSync(join(pub, 'icons', 'i.png'), 'png');
  writeFileSync(join(pub, 'sw.js'), '// sw');
  writeFileSync(join(pub, 'manifest.webmanifest'), '{}');
  writeFileSync(join(dir, 'secret.txt'), 'TOP SECRET');
  app = await start({ PREVIEW_PASSWORD: 'pw' });
  base = app.base;
});
after(() => { app.server.close(); rmSync(dir, { recursive: true, force: true }); });

test('refuses to start without a password unless ALLOW_OPEN=1', () => {
  assert.throws(() => createApp({ DATA_DIR: ':memory:' }), /PREVIEW_PASSWORD/);
  const open = createApp({ DATA_DIR: ':memory:', ALLOW_OPEN: '1' }, { llm: fakeLlm(5) });
  open.server.close();
});

test('healthz and security headers without auth', async () => {
  const r = await req('/healthz');
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});

test('unauthenticated: API 401, pages get the login page, open assets served', async () => {
  const r = await req('/api/config');
  assert.equal(r.status, 401);
  assert.deepEqual(await r.json(), { error: 'auth' });
  const p = await req('/');
  assert.equal(p.status, 200);
  assert.equal(await p.text(), '<p>LOGIN</p>');
  assert.equal(await (await req('/app.js')).text(), '<p>LOGIN</p>');
  assert.equal(await (await req('/styles.css')).text(), 'body{}');
  assert.match((await req('/fonts/f.woff2')).headers.get('cache-control'), /immutable/);
});

test('login: wrong password, then cookie', async () => {
  const bad = await post('/api/login', { password: 'nope' }, { 'x-forwarded-for': '10.0.0.1' });
  assert.equal(bad.status, 401);
  assert.deepEqual(await bad.json(), { error: 'wrong_password' });
  const ok = await post('/api/login', { password: 'pw' }, { 'x-forwarded-proto': 'https' });
  assert.equal(ok.status, 200);
  const set = ok.headers.get('set-cookie');
  assert.match(set, /^sp=\d+\.[0-9a-f]{64};/);
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Lax/);
  assert.match(set, /Secure/);
  assert.match(set, /Max-Age=2592000/);
  cookie = set.split(';')[0];
  const cfg = await (await req('/api/config')).json();
  assert.equal(cfg.research_available, true);
  assert.equal(cfg.method, 'v0.1');
  const forged = await fetch(base + '/api/config', { headers: { cookie: cookie.replace(/.$/, (c) => (c === '0' ? '1' : '0')) } });
  assert.equal(forged.status, 401);
});

test('login rate limit: 10 failures per IP → 429', async () => {
  const h = { 'x-forwarded-for': '10.9.9.9, 1.1.1.1' };
  for (let i = 0; i < 10; i++) assert.equal((await post('/api/login', { password: 'x' }, h)).status, 401);
  const r = await post('/api/login', { password: 'pw' }, h);
  assert.equal(r.status, 429);
  assert.deepEqual(await r.json(), { error: 'rate_limited' });
  assert.equal((await post('/api/login', { password: 'pw' }, { 'x-forwarded-for': '10.9.9.8' })).status, 200);
});

test('product mapping, not found, bad barcode', async () => {
  const p = await (await req('/api/product/3017620422003')).json();
  assert.equal(p.found, true);
  assert.equal(p.name, 'Nutella');
  assert.deepEqual(p.brands, ['Ferrero', 'Nutella']);
  assert.equal(p.quantity, '400 g e');
  assert.match(p.image, /^https:\/\/images\.openfoodfacts\.org\//);
  assert.equal(p.research_brand, 'Ferrero');
  assert.deepEqual(p.owner_hint, { name: 'Ferrero Group', country: 'LU' });
  const acme = await (await req('/api/product/7891000000001')).json();
  assert.equal(acme.research_brand, 'Acme Demo Foods');
  assert.equal(acme.owner_hint, null);
  assert.deepEqual(await (await req('/api/product/12345678')).json(), { found: false, code: '12345678' });
  assert.equal((await req('/api/product/abc')).status, 400);
});

test('prices mapping and empty prices', async () => {
  const p = await (await req('/api/prices/3017620422003')).json();
  assert.equal(p.total, 8);
  assert.equal(p.observations.length, 8);
  const o = p.observations[0];
  assert.deepEqual([o.price, o.currency, o.city, o.country, o.store, o.date], [4.05, 'EUR', 'Nancy', 'FR', 'Carrefour City', '2026-11-05']);
  assert.equal(p.observations.filter((x) => x.discounted).length, 1);
  const e = await (await req('/api/prices/7891000000001')).json();
  assert.equal(e.total, 0);
  assert.deepEqual(e.observations, []);
  assert.equal((await req('/api/prices/1')).status, 400);
});

test('upstream failure → 502 without details', async () => {
  const a = await start({ PREVIEW_PASSWORD: 'pw' }, { fetchImpl: async () => { throw new Error('boom secret'); } });
  const login = await fetch(a.base + '/api/login', { method: 'POST', body: JSON.stringify({ password: 'pw' }) });
  const c = login.headers.get('set-cookie').split(';')[0];
  const r = await fetch(a.base + '/api/product/3017620422003', { headers: { cookie: c } });
  assert.equal(r.status, 502);
  assert.deepEqual(await r.json(), { error: 'upstream' });
  a.server.close();
});

test('research API: validation, run, fetch by key', async () => {
  assert.equal((await post('/api/research', { brand: '  ' })).status, 400);
  assert.equal((await post('/api/research', { brand: 'x'.repeat(81) })).status, 400);
  const rec = await (await post('/api/research', { brand: 'Kinder', market: 'FR' })).json();
  assert.equal(rec.key, 'o:ferrero-group');
  assert.equal(rec.status, 'running');
  await app.ctx.jobs.get(rec.key);
  const done = await (await req('/api/research/' + encodeURIComponent(rec.key))).json();
  assert.equal(done.status, 'done');
  assert.equal(done.result.areas.length, 6);
  assert.equal((await req('/api/research/o%3Anothing-here')).status, 404);
  assert.equal((await req('/api/research/x%3A..')).status, 404);
  assert.match(await (await req('/api/prompt')).text(), /HARD RULES/);
});

test('body over 10 KB rejected', async () => {
  const r = await post('/api/research', { brand: 'x', pad: 'y'.repeat(11000) });
  assert.equal(r.status, 413);
});

test('static: SPA fallback, cache headers, path traversal blocked', async () => {
  const s = await req('/some/route');
  assert.equal(await s.text(), '<p>APP</p>');
  assert.equal(s.headers.get('cache-control'), 'no-cache');
  assert.match((await req('/app.js')).headers.get('content-type'), /javascript/);
  for (const p of ['/..%2fsecret.txt', '/%2e%2e/secret.txt', '/..%5csecret.txt', '/fonts/..%2f..%2fsecret.txt']) {
    const body = await (await req(p)).text();
    assert.ok(!body.includes('TOP SECRET'), p);
  }
});

test('logout clears the cookie', async () => {
  const r = await post('/api/logout', {});
  assert.match(r.headers.get('set-cookie'), /^sp=; .*Max-Age=0/);
});

test('installable without a session: manifest, icons and service worker are open', async () => {
  const saved = cookie; cookie = null;
  try {
    const m = await req('/manifest.webmanifest');
    assert.equal(m.headers.get('content-type'), 'application/manifest+json');
    assert.equal(await m.text(), '{}');
    const i = await req('/icons/i.png');
    assert.equal(i.headers.get('content-type'), 'image/png');
    const w = await req('/sw.js');
    assert.equal(await w.text(), '// sw');
    assert.equal(w.headers.get('cache-control'), 'no-cache');
    assert.equal(await (await req('/app.js')).text(), '<p>LOGIN</p>');
  } finally { cookie = saved; }
});
