import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitise } from '../lib/research.js';

const item = (over = {}) => ({ claim: 'A regulator fined the company.', status: 'finding', tier: 'A', date: '2024', ongoing: false, scope: 'parent-wide', source: 'https://example.org/a', source_title: 'A', ...over });
const raw = (areas, extra = {}) => ({ brand: 'X', brand_owner: 'X Co', areas, summary: 'Summary text.', ...extra });

test('free-text note and summary are hidden when any item in play lost its source', async () => {
  const urls = new Set(['https://example.org/a']);
  const out = await sanitise({}, raw([
    { id: 4, searches: ['q'], why: 'Mentions a fine and a second case.', evidence: [item(), item({ source: 'https://example.org/invented' })] },
    { id: 6, searches: ['q'], why: 'One sourced item.', evidence: [item()] },
  ]), { urls });
  const a4 = out.areas.find((a) => a.id === 4), a6 = out.areas.find((a) => a.id === 6);
  assert.equal(a4.evidence.length, 1);
  assert.equal(a4.why, '');
  assert.equal(a6.why, 'One sourced item.');
  assert.equal(out.summary, '');
  assert.equal('unsourced' in a4, false);
});

test('note is hidden when an area has no evidence at all', async () => {
  const out = await sanitise({}, raw([{ id: 1, searches: ['q'], why: 'The company was accused of things.', evidence: [] }]), { urls: new Set() });
  assert.equal(out.areas[0].why, '');
  assert.equal(out.areas[0].level, 'none_found');
  assert.equal(out.summary, 'Summary text.');
});

test('source checks never fetch private or local addresses', async () => {
  const asked = [];
  const ctx = { lookup: async () => [{ address: '93.184.216.34', family: 4 }], fetch: async (u) => { asked.push(u); return { status: 200, body: null }; } };
  const bad = ['http://localhost/x', 'http://127.0.0.1/x', 'http://10.0.0.5/x', 'http://intranet/x', 'http://box.ts.net/x', 'https://example.org:8443/x', 'http://[::1]/x'];
  const out = await sanitise(ctx, raw([{ id: 4, searches: ['q'], why: '', evidence: [item(), ...bad.slice(0, 3).map((source) => item({ source }))] },
    { id: 5, searches: ['q'], why: '', evidence: bad.slice(3).map((source) => item({ source })) }]), { urls: null });
  assert.deepEqual(asked, ['https://example.org/a']);
  assert.equal(out.areas.find((a) => a.id === 4).evidence.length, 1);
  assert.equal(out.areas.find((a) => a.id === 5).evidence.length, 0);
});

test('source checks skip public names that resolve to private addresses', async () => {
  const asked = [];
  const lookup = async (h) => [{ address: h === 'sneaky.example' ? '172.17.0.1' : h === 'six.example' ? '::ffff:10.0.0.1' : '93.184.216.34', family: 4 }];
  const ctx = { lookup, fetch: async (u) => { asked.push(u); return { status: 200, body: null }; } };
  const out = await sanitise(ctx, raw([{ id: 4, searches: ['q'], why: '', evidence: [item(), item({ source: 'https://sneaky.example/x' }), item({ source: 'https://six.example/x' })] }]), { urls: null });
  assert.deepEqual(asked, ['https://example.org/a']);
  assert.equal(out.areas.find((a) => a.id === 4).evidence.length, 1);
});
