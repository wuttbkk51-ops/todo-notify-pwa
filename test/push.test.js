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

test('notifyUsers: ส่งเฉพาะคนที่ระบุ ลบอุปกรณ์ 404/410 และเคารพ pref หมวด', async () => {
  await withTempStore(async (store) => {
    const admin = store.getUser(1);
    const office = store.listDepartments()[0];
    const member = store.createUser({ name: ' faharoa', deptId: office.id, role: 'member' });
    const silent = store.createUser({ name: 'ปิดแจ้งเตือน', deptId: office.id, role: 'member' });
    store.setNotifyPrefs(silent.id, { inbox: false });

    await store.saveSubscription(admin.id, subscriptionAt(1));
    await store.saveSubscription(member.id, subscriptionAt(2));
    await store.saveSubscription(member.id, subscriptionAt(3));
    await store.saveSubscription(silent.id, subscriptionAt(4));

    const calls = [];
    const push = createPushService({
      store,
      send: async (subscription, payload, options) => {
        calls.push({ userId: subscription.userId, payload, options });
        if (subscription.endpoint.endsWith('-2')) throw Object.assign(new Error('gone'), { statusCode: 410 });
        if (subscription.endpoint.endsWith('-3')) throw Object.assign(new Error('ok'), {});
      },
    });

    const summary = await push.notifyUsers([admin.id, member.id, silent.id], { title: 'ทดสอบ' }, { category: 'inbox' });
    assert.equal(summary.total, 3);
    assert.equal(summary.sent, 1);
    assert.equal(summary.failed, 1);
    assert.equal(summary.removed, 1);
    assert.equal(calls.some((call) => call.userId === silent.id), false);
    assert.equal(calls[0].options.TTL, 86400);
    assert.equal(store.countSubscriptions(member.id), 1);

    const none = await push.notifyUsers([], { title: 'x' });
    assert.deepEqual(none, { sent: 0, failed: 0, removed: 0, total: 0 });
  });
});
