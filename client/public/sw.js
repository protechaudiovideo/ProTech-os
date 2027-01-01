// ProTech OS service worker: shows pushed notifications and opens the right page when tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'ProTech OS', body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'ProTech OS';
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body: data.body || '',
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: data.id,
        data: { url: data.url || '/notifications', id: data.id },
      }),
      typeof data.badge === 'number' && self.navigator.setAppBadge ? self.navigator.setAppBadge(data.badge).catch(() => {}) : null,
    ]),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if (w.url.startsWith(self.location.origin)) {
          w.navigate(url);
          return w.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});

// Keep exact, content-hashed lazy imports available across deployments. Do
// not intercept documents, APIs, uploads, navigations or push interactions.
const pageCache = 'protech-pages-v1-';
const pageAsset = /^\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/;
const pending = new Map();

async function preparePages(build) {
  const key = pageCache + build;
  const url = '/assets/pages-' + build + '.gz';
  if (await caches.match(url, { cacheName: key })) return;
  const response = await fetch(url, { redirect: 'error', referrerPolicy: 'no-referrer' });
  if (!response.ok) return;
  const bytes = await response.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  if (Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') !== build) return;
  const stream = new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
  const files = await new Response(stream).json();
  const cache = await caches.open(key);
  for (const [path, code] of Object.entries(files)) {
    if (!pageAsset.test(path) || typeof code !== 'string') continue;
    await cache.put(path, new Response(code, {
      headers: { 'Content-Type': path.endsWith('.css') ? 'text/css' : 'text/javascript' },
    }));
  }
  // A partial write must be retried, never treated as a complete backup.
  await cache.put(url, new Response('ready'));
  const older = (await caches.keys()).filter(k => k.startsWith(pageCache) && k !== key);
  await Promise.all(older.slice(0, -2).map(k => caches.delete(k)));
}

self.addEventListener('message', event => {
  const { type, build } = event.data || {};
  if (type !== 'prepare-pages' || typeof build !== 'string' || !/^[a-f0-9]{64}$/.test(build)) return;
  if (!pending.has(build)) {
    pending.set(build, preparePages(build).catch(() => {}).finally(() => pending.delete(build)));
  }
  event.waitUntil(pending.get(build));
});

async function loadPageAsset(request) {
  let response;
  try {
    response = await fetch(request);
    if (![404, 410, 502, 503, 504].includes(response.status)) return response;
  } catch { /* Try the exact asset when the network dropped. */ }
  try {
    // A deployment can land while the signed-in tab is still warming up.
    if (pending.size) await Promise.race([
      Promise.all(pending.values()), new Promise(resolve => setTimeout(resolve, 2000)),
    ]);
    for (const key of (await caches.keys()).reverse()) {
      if (!key.startsWith(pageCache)) continue;
      const backup = await caches.match(request, { cacheName: key });
      if (backup) return backup;
    }
  } catch { /* Private browsing or restricted storage. */ }
  return response || Response.error();
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || !['script', 'style'].includes(req.destination)) return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin && !url.search && pageAsset.test(url.pathname)) {
    event.respondWith(loadPageAsset(req));
  }
});
