import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createPushService, normalizeSubscription } from '../src/push.js';

const keys = { p256dh: 'BOr7b2xQ2m0d4i1q9m3q6c7x8y', auth: '5x9y2m4k7p1q' };
const subscriptionAt = (n) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/test-${n}`, keys, expirationTime: null });

async function withTempStore(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'i-love-my-jobs-push-'));
  const store = await createStore(dir);
  try {
    await run(store);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('normalizeSubscription: รับ push service ที่รู้จักทั้ง 4 ค่าย', () => {
  const endpoints = [
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://web.push.apple.com/QH1abc',
    'https://wns2-par02p.notify.windows.com/w/?token=abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
  ];
  for (const endpoint of endpoints) {
    const result = normalizeSubscription({ endpoint, keys });
    assert.equal(result.ok, true, endpoint);
    assert.equal(result.value.endpoint, endpoint);
  }
});

test('normalizeSubscription: ปฏิเสธข้อมูลที่ไม่ปลอดภัยหรือไม่ครบ', () => {
  const invalid = [
    null,
    { endpoint: 'http://fcm.googleapis.com/fcm/send/abc', keys },
    { endpoint: 'https://evil.example/fcm/send/abc', keys },
    { endpoint: 'https://fcm.googleapis.com.evil.example/x', keys },
    { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' },
    { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'has space', auth: 'ok' } },
    { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: keys.p256dh } },
    { endpoint: 'ไม่ใช่-url', keys },
  ];
  for (const input of invalid) {
    assert.equal(normalizeSubscription(input).ok, false, JSON.stringify(input));
  }
});

test('notifyAll: ส่งทุกอุปกรณ์ ลบเฉพาะรายการ 404/410 และนับผลลัพธ์ถูกต้อง', async () => {
  await withTempStore(async (store) => {
    for (const n of [1, 2, 3, 4]) {
      await store.saveSubscription(subscriptionAt(n));
    }

    const calls = [];
    const push = createPushService({
      store,
      send: async (subscription, payload, options) => {
        calls.push({ endpoint: subscription.endpoint, payload, options });
        if (subscription.endpoint.endsWith('-2')) throw Object.assign(new Error('gone'), { statusCode: 410 });
        if (subscription.endpoint.endsWith('-3')) throw Object.assign(new Error('not found'), { statusCode: 404 });
        if (subscription.endpoint.endsWith('-4')) throw Object.assign(new Error('server error'), { statusCode: 500 });
      },
    });

    const payload = { title: 'มีงานใหม่', body: 'ทดสอบ' };
    const summary = await push.notifyAll(payload);

    assert.deepEqual(summary, { sent: 1, failed: 1, removed: 2, total: 4 });
    assert.equal(calls.length, 4);
    assert.deepEqual(JSON.parse(calls[0].payload), payload);
    assert.equal(calls[0].options.TTL, 86400);
    assert.equal(calls[0].options.urgency, 'high');
    assert.deepEqual(
      store.listSubscriptions().map((sub) => sub.endpoint).sort(),
      [subscriptionAt(1).endpoint, subscriptionAt(4).endpoint].sort(),
    );
  });
});

test('notifyAll: ไม่มีอุปกรณ์ก็คืนค่าศูนย์โดยไม่ error', async () => {
  await withTempStore(async (store) => {
    const push = createPushService({ store, send: async () => {} });
    assert.deepEqual(await push.notifyAll({ title: 'x' }), { sent: 0, failed: 0, removed: 0, total: 0 });
  });
});
