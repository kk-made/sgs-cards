const SHELL_CACHE = 'sgs-shell-v3';
const CARDS_CACHE = 'sgs-cards-v1';
const TOTAL_CARDS = 167;

const SHELL_URLS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_URLS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== SHELL_CACHE && k !== CARDS_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Card images: Cache-First (0ms instant load once cached!)
  if (/\/cards\/\d+\.jpg$/i.test(url.pathname)) {
    event.respondWith(
      caches.open(CARDS_CACHE).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          });
        })
      )
    );
    return;
  }

  // App shell (HTML/manifest/icons): Network-First with offline fallback
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(req, clone));
        }
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('./index.html')))
  );
});

let precaching = false;

async function notifyClients(msg) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true });
  for (const c of clients) c.postMessage(msg);
}

async function precacheAllCards() {
  if (precaching) return;
  precaching = true;
  try {
    const cache = await caches.open(CARDS_CACHE);
    const allUrls = [];
    for (let i = 1; i <= TOTAL_CARDS; i++) {
      allUrls.push('./cards/' + String(i).padStart(3, '0') + '.jpg');
    }

    const existing = await cache.keys();
    const cachedSet = new Set(existing.map((r) => new URL(r.url).pathname));
    const missing = allUrls.filter((u) => !cachedSet.has(new URL(u, self.location.href).pathname));

    let done = TOTAL_CARDS - missing.length;
    await notifyClients({ type: 'CACHE_PROGRESS', done, total: TOTAL_CARDS });

    const BATCH = 6;
    for (let i = 0; i < missing.length; i += BATCH) {
      const slice = missing.slice(i, i + BATCH);
      await Promise.all(
        slice.map(async (u) => {
          try {
            const res = await fetch(u);
            if (res && res.ok) {
              await cache.put(u, res);
              done++;
            }
          } catch (e) {}
        })
      );
      await notifyClients({ type: 'CACHE_PROGRESS', done, total: TOTAL_CARDS });
    }
  } finally {
    precaching = false;
  }
}

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'PRECACHE_CARDS') {
    event.waitUntil(precacheAllCards());
  }
});
