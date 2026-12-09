// Service worker: app shell + self-hosted d3 + last quotes/names offline fallback.
// Prices always prefer network (Network-First); only HTTP 2xx responses are cached.
const CACHE = 'khm-shell-v2';
const PRECACHE = ['/', '/vendor/d3.min.js', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'];
const OFFLINE_DATA = new Set(['/api/quotes', '/data/names.json', '/data/themes.json', '/data/alerts.json', '/data/marks.json']);

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(PRECACHE.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const isNav = url.pathname === '/' || url.pathname === '/index.html' || /^\/s\/[0-9A-Z]{6}$/.test(url.pathname);
  const isAsset = url.pathname === '/vendor/d3.min.js' || url.pathname.startsWith('/fonts/') || url.pathname.startsWith('/icon') || url.pathname === '/manifest.webmanifest' || url.pathname === '/apple-touch-icon.png';
  const isOfflineData = OFFLINE_DATA.has(url.pathname) && !url.search;
  if (!isNav && !isAsset && !isOfflineData) return;
  const key = isNav ? '/' : url.pathname;
  e.respondWith(
    fetch(e.request).then(res => {
      if (res && res.ok && res.status === 200) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then(c => c.put(key, copy)).catch(() => {}));
      }
      return res;
    }).catch(() => caches.match(key))
  );
});
