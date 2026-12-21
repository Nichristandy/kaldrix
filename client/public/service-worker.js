/*
 * Kaldrix service worker: caches the application SHELL only (HTML, JS, CSS,
 * icons). It never touches /api/* or /health, so authenticated data, covers and
 * comic pages are never stored by the service worker.
 *
 * The two markers below are replaced at build time by client/pwa-plugin.js.
 */
const VERSION = /*VERSION*/ 'dev';
const PRECACHE = /*PRECACHE*/ [];
const CACHE = `kaldrix-shell-${VERSION}`;
const SHELL = '/';
const OFFLINE = '/offline.html';

self.addEventListener('install', (event) => {
  // No skipWaiting here: the page decides when to switch (see "Update" banner).
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll([SHELL, OFFLINE, '/manifest.webmanifest', '/icons/icon-192.png', ...PRECACHE])));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('kaldrix-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

/** Static, public build output that is safe to keep in the shared cache. */
function isShellAsset(url) {
  return url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')
    || url.pathname === '/manifest.webmanifest' || url.pathname === OFFLINE;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Private data: leave it entirely to the network and the browser.
  if (url.pathname.startsWith('/api/') || url.pathname === '/health' || request.headers.has('range')) return;

  if (request.mode === 'navigate') {
    // Network first so a deploy is picked up at once; the cached shell only when offline.
    event.respondWith(
      fetch(request).catch(async () => (await caches.match(SHELL)) ?? (await caches.match(OFFLINE)) ?? Response.error()),
    );
    return;
  }

  if (!isShellAsset(url)) return;
  event.respondWith(
    caches.match(request).then(async (hit) => {
      if (hit) return hit;
      const response = await fetch(request);
      // Only real files: a missing asset must never be cached (or served) as the HTML shell.
      const type = response.headers.get('content-type') ?? '';
      if (response.ok && response.type === 'basic' && !type.includes('text/html')) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy));
      }
      return response;
    }),
  );
});
