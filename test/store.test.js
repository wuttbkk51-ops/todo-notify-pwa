import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.js';

async function withTempStore(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'todo-notify-store-'));
  try {
    const store = await createStore(dir);
    await run(store, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('task: เพิ่ม แก้ ลบ และข้อมูลยังอยู่หลังเปิด store ใหม่', async () => {
  await withTempStore(async (store, dir) => {
    const first = await store.addTask('งานแรก');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await store.addTask('งานที่สอง');

    assert.equal(store.listTasks().length, 2);
    assert.equal(store.listTasks()[0].id, second.id);

    const done = await store.setTaskDone(first.id, true);
    assert.equal(done.done, true);
    assert.equal(await store.setTaskDone('ไม่มีจริง', true), null);

    assert.equal(await store.deleteTask(second.id), true);
    assert.equal(await store.deleteTask(second.id), false);

    const reloaded = await createStore(dir);
    assert.equal(reloaded.listTasks().length, 1);
    assert.equal(reloaded.listTasks()[0].title, 'งานแรก');
    assert.equal(reloaded.listTasks()[0].done, true);
  });
});

test('subscription: บันทึกไม่ซ้ำเมื่อ endpoint เดิม และลบได้', async () => {
  await withTempStore(async (store, dir) => {
    const subscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/store-test',
      keys: { p256dh: 'BKeyOld', auth: 'authOld' },
      expirationTime: null,
    };

    const first = await store.saveSubscription(subscription);
    assert.deepEqual(first, { created: true, deviceCount: 1 });

    const updated = await store.saveSubscription({
      ...subscription,
      keys: { p256dh: 'BKeyNew', auth: 'authNew' },
    });
    assert.deepEqual(updated, { created: false, deviceCount: 1 });
    assert.equal(store.listSubscriptions()[0].keys.p256dh, 'BKeyNew');

    const secondSub = {
      endpoint: 'https://web.push.apple.com/store-test-2',
      keys: { p256dh: 'BKeyApple', auth: 'authApple' },
    };
    assert.equal((await store.saveSubscription(secondSub)).deviceCount, 2);

    assert.deepEqual(await store.deleteSubscriptions([secondSub.endpoint]), 1);
    assert.equal(store.countSubscriptions(), 1);

    assert.deepEqual(await store.deleteSubscription(subscription.endpoint), { removed: true, deviceCount: 0 });
    assert.deepEqual(await store.deleteSubscription(subscription.endpoint), { removed: false, deviceCount: 0 });

    const reloaded = await createStore(dir);
    assert.equal(reloaded.countSubscriptions(), 0);
  });
});
