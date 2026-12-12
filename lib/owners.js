// Starter brand → owner list (seed/owners.json). A hint only; research re-checks ownership.
import { readFileSync } from 'node:fs';
import { normBrand } from './util.js';

const seed = JSON.parse(readFileSync(new URL('../seed/owners.json', import.meta.url), 'utf8'));
const byBrand = new Map();
for (const o of seed.owners || []) {
  for (const b of o.brands || []) {
    const n = normBrand(b);
    if (n && !byBrand.has(n)) byBrand.set(n, { name: o.name, country: o.country || null });
  }
}

export function seedOwnerForBrand(brand) {
  const hit = byBrand.get(normBrand(brand));
  return hit ? { ...hit } : null;
}

export function pickResearchBrand(brands, brand_owner) {
  const list = (brands || []).filter(Boolean);
  for (const b of list) {
    const o = seedOwnerForBrand(b);
    if (o) return { brand: b, ownerHint: o.name };
  }
  return { brand: list[0] ?? brand_owner ?? null, ownerHint: brand_owner || null };
}
