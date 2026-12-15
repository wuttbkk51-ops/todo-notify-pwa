// บริการ Web Push: ตรวจ subscription, ส่งไปทุกอุปกรณ์ และลบรายการที่หมดอายุ
import * as webpush from 'web-push';

// รับเฉพาะ endpoint ของ push service ที่รู้จัก ลดความเสี่ยงถูกใช้ยิงไปที่อื่น
function isKnownPushHost(hostname) {
  const host = hostname.toLowerCase();
  return (
    host === 'fcm.googleapis.com' ||
    host === 'push.apple.com' ||
    host.endsWith('.push.apple.com') ||
    host.endsWith('.notify.windows.com') ||
    host.endsWith('.push.services.mozilla.com')
  );
}

export function normalizeSubscription(input) {
  if (!input || typeof input !== 'object') return { ok: false, error: 'ข้อมูล subscription ไม่ถูกต้อง' };

  const { endpoint, keys, expirationTime } = input;
  if (typeof endpoint !== 'string' || endpoint.length > 2048) {
    return { ok: false, error: 'endpoint ไม่ถูกต้อง' };
  }

  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, error: 'endpoint ไม่ถูกต้อง' };
  }
  if (url.protocol !== 'https:' || !isKnownPushHost(url.hostname)) {
    return { ok: false, error: 'endpoint ไม่ใช่ push service ที่รองรับ' };
  }

  if (!keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') {
    return { ok: false, error: 'keys ไม่ครบ' };
  }
  const base64url = /^[A-Za-z0-9_-]+={0,2}$/;
  if (
    !base64url.test(keys.p256dh) ||
    !base64url.test(keys.auth) ||
    keys.p256dh.length > 512 ||
    keys.auth.length > 256
  ) {
    return { ok: false, error: 'keys ไม่ถูกต้อง' };
  }

  return {
    ok: true,
    value: {
      endpoint,
      keys: { p256dh: keys.p256dh, auth: keys.auth },
      expirationTime: typeof expirationTime === 'number' ? expirationTime : null,
    },
  };
}

// ถ้าส่ง send เข้ามา (สำหรับเทส) จะไม่ตั้งค่า VAPID และไม่ยิง push จริง
export function createPushService({ store, publicKey, privateKey, subject, send, ttlSeconds = 86400 }) {
  if (!store) throw new Error('ต้องระบุ store');

  let sendFn = send;
  if (!sendFn) {
    if (!publicKey || !privateKey || !subject) {
      throw new Error('ต้องระบุ VAPID publicKey, privateKey และ subject');
    }
    webpush.setVapidDetails(subject, publicKey, privateKey);
    sendFn = (subscription, payload, options) => webpush.sendNotification(subscription, payload, options);
  }

  return {
    publicKey,

    async notifyAll(payload) {
      const subscriptions = store.listSubscriptions();
      const body = JSON.stringify(payload);
      const dead = [];
      let sent = 0;
      let failed = 0;

      await Promise.all(
        subscriptions.map(async (subscription) => {
          try {
            await sendFn(subscription, body, { TTL: ttlSeconds, urgency: 'high', timeout: 10000 });
            sent += 1;
          } catch (err) {
            const status = err?.statusCode;
            if (status === 404 || status === 410) {
              dead.push(subscription.endpoint); // อุปกรณ์ยกเลิกหรือ token หมดอายุ
            } else {
              failed += 1;
              console.warn(`ส่ง push ไม่สำเร็จ (${status ?? err?.message ?? 'ไม่ทราบสาเหตุ'})`);
            }
          }
        }),
      );

      const removed = dead.length > 0 ? await store.deleteSubscriptions(dead) : 0;
      return { sent, failed, removed, total: subscriptions.length };
    },
  };
}
