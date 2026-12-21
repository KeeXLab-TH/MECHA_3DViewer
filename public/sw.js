const CACHE_NAME = 'initial-3d-viewer-pwa-v1';
const APP_SHELL = [
  '/',
  '/manifest.webmanifest',
  '/favicon.png',
  '/apple-touch-icon.png',
  '/logo-mark.png',
  '/logo-full.png',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Never intercept cross-origin requests (Firebase Auth, Firestore, Google APIs, etc.)
  if (url.origin !== self.location.origin) return;

  // Never cache dynamic manifests or API routes
  if (url.pathname.startsWith('/api/') || url.pathname === '/models/manifest.json') {
    return;
  }

  // Hashed Vite assets & pre-baked .s3dz models: Cache-first for instant app speed
  if (url.pathname.startsWith('/assets/') || url.pathname.endsWith('.s3dz')) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((resp) => {
            if (resp && resp.status === 200) {
              const clone = resp.clone();
              caches.open(CACHE_NAME).then((c) => c.put(request, clone)).catch(() => {});
            }
            return resp;
          })
      )
    );
    return;
  }

  // App shell / navigation: Network-first with offline fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put('/', clone)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match('/') || caches.match(request))
    );
  }
});
