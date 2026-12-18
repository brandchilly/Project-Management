// Alert pop-ups, loaded into the generated service worker (vite.config.ts, workbox.importScripts).
// push: an alert sent by the edge function send-push while BrandChilly may be closed.
// notificationclick: bring BrandChilly to the front on the alert's page (or open it there).

self.addEventListener('push', (event) => {
  let alert = {};
  try {
    alert = event.data ? event.data.json() : {};
  } catch (e) {
    // Not ours or not JSON: still show something, browsers require a pop-up for every push.
  }
  const icon = new URL('pwa-192x192.png', self.registration.scope).href;
  event.waitUntil(
    self.registration.showNotification(alert.title || 'BrandChilly', {
      body: alert.body || '',
      // Same tag as the pop-up the open app shows, so the alert appears once.
      tag: alert.id || undefined,
      icon,
      badge: icon,
      data: { link: alert.link || '/notifications' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) || '/notifications';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((w) => w.url.startsWith(self.registration.scope));
      if (open) {
        await open.focus();
        open.postMessage({ type: 'pms-open', link });
        return;
      }
      await self.clients.openWindow(self.registration.scope + '#' + link);
    })()
  );
});
