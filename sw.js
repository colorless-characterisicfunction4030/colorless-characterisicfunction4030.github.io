const CACHE_NAME = 'ledger-pwa-v5';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './drive-config.js',
  './sync-helpers.js',
  './drive-sync.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-192-maskable.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png'
];

function isInboxRequest(url) {
  return url.pathname.endsWith('/inbox.json');
}

function isGoogleRequest(url) {
  const host = url.hostname || '';
  return (
    host === 'accounts.google.com' ||
    host === 'apis.google.com' ||
    host === 'www.googleapis.com' ||
    host === 'content.googleapis.com' ||
    host === 'docs.google.com' ||
    host.endsWith('.google.com') ||
    host.endsWith('.googleapis.com') ||
    host.endsWith('.gstatic.com') ||
    host.endsWith('.googleusercontent.com')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Same-origin only; never cache Google auth, Drive API, or Picker scripts.
  if (url.origin !== self.location.origin || isGoogleRequest(url)) return;

  if (isInboxRequest(url)) {
    event.respondWith(
      fetch(request, { cache: 'no-store' }).catch(() => Response.error())
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const fetching = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached || caches.match('./index.html'));

      return cached || fetching;
    })
  );
});
