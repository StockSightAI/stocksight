// StockSight service worker. Two jobs:
//  1. The offline screen: page loads go to the network as usual and fall back to /offline.html when there's
//     no connection. Nothing else is cached, so a new release reaches everyone on their next load.
//  2. Push notifications (sent by api/_push.js): show them, and open the right page when one is tapped.
const CACHE = 'ss-offline-v1';
const OFFLINE = '/offline.html';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll([OFFLINE, '/icon-192.png'])));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  // The offline page's logo comes from the saved copy, so it shows without a connection
  if (new URL(e.request.url).pathname === '/icon-192.png') { e.respondWith(caches.match('/icon-192.png').then(r => r || fetch(e.request))); return; }
  if (e.request.mode !== 'navigate') return;   // scripts, data and other images go straight to the network
  e.respondWith((async () => {
    try {
      return (await e.preloadResponse) || await fetch(e.request);
    } catch {
      return (await caches.match(OFFLINE)) || Response.error();
    }
  })());
});

self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'StockSight', {
    body: m.body || '', icon: '/icon-192.png', badge: '/icon-192.png',
    tag: m.tag || 'stocksight', renotify: true, data: { url: m.url || '/' },
  }));
});

// A tap opens the page it's about, in a StockSight window that's already open if there is one
self.addEventListener('notificationclick', e => {
  e.notification.close();
  let url = '/';
  try { const u = new URL(e.notification.data?.url || '/', self.location.origin); if (u.origin === self.location.origin) url = u.href; } catch {}
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find(w => new URL(w.url).origin === self.location.origin);
    if (win) { await win.focus(); return win.navigate(url).catch(() => self.clients.openWindow(url)); }
    return self.clients.openWindow(url);
  })());
});
