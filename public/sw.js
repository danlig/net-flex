const CACHE_NAME = 'net-flex-shell-v14';

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/detached-player.html',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/css/app.css?v=1.3.3',
  '/js/api.js',
  '/js/auth-sync.js',
  '/js/crypto-vault.js',
  '/js/client-store.js',
  '/js/ext-bridge.js',
  '/js/plugin-schema.js',
  '/js/sanitize.js',
  '/js/player.js',
  '/js/app.js?v=1.3.3',
  '/js/providers/provider-interface.js',
  '/js/providers/plugin-hosts.js',
  '/js/providers/plugin-provider.js',
  '/js/providers/extractors/unpacker.js',
  '/vendor/hls.min.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/extension/') || url.pathname.startsWith('/ws/')) return;

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        if (event.request.mode === 'navigate') {
          return caches.match('/index.html');
        }
        return Response.error();
      })
  );
});
