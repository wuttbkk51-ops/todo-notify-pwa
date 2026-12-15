import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.js';

async function withTempStore(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'i-love-my-jobs-store-'));
  const store = await createStore(dir);
  try {
    await run(store, dir);
  } finally {
    store.close();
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
    try {
      assert.equal(reloaded.listTasks().length, 1);
      assert.equal(reloaded.listTasks()[0].title, 'งานแรก');
      assert.equal(reloaded.listTasks()[0].done, true);
    } finally {
      reloaded.close();
    }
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
    try {
      assert.equal(reloaded.countSubscriptions(), 0);
    } finally {
      reloaded.close();
    }
  });
});

test('migration: ย้ายงานและอุปกรณ์จาก db.json เดิมครั้งเดียว', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'i-love-my-jobs-migrate-'));
  try {
    const legacy = {
      tasks: [{ id: 't1', title: 'งานเดิม', done: true, createdAt: '2026-01-01T00:00:00.000Z' }],
      subscriptions: [
        {
          endpoint: 'https://fcm.googleapis.com/fcm/send/legacy-1',
          keys: { p256dh: 'BKey', auth: 'auth' },
          expirationTime: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    };
    await writeFile(path.join(dir, 'db.json'), JSON.stringify(legacy), 'utf8');

    const store = await createStore(dir);
    try {
      assert.equal(store.listTasks().length, 1);
      assert.equal(store.listTasks()[0].title, 'งานเดิม');
      assert.equal(store.listTasks()[0].done, true);
      assert.equal(store.countSubscriptions(), 1);
      assert.equal(store.listSubscriptions()[0].keys.p256dh, 'BKey');
    } finally {
      store.close();
    }

    // ไฟล์เดิมถูกเปลี่ยนชื่อ และเปิดใหม่ต้องไม่ import ซ้ำ
    await access(path.join(dir, 'db.json.migrated'));
    const reopened = await createStore(dir);
    try {
      assert.equal(reopened.listTasks().length, 1);
      assert.equal(reopened.countSubscriptions(), 1);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('message: เพิ่ม เก็บ เรียงตาม id และดึงเฉพาะข้อความใหม่หลัง after', async () => {
  await withTempStore(async (store, dir) => {
    const first = store.addMessage({ author: 'มิ้น', avatar: 'cat', body: 'สวัสดี' });
    const second = store.addMessage({ author: 'โจ', avatar: 'fox', body: '', sticker: 'rocket' });

    assert.equal(first.id > 0, true);
    assert.equal(second.sticker, 'rocket');

    const all = store.listMessages();
    assert.deepEqual(all.map((msg) => msg.id), [first.id, second.id]);
    assert.deepEqual(store.listMessages({ after: first.id }).map((msg) => msg.id), [second.id]);
    assert.equal(store.listMessages({ limit: 1 })[0].id, second.id);

    const reloaded = await createStore(dir);
    try {
      assert.equal(reloaded.listMessages().length, 2);
    } finally {
      reloaded.close();
    }
  });
});
