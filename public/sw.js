// Service worker: makes Scanner installable and lets the app shell open offline.
// Never caches the API (prices, research, login) or anything from other sites.
const VERSION = 'scanner-v1';
const SHELL = ['/', '/app.js', '/i18n.js', '/styles.css', '/manifest.webmanifest', '/icon.svg',
  '/fonts/inter-latin-wght-normal.woff2', '/fonts/inter-latin-ext-wght-normal.woff2'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // Best effort: one missing file must not block installing.
    await Promise.all(SHELL.map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'no-cache' });
        if (res.ok && !res.redirected) await cache.put(url, res);
      } catch {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

const longLived = (path) => path.startsWith('/fonts/') || path.startsWith('/icons/') || path.startsWith('/vendor/');

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/healthz' || url.pathname === '/sw.js') return;

  // Fonts, icons, libraries: cache first, they never change under the same name.
  if (longLived(url.pathname)) {
    event.respondWith((async () => {
      const hit = await caches.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) (await caches.open(VERSION)).put(req, res.clone());
      return res;
    })());
    return;
  }

  // Pages and app code: network first so updates show at once; cache only when offline.
  event.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && !res.redirected && res.type === 'basic') {
        (await caches.open(VERSION)).put(req.mode === 'navigate' && url.pathname === '/' ? '/' : req, res.clone());
      }
      return res;
    } catch (err) {
      const hit = (await caches.match(req)) || (req.mode === 'navigate' ? await caches.match('/') : null);
      if (hit) return hit;
      throw err;
    }
  })());
});
