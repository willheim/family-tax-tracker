// Service worker: keeps the app shell for offline use and shows push reminders.
const CACHE = 'ftt-v1.0.1';
const SHELL = ['/', '/index.html', '/styles.css', '/app.js', '/outbox.js', '/manifest.webmanifest',
  '/icons/family.svg', '/icons/favicon.svg', '/icons/icon-192.png', '/icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) {
    // Receipt images: keep a copy once viewed, so they open offline.
    if (/^\/api\/expenses\/\d+\/file$/.test(url.pathname)) {
      e.respondWith(caches.open(CACHE + '-files').then(async (c) => {
        const hit = await c.match(e.request);
        if (hit) return hit;
        const r = await fetch(e.request);
        if (r.ok) c.put(e.request, r.clone());
        return r;
      }));
    }
    return;
  }
  // App files: network first (so updates arrive), cache when offline.
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('/index.html'))));
});
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { d = { title: 'Family Tax Tracker', body: e.data?.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Family Tax Tracker', {
    body: d.body, icon: '/icons/icon-192.png', badge: '/icons/favicon-32.png', data: { url: d.url || '/' }, tag: 'odometer'
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    for (const c of cs) { if ('focus' in c) { c.navigate(url); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
