// ที่เก็บข้อมูลแบบไฟล์ JSON — เขียนแบบ atomic และเรียงคิวการเขียน
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export async function createStore(dataDir) {
  if (!dataDir) throw new Error('ต้องระบุ dataDir');

  const file = path.join(dataDir, 'db.json');
  await mkdir(dataDir, { recursive: true });

  let state = { tasks: [], subscriptions: [] };
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    state = {
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
    };
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`อ่านไฟล์ข้อมูลไม่สำเร็จ (${file}): ${err.message}`);
  }

  // เขียนต่อคิวทีละครั้ง กันไฟล์พังเมื่อมีคำขอพร้อมกัน
  let queue = Promise.resolve();
  function persist() {
    const tmp = `${file}.${process.pid}.tmp`;
    const snapshot = JSON.stringify(state, null, 2);
    const next = queue.catch(() => {}).then(async () => {
      await writeFile(tmp, snapshot, 'utf8');
      await rename(tmp, file);
    });
    queue = next;
    return next;
  }

  return {
    file,

    listTasks() {
      return [...state.tasks]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((task) => ({ ...task }));
    },

    async addTask(title) {
      const task = { id: randomUUID(), title, done: false, createdAt: new Date().toISOString() };
      state.tasks.push(task);
      await persist();
      return { ...task };
    },

    async setTaskDone(id, done) {
      const task = state.tasks.find((item) => item.id === id);
      if (!task) return null;
      task.done = done;
      await persist();
      return { ...task };
    },

    async deleteTask(id) {
      const index = state.tasks.findIndex((item) => item.id === id);
      if (index === -1) return false;
      state.tasks.splice(index, 1);
      await persist();
      return true;
    },

    listSubscriptions() {
      return state.subscriptions.map((sub) => ({ ...sub, keys: { ...sub.keys } }));
    },

    countSubscriptions() {
      return state.subscriptions.length;
    },

    // บันทึกอุปกรณ์ใหม่ หรืออัปเดตคีย์ของ endpoint เดิม
    async saveSubscription(sub) {
      const index = state.subscriptions.findIndex((item) => item.endpoint === sub.endpoint);
      const now = new Date().toISOString();
      const record = {
        endpoint: sub.endpoint,
        keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
        expirationTime: sub.expirationTime ?? null,
        updatedAt: now,
      };
      let created = false;
      if (index === -1) {
        state.subscriptions.push({ ...record, createdAt: now });
        created = true;
      } else {
        state.subscriptions[index] = { ...state.subscriptions[index], ...record };
      }
      await persist();
      return { created, deviceCount: state.subscriptions.length };
    },

    async deleteSubscription(endpoint) {
      const before = state.subscriptions.length;
      state.subscriptions = state.subscriptions.filter((item) => item.endpoint !== endpoint);
      if (state.subscriptions.length === before) return { removed: false, deviceCount: before };
      await persist();
      return { removed: true, deviceCount: state.subscriptions.length };
    },

    async deleteSubscriptions(endpoints) {
      const dead = new Set(endpoints);
      const before = state.subscriptions.length;
      state.subscriptions = state.subscriptions.filter((item) => !dead.has(item.endpoint));
      const removed = before - state.subscriptions.length;
      if (removed > 0) await persist();
      return removed;
    },
  };
}
