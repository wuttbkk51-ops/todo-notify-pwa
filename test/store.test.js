import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

test('seed: มี 3 แผนกและ admin เริ่มต้นที่ยังไม่มี PIN', async () => {
  await withTempStore(async (store) => {
    const depts = store.listDepartments();
    assert.deepEqual(depts.map((d) => d.name), ['office', 'ช่าง', 'หน้าร้าน']);
    const users = store.listUsers();
    assert.equal(users.length, 1);
    assert.equal(users[0].name, 'Admin');
    assert.equal(users[0].role, 'admin');
    assert.equal(users[0].deptName, 'office');
    assert.equal(users[0].pinHash, null);
    assert.equal(users[0].notifyPrefs.inbox, true);
  });
});

test('task: เพิ่ม แก้ ค้น visibility และเก็บถาวรหลังเปิด store ใหม่', async () => {
  await withTempStore(async (store, dir) => {
    const admin = store.getUser(1);
    const title = 'งานแรก';
    const task = store.createTask({
      id: store.newId(),
      title,
      note: 'รายละเอียด',
      status: 'todo',
      ownerId: admin.id,
      deptId: admin.deptId,
      requestedByDept: admin.deptId,
      createdBy: admin.id,
      visibility: 'all',
      dueAt: null,
    });
    assert.equal(task.title, title);
    assert.equal(task.ownerName, 'Admin');
    assert.equal(task.deptName, 'office');
    assert.equal(task.commentCount, 0);

    const updated = store.updateTask(task.id, { status: 'doing', dueAt: '2026-12-20T00:00:00.000Z' });
    assert.equal(updated.status, 'doing');
    assert.equal(updated.dueAt, '2026-12-20T00:00:00.000Z');

    const reloaded = await createStore(dir);
    try {
      const again = reloaded.getTask(task.id);
      assert.equal(again.status, 'doing');
      assert.equal(again.note, 'รายละเอียด');
    } finally {
      reloaded.close();
    }
  });
});

test('comment, attachment, message และ activity ถูกเก็บครบ', async () => {
  await withTempStore(async (store) => {
    const admin = store.getUser(1);
    const task = store.createTask({
      id: store.newId(), title: 'งาน', status: 'todo', ownerId: admin.id,
      deptId: admin.deptId, requestedByDept: admin.deptId, createdBy: admin.id,
    });
    const comment = store.addComment({ taskId: task.id, userId: admin.id, body: 'คอมเมนต์แรก' });
    assert.equal(comment.author, 'Admin');
    assert.equal(store.getTask(task.id).commentCount, 1);

    const file = store.addAttachment({
      taskId: task.id, userId: admin.id, fileName: 'a.png', storedName: 'x.png', mime: 'image/png', size: 10,
    });
    assert.equal(store.listAttachments(task.id)[0].id, file.id);

    const message = store.addMessage({ userId: admin.id, author: 'Admin', avatar: 'robot', body: 'สวัสดี' });
    assert.equal(message.id > 0, true);
    assert.deepEqual(store.listMessages({ after: message.id }), []);

    store.addActivity({ taskId: task.id, userId: admin.id, action: 'created', meta: { x: 1 } });
    const activity = store.listActivity();
    assert.equal(activity[0].action, 'created');
    assert.deepEqual(activity[0].meta, { x: 1 });
  });
});

test('subscription: ผูกกับ user, อัปเดตคีย์เดิมไม่ซ้ำ และลบได้', async () => {
  await withTempStore(async (store, dir) => {
    const admin = store.getUser(1);
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/store-test', keys: { p256dh: 'BKeyOld', auth: 'authOld' } };
    const first = store.saveSubscription(admin.id, sub, 'TestAgent');
    assert.deepEqual(first, { created: true, deviceCount: 1 });

    const updated = store.saveSubscription(admin.id, { ...sub, keys: { p256dh: 'BKeyNew', auth: 'authNew' } });
    assert.deepEqual(updated, { created: false, deviceCount: 1 });
    assert.equal(store.listSubscriptions([admin.id])[0].keys.p256dh, 'BKeyNew');

    const reloaded = await createStore(dir);
    try {
      assert.equal(reloaded.countSubscriptions(admin.id), 1);
      assert.equal(reloaded.deleteSubscription(sub.endpoint), true);
      assert.equal(reloaded.countSubscriptions(admin.id), 0);
    } finally {
      reloaded.close();
    }
  });
});

test('migration: ย้าย tasks/subscriptions/messages จาก schema เดิมเข้างาน admin', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'i-love-my-jobs-migrate-'));
  try {
    // สร้างฐานข้อมูลรูปแบบเก่าโดยตรง
    const old = new DatabaseSync(path.join(dir, 'app.db'));
    old.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
      CREATE TABLE subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, expiration_time INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, author TEXT NOT NULL, avatar TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', sticker TEXT, created_at TEXT NOT NULL);
    `);
    old.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?)').run('old-1', 'งานเดิม', 1, '2026-01-01T00:00:00.000Z');
    old.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?)').run('old-2', 'งานค้าง', 0, '2026-01-02T00:00:00.000Z');
    old.prepare('INSERT INTO subscriptions VALUES (?, ?, ?, ?, ?, ?)').run(
      'https://fcm.googleapis.com/fcm/send/legacy-1', 'BKey', 'auth', null, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
    );
    old.prepare("INSERT INTO messages (author, avatar, body, sticker, created_at) VALUES ('มิ้น', 'cat', 'สวัสดี', NULL, ?)")
      .run('2026-01-01T00:00:00.000Z');
    old.close();

    const store = await createStore(dir);
    try {
      const tasks = store.listTasks();
      assert.equal(tasks.length, 2);
      const doneTask = tasks.find((t) => t.id === 'old-1');
      assert.equal(doneTask.status, 'done');
      assert.equal(doneTask.ownerName, 'Admin');
      assert.equal(doneTask.visibility, 'all');
      assert.equal(tasks.find((t) => t.id === 'old-2').status, 'todo');

      assert.equal(store.countSubscriptions(), 1);
      assert.equal(store.listSubscriptions()[0].userId, 1);
      const messages = store.listMessages();
      assert.equal(messages.length, 1);
      assert.equal(messages[0].author, 'มิ้น');
      assert.equal(messages[0].userId, null);
    } finally {
      store.close();
    }

    // เปิดซ้ำต้องไม่ย้ายซ้ำ
    const reopened = await createStore(dir);
    try {
      assert.equal(reopened.listTasks().length, 2);
      assert.equal(reopened.countSubscriptions(), 1);
      assert.equal(reopened.listUsers().length, 1);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
