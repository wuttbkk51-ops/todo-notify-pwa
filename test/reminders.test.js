import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createStore } from '../src/store.js';
import { runReminders } from '../src/tasks.js';

test('runReminders: เตือน inbox ค้างเกินเวลาและงานใกล้/เลยกำหนดครั้งเดียวตาม pref', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'i-love-my-jobs-remind-'));
  const store = await createStore(dir);
  try {
    const depts = store.listDepartments();
    const shopDept = depts[2];
    const techDept = depts[1];
    const requester = store.createUser({ name: 'ผู้ขอ', deptId: shopDept.id, role: 'member' });
    const techA = store.createUser({ name: 'ช่างเอ', deptId: techDept.id, role: 'member' });
    const techB = store.createUser({ name: 'ช่างบี', deptId: techDept.id, role: 'member' });
    store.setNotifyPrefs(techB.id, { stale: false });

    const now = new Date('2026-12-15T10:00:00.000Z');
    const old = new Date(now.getTime() - 5 * 3600 * 1000).toISOString();

    const inboxTask = store.createTask({
      id: store.newId(), title: 'งานค้าง inbox', status: 'inbox', ownerId: null,
      deptId: techDept.id, requestedByDept: shopDept.id, createdBy: requester.id,
    });
    store.createTask({
      id: store.newId(), title: 'งานใกล้ครบกำหนด', status: 'doing', ownerId: techA.id,
      deptId: techDept.id, requestedByDept: techDept.id, createdBy: techA.id,
      dueAt: new Date(now.getTime() + 2 * 3600 * 1000).toISOString(),
    });
    store.createTask({
      id: store.newId(), title: 'งานเลยกำหนด', status: 'todo', ownerId: requester.id,
      deptId: shopDept.id, requestedByDept: shopDept.id, createdBy: requester.id,
      dueAt: new Date(now.getTime() - 3600 * 1000).toISOString(),
    });

    // ดันเวลา created_at ของงาน inbox ให้เก่าเกินกำหนด 4 ชม.
    const raw = new DatabaseSync(path.join(dir, 'app.db'));
    raw.prepare('UPDATE tasks SET created_at = ? WHERE id = ?').run(old, inboxTask.id);
    raw.close();

    const calls = [];
    // stub จำลองการกรอง pref เหมือน push service จริง
    const push = {
      notifyUsers: async (userIds, payload, options = {}) => {
        const allowed = [...new Set(userIds)].filter((id) => {
          const user = store.getUser(id);
          return user && (!options.category || user.notifyPrefs[options.category] !== false);
        });
        calls.push({ userIds: allowed, payload, category: options.category });
        return { sent: allowed.length, failed: 0, removed: 0, total: allowed.length };
      },
    };
    const ctx = { store, push, now: () => now };

    const first = await runReminders(ctx);
    assert.deepEqual(first, { stale: 1, due: 2 });

    const staleCall = calls.find((call) => call.category === 'stale');
    assert.deepEqual(staleCall.userIds, [techA.id]); // techB ปิด pref stale
    assert.match(staleCall.payload.title, /ค้าง/);

    const dueCalls = calls.filter((call) => call.category === 'due');
    assert.deepEqual(dueCalls.map((call) => call.userIds[0]).sort(), [requester.id, techA.id].sort());
    assert.ok(dueCalls.some((call) => /ใกล้ครบกำหนด/.test(call.payload.title)));
    assert.ok(dueCalls.some((call) => /เลยกำหนด/.test(call.payload.title)));

    // รอบถัดไปต้องไม่เตือนซ้ำ
    const second = await runReminders(ctx);
    assert.deepEqual(second, { stale: 0, due: 0 });
    assert.equal(calls.length, 3);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
