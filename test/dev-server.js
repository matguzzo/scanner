// Offline dev server: fake upstream APIs and a fake research model, so the UI can be tried
// without internet or API keys. Password: demo. All research output is fictional demo data.
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createApp } from '../server.js';

export const NUTELLA = {
  code: '3017620422003',
  product: {
    brands: 'Ferrero, Nutella', categories_tags: ['en:spreads'], code: '3017620422003',
    image_front_small_url: 'https://images.openfoodfacts.org/images/products/301/762/042/2003/front_en.879.200.jpg',
    product_name: 'Nutella', product_name_en: 'Nutella', quantity: '400 g e',
  },
  status: 1, status_verbose: 'product found',
};

export const ACME = {
  code: '7891000000001',
  product: { brands: 'Acme Demo Foods', categories_tags: ['en:snacks'], code: '7891000000001', product_name: 'Acme Crunch 200 g', quantity: '200 g' },
  status: 1, status_verbose: 'product found',
};

const loc = (name, city, lat, lon) => ({
  osm_name: name, osm_brand: name, osm_address_city: city, osm_address_country: 'France',
  osm_address_country_code: 'FR', osm_lat: lat, osm_lon: lon,
});
export const NUTELLA_PRICES = {
  items: [
    [4.05, '2026-11-05', false, loc('Carrefour City', 'Nancy', 48.6911293, 6.1838202)],
    [3.89, '2026-10-28', false, loc('Monoprix', 'Paris', 48.8566, 2.3522)],
    [3.49, '2026-10-12', true, loc('Leclerc', 'Lyon', 45.764, 4.8357)],
    [4.19, '2026-09-30', false, loc('Franprix', 'Paris', 48.8606, 2.3376)],
    [3.95, '2026-09-02', false, loc('Intermarché', 'Toulouse', 43.6047, 1.4442)],
    [3.79, '2026-08-15', false, loc('Auchan', 'Lille', 50.6292, 3.0573)],
    [4.25, '2026-06-21', false, loc('Casino', 'Marseille', 43.2965, 5.3698)],
    [3.99, '2026-03-08', false, loc('Super U', 'Rennes', 48.1173, -1.6778)],
  ].map(([price, date, disc, location], i) => ({
    id: 360319 - i * 17, price, currency: 'EUR', date, price_is_discounted: disc, product_code: '3017620422003', location,
  })),
  page: 1, pages: 1, size: 100, total: 8,
};

const jsonRes = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export async function fakeFetch(url) {
  const u = new URL(url);
  if (u.hostname === 'world.openfoodfacts.org') {
    const code = (u.pathname.match(/\/product\/(\d+)\.json$/) || [])[1];
    if (code === NUTELLA.code) return jsonRes(200, NUTELLA);
    if (code === ACME.code) return jsonRes(200, ACME);
    return jsonRes(404, { status: 0 });
  }
  if (u.hostname === 'prices.openfoodfacts.org') {
    const code = u.searchParams.get('product_code');
    if (code === NUTELLA.code) return jsonRes(200, NUTELLA_PRICES);
    return jsonRes(200, { items: [], page: 1, pages: 0, size: 100, total: 0 });
  }
  if (u.hostname === 'example.org') return new Response('ok', { status: 200 });
  return new Response('not found', { status: 404 });
}

const D = 'https://example.org/demo/';
const ev = (claim, status, tier, ongoing, path) => ({
  claim: `[Demo data] ${claim}`, status, tier, date: '2025', ongoing, scope: 'parent-wide',
  source: D + path, source_title: 'Demo source (example.org)', company_response: null,
});

export function demoRecord(brand) {
  return {
    brand, brand_owner: 'Acme Demo Holdings (fictional)', owner_country: 'XX', ownership_verified: true,
    ownership_source: D + 'ownership', ownership_note: '[Demo data] Fictional owner used for offline testing.', local_operator: null,
    areas: [
      { id: 1, searches: ['demo search 1'], why: '[Demo data] A fictional official finding of ongoing harm.',
        evidence: [ev('A fictional regulator found an ongoing practice.', 'finding', 'A', true, 'conflict-finding')] },
      { id: 2, searches: ['demo search 2'], why: '[Demo data] A fictional named investigation.',
        evidence: [ev('A fictional NGO investigation reported donations.', 'allegation', 'B', false, 'political-report')] },
      { id: 3, searches: ['demo search 3'], why: '[Demo data] A fictional news report.',
        evidence: [ev('A fictional news report described a supplier issue.', 'allegation', 'C', false, 'materials-news')] },
      { id: 4, searches: ['demo search 4a', 'demo search 4b'], why: '[Demo data] Nothing adverse found; one fictional certification.',
        evidence: [ev('A fictional audit certified one site.', 'positive', 'C', false, 'labour-cert')] },
      { id: 5, searches: ['demo search 5'], why: '[Demo data] Nothing found.', evidence: [] },
      { id: 6, searches: [], why: '[Demo data] Not searched.', evidence: [] },
    ],
    certifications: [{ name: '[Demo data] Fictional Fair Label', scope: 'one product line', source: D + 'cert' }],
    summary: '[Demo data] This is a fictional record for testing the interface. It describes no real company.',
  };
}

export function fakeLlm(delayMs = 4000) {
  return {
    provider: 'fake', configured: true, model: 'fake-demo',
    async research({ user }) {
      await new Promise((r) => setTimeout(r, delayMs));
      const brand = (user.match(/^brand: (.*)$/m) || [])[1] || 'Unknown';
      const rec = demoRecord(brand);
      const urls = new Set([rec.ownership_source, rec.certifications[0].source,
        ...rec.areas.flatMap((a) => a.evidence.map((e) => e.source))]);
      return { model: 'fake-demo', urls, text: 'Here is the record:\n```json\n' + JSON.stringify(rec, null, 2) + '\n```\nDone.' };
    },
  };
}

if (!process.env.NODE_TEST_CONTEXT && process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 8099);
  const { server } = createApp(
    { PREVIEW_PASSWORD: 'demo', DATA_DIR: ':memory:', CONTACT_EMAIL: 'demo@example.org' },
    { fetchImpl: fakeFetch, llm: fakeLlm() }
  );
  server.listen(port, () => console.log(`Dev server (offline fakes, password "demo") on http://localhost:${port}`));
}
