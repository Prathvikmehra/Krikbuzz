/*
 * Hand-written Krikbuzz Live Service Worker providing offline scorecard caching and wicket push alerts.
 * Generated into server/public/sw.js by scripts/build-sw.mjs with BUILD_ID and PRECACHE assets injected.
 */
const BUILD_ID = '__BUILD_ID__';
const PRECACHE_ASSETS = __PRECACHE_ASSETS__;
const PRECACHE_NAME = `krikbuzz-precache-${BUILD_ID}`;
const RUNTIME_NAME = `krikbuzz-runtime-${BUILD_ID}`;
const RUNTIME_MAX_ENTRIES = 30;

// __SW_ROUTING_HELPERS__

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(PRECACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== PRECACHE_NAME && k !== RUNTIME_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function handleNavigate(request) {
  try {
    const res = await fetchWithTimeout(request, 3000);
    if (res && res.ok) {
      return res;
    }
  } catch {
    // Fall through to app shell fallback.
  }
  const cache = await caches.open(PRECACHE_NAME);
  const shell = (await cache.match('/index.html')) || (await cache.match('/'));
  return shell || Response.error();
}

async function handleCacheFirst(request) {
  const cache = await caches.open(PRECACHE_NAME);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }
  const res = await fetch(request);
  if (res && res.ok) {
    await cache.put(request, res.clone());
  }
  return res;
}

async function handleApiNetworkFirst(request) {
  const cache = await caches.open(RUNTIME_NAME);
  try {
    const res = await fetchWithTimeout(request, 4000);
    if (res && res.ok) {
      const headers = new Headers(res.headers);
      headers.set('x-sw-cached-at', new Date().toISOString());
      const wrapped = new Response(res.clone().body, {
        status: res.status,
        statusText: res.statusText,
        headers
      });
      await cache.delete(request);
      await cache.put(request, wrapped);
      const keys = await cache.keys();
      while (keys.length > RUNTIME_MAX_ENTRIES) {
        const oldest = keys.shift();
        if (oldest) await cache.delete(oldest);
      }
    }
    return res;
  } catch {
    const cached = await cache.match(request);
    if (!cached) {
      return new Response(
        JSON.stringify({
          error: { code: 'OFFLINE', message: 'Offline and no cached scorecard available' }
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const headers = new Headers(cached.headers);
    headers.set('x-sw-cache', 'hit');
    if (!headers.get('x-sw-cached-at')) {
      headers.set('x-sw-cached-at', new Date().toISOString());
    }
    return new Response(cached.body, {
      status: cached.status,
      statusText: cached.statusText,
      headers
    });
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!shouldIntercept(req, self.location.origin)) {
    return;
  }

  const strategy = strategyFor(req.url, req.mode);
  const reqPath = new URL(req.url).pathname;
  if (strategy === 'navigate-app-shell') {
    event.respondWith(handleNavigate(req));
  } else if (strategy === 'cache-first' || PRECACHE_ASSETS.includes(reqPath)) {
    event.respondWith(handleCacheFirst(req));
  } else if (strategy === 'api-network-first') {
    event.respondWith(handleApiNetworkFirst(req));
  }
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Wicket!',
    body: 'A wicket just fell in the match.',
    url: '/#/match/demo',
    tag: 'wicket-demo'
  };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = { ...payload, ...parsed };
      }
    } catch {
      const txt = event.data.text();
      if (txt) payload.body = txt;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title || 'Wicket!', {
      body: payload.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: payload.tag || 'wicket-demo',
      renotify: false,
      data: { url: payload.url || '/#/match/demo' }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification.data && event.notification.data.url) || '/#/match/demo';

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            if ('navigate' in client && typeof client.navigate === 'function') {
              return client.navigate(targetUrl).then((c) => (c ? c.focus() : undefined));
            }
            return client.focus();
          }
        }
        return self.clients.openWindow(targetUrl);
      })
  );
});
