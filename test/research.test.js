import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../lib/db.js';
import { sanitise, extractJson, resolveKey, startResearch, getResearch, recoverStale } from '../lib/research.js';
import { seedOwnerForBrand, pickResearchBrand } from '../lib/owners.js';
import { fakeLlm, demoRecord } from './dev-server.js';

const ctxWith = (over = {}) => ({ db: openDb(':memory:'), fetch: async () => new Response('', { status: 200 }), userAgent: 't', jobs: new Map(), lookup: async () => [{ address: '93.184.216.34', family: 4 }], ...over });
const item = (over = {}) => ({ claim: 'A regulator found X.', status: 'finding', tier: 'A', ongoing: true, source: 'https://example.org/a', ...over });
const rawWith = (evidence, extra = {}) => ({ brand: 'B', areas: [{ id: 1, searches: ['q'], evidence, level: 'high' }], ...extra });

test('owners: seed lookup and research brand pick', () => {
  assert.equal(seedOwnerForBrand('nutella').name, 'Ferrero Group');
  assert.equal(seedOwnerForBrand('No Such Brand'), null);
  assert.deepEqual(pickResearchBrand(['Foo', 'Kinder'], 'X'), { brand: 'Kinder', ownerHint: 'Ferrero Group' });
  assert.deepEqual(pickResearchBrand(['Foo', 'Bar'], 'Foo Corp'), { brand: 'Foo', ownerHint: 'Foo Corp' });
  assert.deepEqual(pickResearchBrand(['Foo'], ''), { brand: 'Foo', ownerHint: null });
});

test('extractJson: prose, fences and stray braces', () => {
  const obj = { areas: [{ id: 1 }], brand: 'x' };
  assert.deepEqual(extractJson(JSON.stringify(obj)), obj);
  assert.deepEqual(extractJson('Sure {not json} here:\n```json\n' + JSON.stringify(obj) + '\n```\nHope that helps {ok}.'), obj);
  assert.equal(extractJson('{"brand":"no areas"}'), null);
  assert.equal(extractJson('nothing here'), null);
  assert.equal(extractJson(null), null);
});

test('sanitiser: drops unsafe items, ignores model level, fills areas', async () => {
  const urls = new Set(['https://www.example.org/a/', 'https://example.org/ok']);
  const raw = rawWith([
    item(),
    item({ source: undefined }),
    item({ source: 'javascript:alert(1)' }),
    item({ source: 'https://other.example.com/x' }),
    item({ tier: 'Lead' }),
    item({ status: 'rumour' }),
    item({ claim: '' }),
  ], { ownership_source: 'https://nope.example/x', ownership_verified: true, brand_owner: 'O',
    certifications: [{ name: 'C1', source: 'https://example.org/ok' }, { name: 'C2', source: 'https://bad.example/c' }] });
  const r = await sanitise(ctxWith(), raw, { urls });
  assert.equal(r.areas.length, 6);
  assert.deepEqual(r.areas.map((a) => a.id), [1, 2, 3, 4, 5, 6]);
  assert.equal(r.areas[0].evidence.length, 1);
  assert.equal(r.areas[0].level, 'high');
  assert.equal(r.dropped, 7);
  assert.equal(r.ownership_source, null);
  assert.equal(r.ownership_verified, false);
  assert.deepEqual(r.certifications.map((c) => c.name), ['C1']);
  assert.equal(r.areas[1].level, 'not_enough');
  assert.equal(r.areas[1].key, 'political');
});

test('sanitiser: model level is ignored, ongoing strict, clipping, max 4', async () => {
  const urls = new Set(['https://example.org/a']);
  const long = 'x'.repeat(1000);
  const raw = { areas: [
    { id: 1, searches: [], level: 'none_found', evidence: [item({ ongoing: 'true', claim: long })] },
    { id: 2, searches: ['q'], evidence: Array.from({ length: 6 }, () => item({ status: 'allegation', tier: 'C' })) },
  ], summary: long, brand_owner: long };
  const r = await sanitise(ctxWith(), raw, { urls });
  assert.equal(r.areas[0].level, 'concern');
  assert.equal(r.areas[0].evidence[0].ongoing, false);
  assert.equal(r.areas[0].evidence[0].claim.length, 400);
  assert.equal(r.summary.length, 500);
  assert.equal(r.brand_owner.length, 160);
  assert.equal(r.areas[1].evidence.length, 4);
  assert.equal(r.dropped, 2);
});

test('sanitiser: verifies by HTTP when the provider gives no URL list', async () => {
  const seen = [];
  const fetch = async (u) => {
    seen.push(u);
    if (u.includes('blocked')) return new Response('', { status: 403 });
    if (u.includes('gone')) return new Response('', { status: 404 });
    if (u.includes('down')) throw new Error('ECONNREFUSED');
    return new Response('', { status: 200 });
  };
  const raw = rawWith([item({ source: 'https://a.example/ok' }), item({ source: 'https://a.example/blocked' }),
    item({ source: 'https://a.example/gone' }), item({ source: 'https://a.example/down' })]);
  const r = await sanitise(ctxWith({ fetch }), raw, { urls: null });
  assert.deepEqual(r.areas[0].evidence.map((e) => e.source), ['https://a.example/ok', 'https://a.example/blocked']);
  assert.equal(r.dropped, 2);
  assert.equal(seen.length, 4);
});

test('resolveKey: alias, seed and provisional keys', () => {
  const ctx = ctxWith();
  assert.equal(resolveKey(ctx, 'Nutella'), 'o:ferrero-group');
  assert.equal(ctx.db.prepare('SELECT source FROM alias WHERE brand_norm = ?').get('nutella').source, 'seed');
  assert.equal(resolveKey(ctx, 'Zorblax Snacks'), 'b:zorblax-snacks');
  assert.match(resolveKey(ctx, '日本'), /^b:x-[0-9a-f]{16}$/);
});

test('provisional brand resolves to owner: moved_to and alias', async () => {
  const ctx = ctxWith({ llm: fakeLlm(5) });
  const rec = startResearch(ctx, { brand: 'Zorblax Snacks', market: 'BR' });
  assert.equal(rec.status, 'running');
  assert.equal(rec.key, 'b:zorblax-snacks');
  assert.equal(startResearch(ctx, { brand: 'Zorblax Snacks' }).status, 'running');
  await ctx.jobs.get('b:zorblax-snacks');
  const done = getResearch(ctx, 'b:zorblax-snacks');
  assert.equal(done.status, 'done');
  assert.equal(done.key, 'o:acme-demo-holdings-fictional');
  assert.deepEqual(done.result.areas.map((a) => a.level), ['high', 'concern', 'some', 'none_found', 'none_found', 'not_enough']);
  assert.ok(done.result.areas.flatMap((a) => a.evidence).every((e) => e.claim.startsWith('[Demo data]')));
  assert.equal(resolveKey(ctx, 'zorblax snacks'), 'o:acme-demo-holdings-fictional');
  // Cached: no new run, no extra usage.
  const again = startResearch(ctx, { brand: 'Zorblax Snacks' });
  assert.equal(again.status, 'done');
  assert.equal(ctx.db.prepare('SELECT research_runs FROM usage').get().research_runs, 1);
});

test('errors are stored as short messages; stale runs recovered', async () => {
  const ctx = ctxWith({ llm: { configured: true, provider: 'x', model: 'm', research: async () => ({ text: 'no json', urls: new Set() }) } });
  startResearch(ctx, { brand: 'Foo' });
  await ctx.jobs.get('b:foo');
  const rec = getResearch(ctx, 'b:foo');
  assert.equal(rec.status, 'error');
  assert.ok(rec.error.length <= 200);
  ctx.db.prepare("INSERT INTO research (key, status) VALUES ('b:bar', 'running')").run();
  recoverStale(ctx);
  assert.equal(getResearch(ctx, 'b:bar').error, 'interrupted by restart');
});

test('unavailable without LLM, limit when daily budget is used', () => {
  const ctx = ctxWith({ llm: { configured: false, provider: 'none' } });
  assert.equal(startResearch(ctx, { brand: 'Foo' }).status, 'unavailable');
  assert.equal(getResearch(ctx, 'b:foo'), null);
  const ctx2 = ctxWith({ llm: fakeLlm(5), maxPerDay: 1 });
  assert.equal(startResearch(ctx2, { brand: 'One' }).status, 'running');
  assert.equal(startResearch(ctx2, { brand: 'Two' }).status, 'limit');
});

test('demo record has every claim marked as demo data', () => {
  const r = demoRecord('X');
  assert.ok(r.areas.flatMap((a) => a.evidence).every((e) => e.claim.startsWith('[Demo data]')));
});

test('gemini adapter: request shape, thought parts skipped, errors surfaced', async () => {
  const { makeLlm } = await import('../lib/llm.js');
  let seen;
  const ok = async (url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'hidden', thought: true }, { text: '{"a":' }, { text: '1}' }] } }] }), { status: 200 });
  };
  const llm = makeLlm({ GEMINI_API_KEY: 'k' }, ok);
  assert.equal(llm.provider, 'gemini');
  const out = await llm.research({ system: 'S', user: 'U' });
  assert.equal(out.text, '{"a":1}');
  assert.equal(out.urls, null);
  assert.match(seen.url, /models\/gemini-3\.8-flash:generateContent$/);
  assert.equal(seen.init.headers['x-goog-api-key'], 'k');
  assert.deepEqual(seen.body.tools, [{ google_search: {} }]);
  assert.equal(seen.body.systemInstruction.parts[0].text, 'S');
  const bad = makeLlm({ GEMINI_API_KEY: 'k' }, async () => new Response(JSON.stringify({ error: { message: 'quota' } }), { status: 429 }));
  await assert.rejects(bad.research({ system: 'S', user: 'U' }), /429: quota/);
  const blocked = makeLlm({ GEMINI_API_KEY: 'k' }, async () => new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), { status: 200 }));
  await assert.rejects(blocked.research({ system: 'S', user: 'U' }), /SAFETY/);
});
