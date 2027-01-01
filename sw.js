const SHELL_CACHE = 'sgs-shell-v4';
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

  // Card images: Cache-First on demand (never competes with background bulk downloads)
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

  // App shell: Network-First with offline fallback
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
let cancelPrecache = false;

async function notifyClients(msg) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true });
  for (const c of clients) c.postMessage(msg);
}

async function fetchWithTimeout(url, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function reportCount() {
  const cache = await caches.open(CARDS_CACHE);
  const keys = await cache.keys();
  await notifyClients({ type: 'CACHE_PROGRESS', done: keys.length, total: TOTAL_CARDS, running: precaching });
}

async function precacheAllCards() {
  if (precaching) return;
  precaching = true;
  cancelPrecache = false;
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
    await notifyClients({ type: 'CACHE_PROGRESS', done, total: TOTAL_CARDS, running: true });

    // Low concurrency (2) + 8s timeout per image so it never stalls or starves active draws
    const BATCH = 2;
    for (let i = 0; i < missing.length; i += BATCH) {
      if (cancelPrecache) break;
      const slice = missing.slice(i, i + BATCH);
      await Promise.all(
        slice.map(async (u) => {
          try {
            const res = await fetchWithTimeout(u, 8000);
            if (res && res.ok) {
              await cache.put(u, res);
              done++;
            }
          } catch (e) {}
        })
      );
      await notifyClients({ type: 'CACHE_PROGRESS', done, total: TOTAL_CARDS, running: !cancelPrecache });
    }
  } finally {
    precaching = false;
    await reportCount();
  }
}

self.addEventListener('message', (event) => {
  const type = event.data && event.data.type;
  if (type === 'CHECK_CACHE') {
    event.waitUntil(reportCount());
  } else if (type === 'PRECACHE_CARDS') {
    event.waitUntil(precacheAllCards());
  } else if (type === 'STOP_PRECACHE') {
    cancelPrecache = true;
  }
});
