// Keeps the page and its logo, so the installed app opens (and says so) when the Mac is asleep.
const CACHE = 'uprack';
const KEPT = ['/', '/icon.svg'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(KEPT)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const { origin, pathname } = new URL(e.request.url);
  if (origin !== location.origin || !KEPT.includes(pathname)) return;
  e.respondWith(fetch(e.request, { signal: AbortSignal.timeout(4000) }).then((res) => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(pathname, copy))); }
    return res;
  }).catch(() => caches.match(pathname)));
});
