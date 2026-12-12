// Product identity (Open Food Facts) and reported prices (Open Prices).
import { cacheGet, cacheSet } from './db.js';
import { fetchJson, clip } from './util.js';

const DAY = 86400000;
const FIELDS = 'code,product_name,product_name_en,product_name_pt,brands,brand_owner,quantity,image_front_small_url,categories_tags';

export function validBarcode(code) {
  return typeof code === 'string' && /^\d{8,14}$/.test(code);
}

export async function getProduct(ctx, code) {
  const key = `off:${code}`;
  // Found products are kept a week; "not found" only a day, so new entries show up.
  const hit = cacheGet(ctx.db, key, 7 * DAY);
  if (hit && (hit.found || Date.now() - hit.at < DAY)) return hit;
  return fetchProduct(ctx, code, key);
}

async function fetchProduct(ctx, code, key) {
  let data;
  try {
    data = await fetchJson(
      `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=${FIELDS}`,
      { headers: { 'User-Agent': ctx.userAgent }, fetchImpl: ctx.fetch }
    );
  } catch (err) {
    if (err.status !== 404) throw err;
    data = { status: 0 };
  }
  let out;
  if (data.status !== 1 || !data.product) {
    out = { found: false, code, at: Date.now() };
  } else {
    const p = data.product;
    const brands = String(p.brands || '').split(',').map((b) => b.trim()).filter(Boolean).slice(0, 6);
    out = {
      found: true,
      code,
      name: clip(p.product_name || p.product_name_en || p.product_name_pt || '', 160),
      brands: brands.map((b) => clip(b, 80)),
      brand_owner: clip(p.brand_owner || '', 120) || null,
      quantity: clip(p.quantity || '', 40) || null,
      image: typeof p.image_front_small_url === 'string' && p.image_front_small_url.startsWith('https://images.openfoodfacts.org/')
        ? p.image_front_small_url : null,
      source_url: `https://world.openfoodfacts.org/product/${code}`,
      at: Date.now(),
    };
  }
  cacheSet(ctx.db, key, out);
  return out;
}

export async function getPrices(ctx, code) {
  const key = `prices:${code}`;
  const hit = cacheGet(ctx.db, key, 6 * 3600000);
  if (hit) return hit;
  const base = `https://prices.openfoodfacts.org/api/v1/prices?product_code=${code}&order_by=-date&size=100`;
  const items = [];
  let total = 0;
  for (let page = 1; page <= 2; page++) {
    const data = await fetchJson(`${base}&page=${page}`, { headers: { 'User-Agent': ctx.userAgent }, fetchImpl: ctx.fetch });
    total = Number(data.total) || 0;
    items.push(...(data.items || []));
    if (page >= (Number(data.pages) || 1)) break;
  }
  const observations = items
    .filter((it) => typeof it.price === 'number' && it.price > 0 && typeof it.currency === 'string' && it.date)
    .map((it) => {
      const loc = it.location || {};
      return {
        id: it.id,
        price: it.price,
        currency: it.currency,
        date: String(it.date).slice(0, 10),
        discounted: !!it.price_is_discounted,
        store: clip(loc.osm_name || loc.osm_brand || '', 80) || null,
        city: clip(loc.osm_address_city || '', 60) || null,
        country: loc.osm_address_country_code || null,
        lat: typeof loc.osm_lat === 'number' ? loc.osm_lat : null,
        lon: typeof loc.osm_lon === 'number' ? loc.osm_lon : null,
        url: `https://prices.openfoodfacts.org/prices/${it.id}`,
      };
    });
  const out = {
    code,
    total,
    loaded: observations.length,
    observations,
    product_url: `https://prices.openfoodfacts.org/products/${code}`,
    add_url: `https://prices.openfoodfacts.org/prices/add/single?code=${code}`,
    at: Date.now(),
  };
  cacheSet(ctx.db, key, out);
  return out;
}
