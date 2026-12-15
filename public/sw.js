// Service worker: cache หน้าเว็บไว้เปิด offline และแสดง push notification
const CACHE_NAME = 'i-love-my-jobs-v2';
const APP_SHELL = [
  '/',
  '/index.html',
  '/app.js',
  '/chat.js',
  '/styles.css',
  '/manifest.webmanifest',
  '/vendor/bulma.min.css',
  '/assets/icons/icon-180.png',
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-512.png',
  '/assets/icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// หน้าเว็บใช้ network-first เพื่อให้ได้เวอร์ชันใหม่ และ fallback เป็น cache เมื่อ offline
// ไม่แตะคำขอ /api และไม่ cache ข้อมูลงาน
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const fallback = await caches.match('/index.html');
          if (fallback) return fallback;
        }
        return Response.error();
      }),
  );
});

function readPayload(event) {
  if (!event.data) return {};
  try {
    return event.data.json();
  } catch {
    return { body: event.data.text() };
  }
}

// ต้องเรียก showNotification ทุกครั้งที่ได้รับ push โดยเฉพาะบน iOS
self.addEventListener('push', (event) => {
  const data = readPayload(event);
  const title = data.title || 'i Love My Jobs';
  const options = {
    body: data.body || '',
    icon: data.icon || '/assets/icons/icon-192.png',
    badge: data.badge || '/assets/icons/icon-192.png',
    data: { url: data.url || '/' },
  };
  if (data.tag) options.tag = data.tag;

  event.waitUntil(
    self.registration.showNotification(title, options).then(async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) client.postMessage({ type: 'push-received' });
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const rawUrl = event.notification.data?.url || '/';
    let target = new URL('/', self.location.origin);
    try {
      const parsed = new URL(rawUrl, self.location.origin);
      if (parsed.origin === self.location.origin) target = parsed;
    } catch {
      // ใช้หน้าแรกเมื่อ URL ไม่ถูกต้อง
    }

    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      const clientUrl = new URL(client.url);
      if (clientUrl.origin !== self.location.origin) continue;
      await client.focus();
      if (clientUrl.pathname !== target.pathname && typeof client.navigate === 'function') {
        await client.navigate(target.href).catch(() => {});
      } else {
        client.postMessage({ type: 'notification-click' });
      }
      return;
    }
    await self.clients.openWindow(target.href);
  })());
});

// บางเบราว์เซอร์แจ้งเมื่อ subscription เปลี่ยน — สมัครใหม่และส่งให้เซิร์ฟเวอร์
// (iOS อาจไม่ยิง event นี้ หน้าเว็บจะซิงก์ตอนเปิดแอปแทน)
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const subscription = event.newSubscription || await self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: event.oldSubscription.options.applicationServerKey,
    });
    await fetch('/api/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(subscription.toJSON()),
    });
  })().catch(() => {}));
});
