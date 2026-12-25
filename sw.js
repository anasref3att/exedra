// exedra: keeps the shell so the app opens when the phone has no signal, and
// never caches the relay, so the room and the memory are always the live ones.
const CACHE = 'exedra-shell-v1';
const SHELL = [
  '/manifest.webmanifest',
  '/icon-180.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-512-maskable.png',
  '/favicon.ico',
  '/logo.svg',
  '/offline'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network first, always: what the phone shows is what the relay served a moment
// ago. The cache is only the answer when the network gives none.
function fresh(req, fallbackTo) {
  return fetch(req)
    .then((res) => {
      if (res && res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    })
    .catch(() => caches.match(req).then((hit) => hit || (fallbackTo ? caches.match(fallbackTo) : undefined)));
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // the relay is never cached: a stale room or a stale memory is worse than none
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/mcp') || url.pathname === '/keys') return;
  // stylesheets and scripts at the root (phone.css, sw.js) are fetched by the
  // browser, versioned; the worker never answers them from its cache, so a
  // deploy is seen on the next load
  if (/^\/[^/]+\.(css|js)$/.test(url.pathname)) return;
  // the icons and the manifest never change
  if (/\.(png|ico|svg|webmanifest)$/.test(url.pathname)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
    return;
  }
  // the shell: pages, scripts and styles, network first with the last copy kept
  if (req.mode === 'navigate') {
    e.respondWith(fresh(req, '/offline'));
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(fresh(req));
  }
});
