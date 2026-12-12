// Research service: one AI research record per owner, stored in SQLite.
// The sanitiser below is the safety layer: only evidence with a checked source URL survives.
import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { AREAS, deriveLevel } from './levels.js';
import { PROMPT_VERSION, SYSTEM_PROMPT, userPrompt } from './prompt.js';
import { seedOwnerForBrand } from './owners.js';
import { normBrand, slug, isHttpUrl, urlKey, clip } from './util.js';

const DAY = 86400000;
const STATUSES = new Set(['finding', 'proceeding', 'allegation', 'positive', 'context']);
const TIERS = new Set(['A', 'B', 'C']);
const MAX_VERIFY = 30;

const today = () => new Date().toISOString().slice(0, 10);
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

function keySlug(s) {
  // Brands in non-Latin scripts normalise to nothing; give them a stable hashed slug.
  return slug(s) || 'x-' + createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
}

function upsertAlias(db, brand, key, source) {
  db.prepare(
    'INSERT INTO alias (brand_norm, brand, research_key, source, updated_at) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(brand_norm) DO UPDATE SET brand = excluded.brand, research_key = excluded.research_key, ' +
    'source = excluded.source, updated_at = excluded.updated_at'
  ).run(normBrand(brand), brand, key, source, Date.now());
}

export function resolveKey(ctx, brand) {
  const n = normBrand(brand);
  const row = n && ctx.db.prepare('SELECT research_key FROM alias WHERE brand_norm = ?').get(n);
  if (row) return row.research_key;
  const owner = seedOwnerForBrand(brand);
  if (owner) {
    const key = 'o:' + keySlug(owner.name);
    upsertAlias(ctx.db, brand, key, 'seed');
    return key;
  }
  return 'b:' + keySlug(brand);
}

const getRow = (db, key) => db.prepare('SELECT * FROM research WHERE key = ?').get(key);

function followRow(db, key) {
  let row = getRow(db, key);
  for (let i = 0; row?.moved_to && i < 5; i++) row = getRow(db, row.moved_to) || row;
  return row || null;
}

function toRecord(row) {
  const rec = {
    key: row.key, status: row.status, brand: row.brand ?? null, owner_name: row.owner_name ?? null,
    started_at: iso(row.started_at), finished_at: iso(row.finished_at), model: row.model ?? null,
  };
  if (row.status === 'error') rec.error = row.error || 'Research failed.';
  if (row.status === 'done' && row.result_json) rec.result = JSON.parse(row.result_json);
  return rec;
}

export function getResearch(ctx, key) {
  const row = followRow(ctx.db, key);
  return row ? toRecord(row) : null;
}

export function recoverStale(ctx) {
  ctx.db.prepare("UPDATE research SET status = 'error', error = 'interrupted by restart', finished_at = ? WHERE status = 'running'")
    .run(Date.now());
}

export function startResearch(ctx, { brand, market }) {
  const ttlMs = (Number(ctx.ttlDays) || 30) * DAY;
  const maxPerDay = Number(ctx.maxPerDay ?? 40);
  let key = resolveKey(ctx, brand);
  const row = followRow(ctx.db, key);
  if (row) {
    key = row.key;
    if (row.status === 'running') return toRecord(row);
    if (row.status === 'done' && row.finished_at && Date.now() - row.finished_at < ttlMs) return toRecord(row);
  }
  const ownerName = row?.owner_name || seedOwnerForBrand(brand)?.name || null;
  const stub = (status) => ({ key, status, brand, owner_name: ownerName, started_at: null, finished_at: null, model: null });
  if (!ctx.llm?.configured) return stub('unavailable');
  const used = ctx.db.prepare('SELECT research_runs FROM usage WHERE day = ?').get(today())?.research_runs || 0;
  if (used >= maxPerDay) return stub('limit');

  ctx.db.prepare('INSERT INTO usage (day, research_runs) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET research_runs = research_runs + 1')
    .run(today());
  const now = Date.now();
  ctx.db.prepare(
    "INSERT INTO research (key, brand, owner_name, status, model, started_at) VALUES (?, ?, ?, 'running', ?, ?) " +
    "ON CONFLICT(key) DO UPDATE SET brand = excluded.brand, owner_name = excluded.owner_name, status = 'running', " +
    'error = NULL, model = excluded.model, moved_to = NULL, started_at = excluded.started_at, finished_at = NULL'
  ).run(key, brand, ownerName, ctx.llm.model || null, now);

  const job = runJob(ctx, key, { brand, market, ownerHint: ownerName }).catch((err) => {
    ctx.db.prepare("UPDATE research SET status = 'error', error = ?, finished_at = ? WHERE key = ?")
      .run(clip(err?.message || 'Research failed.', 200), Date.now(), key);
  });
  ctx.jobs?.set(key, job);
  job.finally(() => ctx.jobs?.get(key) === job && ctx.jobs.delete(key));
  return toRecord(getRow(ctx.db, key));
}

async function runJob(ctx, key, { brand, market, ownerHint }) {
  const out = await ctx.llm.research({ system: SYSTEM_PROMPT, user: userPrompt({ brand, ownerHint, market, date: today() }) });
  const raw = extractJson(out?.text);
  if (!raw) throw new Error('The model reply could not be read as a research record.');
  const result = await sanitise(ctx, raw, { urls: out.urls ?? null, brand });
  const model = out.model || ctx.llm.model || null;
  const now = Date.now();
  let finalKey = key;
  if (key.startsWith('b:') && result.ownership_verified && result.brand_owner) finalKey = 'o:' + keySlug(result.brand_owner);
  const started = getRow(ctx.db, key)?.started_at || now;
  ctx.db.prepare(
    "INSERT INTO research (key, brand, owner_name, status, result_json, error, model, moved_to, started_at, finished_at) " +
    "VALUES (?, ?, ?, 'done', ?, NULL, ?, NULL, ?, ?) ON CONFLICT(key) DO UPDATE SET brand = excluded.brand, " +
    "owner_name = excluded.owner_name, status = 'done', result_json = excluded.result_json, error = NULL, " +
    'model = excluded.model, moved_to = NULL, started_at = excluded.started_at, finished_at = excluded.finished_at'
  ).run(finalKey, brand, result.brand_owner || ownerHint || null, JSON.stringify(result), model, started, now);
  if (finalKey !== key) {
    ctx.db.prepare("UPDATE research SET status = 'done', moved_to = ?, finished_at = ? WHERE key = ?").run(finalKey, now, key);
    upsertAlias(ctx.db, brand, finalKey, 'ai');
  }
}

// Find the JSON object in a reply that may carry prose or a ```json fence around it.
export function extractJson(text) {
  if (typeof text !== 'string') return null;
  const starts = [], ends = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{' && starts.length < 60) starts.push(i);
    else if (text[i] === '}') ends.push(i);
  }
  const tailEnds = ends.reverse().slice(0, 20);
  for (const s of starts) {
    for (const e of tailEnds) {
      if (e <= s) break;
      try {
        const v = JSON.parse(text.slice(s, e + 1));
        if (v && typeof v === 'object' && Array.isArray(v.areas)) return v;
      } catch { /* try the next slice */ }
    }
  }
  return null;
}

// Only fetch ordinary public web addresses: the URLs come from a model, so never let
// one point this server at itself or at a private network.
function isPublicUrl(u) {
  try {
    const { hostname, port } = new URL(u);
    if (port || !hostname.includes('.') || /^[\d.]+$/.test(hostname) || hostname.includes(':')) return false;
    return !/(^|\.)(localhost|local|internal|lan|home|ts\.net)$/i.test(hostname);
  } catch { return false; }
}

// Refuse addresses inside the server's own networks (the box may host other services).
export function isPrivateIp(ip) {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
    return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v);
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

async function resolvesPublic(ctx, url) {
  try {
    const addrs = await (ctx.lookup || dnsLookup)(new URL(url).hostname, { all: true });
    return addrs.length > 0 && addrs.every((x) => !isPrivateIp(x.address));
  } catch { return false; }
}

async function verifyUrls(ctx, list) {
  const ok = new Set();
  const queue = list.filter(isPublicUrl).slice(0, MAX_VERIFY);
  const worker = async () => {
    while (queue.length) {
      const url = queue.shift();
      if (!(await resolvesPublic(ctx, url))) continue;
      try {
        const res = await ctx.fetch(url, {
          method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000),
          headers: { 'User-Agent': ctx.userAgent || 'ScannerPreview/0.1' },
        });
        try { await res.body?.cancel?.(); } catch { /* ignore */ }
        if (res.status < 400 || [401, 403, 405, 429].includes(res.status)) ok.add(url);
      } catch { /* network error: unverified */ }
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  return ok;
}

const str = (v, n) => (typeof v === 'string' || typeof v === 'number' ? clip(v, n) : '');
const strOrNull = (v, n) => str(v, n) || null;

export async function sanitise(ctx, raw, { urls = null, brand = '' } = {}) {
  raw = raw && typeof raw === 'object' ? raw : {};
  const rawAreas = Array.isArray(raw.areas) ? raw.areas.filter((a) => a && typeof a === 'object') : [];
  let dropped = 0;

  // Structural checks first; source checks after, so the URL budget goes to usable items.
  const areas = AREAS.map(({ id, key }, i) => {
    const a = rawAreas.find((x) => Number(x.id) === id)
      ?? (rawAreas[i] && !AREAS.some((ar) => ar.id === Number(rawAreas[i].id)) ? rawAreas[i] : {});
    const searches = Array.isArray(a.searches) ? a.searches.filter((s) => typeof s === 'string' && s.trim()) : [];
    const candidates = [];
    let bad = 0;
    for (const e of Array.isArray(a.evidence) ? a.evidence : []) {
      const ok = e && typeof e === 'object' && str(e.claim, 400) && STATUSES.has(e.status) && TIERS.has(e.tier) && isHttpUrl(e.source);
      if (!ok) { dropped++; bad++; continue; }
      candidates.push({
        claim: str(e.claim, 400), status: e.status, tier: e.tier, date: strOrNull(e.date, 20),
        ongoing: e.ongoing === true, scope: strOrNull(e.scope, 60), source: e.source,
        source_title: strOrNull(e.source_title, 160), company_response: strOrNull(e.company_response, 400),
      });
    }
    return { id, key, why: str(a.why, 500), searches_count: searches.length, candidates, bad };
  });
  const certCandidates = [];
  for (const c of Array.isArray(raw.certifications) ? raw.certifications : []) {
    if (c && typeof c === 'object' && str(c.name, 160) && isHttpUrl(c.source)) {
      certCandidates.push({ name: str(c.name, 160), scope: strOrNull(c.scope, 160), source: c.source });
    } else dropped++;
  }
  const ownershipSource = isHttpUrl(raw.ownership_source) ? raw.ownership_source : null;

  let isOk;
  if (urls instanceof Set) {
    const seen = new Set([...urls].map(urlKey).filter(Boolean));
    isOk = (u) => seen.has(urlKey(u));
  } else {
    const distinct = [...new Set([
      ...(ownershipSource ? [ownershipSource] : []),
      ...areas.flatMap((a) => a.candidates.slice(0, 6).map((e) => e.source)),
      ...certCandidates.map((c) => c.source),
    ])];
    const verified = await verifyUrls(ctx, distinct);
    isOk = (u) => verified.has(u);
  }

  const outAreas = areas.map(({ id, key, why, searches_count, candidates, bad }) => {
    const evidence = [];
    let unsourced = bad;
    for (const e of candidates) {
      if (!isOk(e.source)) { unsourced++; dropped++; } else if (evidence.length < 4) evidence.push(e); else dropped++;
    }
    // The model's free-text note may describe an item whose source failed the check,
    // so it is only shown when every item it could refer to survived.
    const note = evidence.length && !unsourced ? why : '';
    return { id, key, level: deriveLevel(evidence, searches_count), why: note, searches_count, evidence, unsourced };
  });
  const anyUnsourced = outAreas.some((a) => a.unsourced);
  for (const a of outAreas) delete a.unsourced;
  const certifications = certCandidates.filter((c) => isOk(c.source) || (dropped++, false));
  const ownSrc = ownershipSource && isOk(ownershipSource) ? ownershipSource : null;
  const brandOwner = str(raw.brand_owner, 160);

  return {
    brand: str(raw.brand, 160) || clip(brand, 160),
    brand_owner: brandOwner || null,
    owner_country: strOrNull(raw.owner_country, 60),
    ownership_verified: raw.ownership_verified === true && !!ownSrc && !!brandOwner,
    ownership_source: ownSrc,
    ownership_note: str(raw.ownership_note, 500),
    local_operator: strOrNull(raw.local_operator, 160),
    summary: anyUnsourced ? '' : str(raw.summary, 500),
    areas: outAreas,
    certifications,
    dropped,
    prompt_version: PROMPT_VERSION,
    researched_at: new Date().toISOString(),
  };
}
