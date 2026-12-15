// ที่เก็บข้อมูลด้วย SQLite (node:sqlite) — งาน, อุปกรณ์รับแจ้งเตือน และข้อความแชท
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { migrateLegacyJson } from './migrate.js';

// สร้างตารางและ index ถ้ายังไม่มี
function setupSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS subscriptions (
      endpoint TEXT PRIMARY KEY,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      expiration_time INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      author TEXT NOT NULL,
      avatar TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      sticker TEXT,
      created_at TEXT NOT NULL
    );
  `);
}

const toTask = (row) => ({
  id: row.id,
  title: row.title,
  done: Boolean(row.done),
  createdAt: row.created_at,
});

const toSubscription = (row) => ({
  endpoint: row.endpoint,
  keys: { p256dh: row.p256dh, auth: row.auth },
  expirationTime: row.expiration_time ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toMessage = (row) => ({
  id: row.id,
  author: row.author,
  avatar: row.avatar,
  body: row.body,
  sticker: row.sticker ?? null,
  createdAt: row.created_at,
});

export async function createStore(dataDir) {
  if (!dataDir) throw new Error('ต้องระบุ dataDir');
  await mkdir(dataDir, { recursive: true });

  const file = path.join(dataDir, 'app.db');
  const db = new DatabaseSync(file);
  setupSchema(db);

  // ย้ายข้อมูลจาก db.json เดิมครั้งแรก (ถ้ามี)
  await migrateLegacyJson(db, dataDir);

  const statements = {
    listTasks: db.prepare('SELECT * FROM tasks ORDER BY created_at DESC'),
    insertTask: db.prepare('INSERT INTO tasks (id, title, done, created_at) VALUES (?, ?, 0, ?)'),
    findTask: db.prepare('SELECT * FROM tasks WHERE id = ?'),
    setTaskDone: db.prepare('UPDATE tasks SET done = ? WHERE id = ?'),
    deleteTask: db.prepare('DELETE FROM tasks WHERE id = ?'),
    listSubscriptions: db.prepare('SELECT * FROM subscriptions'),
    countSubscriptions: db.prepare('SELECT COUNT(*) AS total FROM subscriptions'),
    findSubscription: db.prepare('SELECT endpoint FROM subscriptions WHERE endpoint = ?'),
    insertSubscription: db.prepare(
      'INSERT INTO subscriptions (endpoint, p256dh, auth, expiration_time, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    updateSubscription: db.prepare(
      'UPDATE subscriptions SET p256dh = ?, auth = ?, expiration_time = ?, updated_at = ? WHERE endpoint = ?',
    ),
    deleteSubscription: db.prepare('DELETE FROM subscriptions WHERE endpoint = ?'),
    listMessages: db.prepare('SELECT * FROM (SELECT * FROM messages ORDER BY id DESC LIMIT ?) ORDER BY id ASC'),
    listMessagesAfter: db.prepare('SELECT * FROM messages WHERE id > ? ORDER BY id ASC LIMIT ?'),
    insertMessage: db.prepare(
      'INSERT INTO messages (author, avatar, body, sticker, created_at) VALUES (?, ?, ?, ?, ?)',
    ),
    findMessage: db.prepare('SELECT * FROM messages WHERE id = ?'),
  };

  return {
    file,

    close() {
      db.close();
    },

    listTasks() {
      return statements.listTasks.all().map(toTask);
    },

    addTask(title) {
      const task = { id: randomUUID(), title, done: false, createdAt: new Date().toISOString() };
      statements.insertTask.run(task.id, task.title, task.createdAt);
      return task;
    },

    setTaskDone(id, done) {
      const result = statements.setTaskDone.run(done ? 1 : 0, id);
      if (result.changes === 0) return null;
      return toTask(statements.findTask.get(id));
    },

    deleteTask(id) {
      return statements.deleteTask.run(id).changes > 0;
    },

    listSubscriptions() {
      return statements.listSubscriptions.all().map(toSubscription);
    },

    countSubscriptions() {
      return statements.countSubscriptions.get().total;
    },

    // บันทึกอุปกรณ์ใหม่ หรืออัปเดตคีย์ของ endpoint เดิม
    saveSubscription(sub) {
      const now = new Date().toISOString();
      const expiration = sub.expirationTime ?? null;
      const exists = Boolean(statements.findSubscription.get(sub.endpoint));
      if (exists) {
        statements.updateSubscription.run(sub.keys.p256dh, sub.keys.auth, expiration, now, sub.endpoint);
      } else {
        statements.insertSubscription.run(
          sub.endpoint,
          sub.keys.p256dh,
          sub.keys.auth,
          expiration,
          now,
          now,
        );
      }
      return { created: !exists, deviceCount: this.countSubscriptions() };
    },

    deleteSubscription(endpoint) {
      const before = this.countSubscriptions();
      const removed = statements.deleteSubscription.run(endpoint).changes > 0;
      return { removed, deviceCount: removed ? before - 1 : before };
    },

    deleteSubscriptions(endpoints) {
      if (endpoints.length === 0) return 0;
      db.exec('BEGIN');
      let removed = 0;
      try {
        for (const endpoint of endpoints) {
          removed += statements.deleteSubscription.run(endpoint).changes;
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return removed;
    },

    // after = null คืนข้อความล่าสุด limit รายการ เรียงเก่า -> ใหม่
    listMessages({ after = null, limit = 50 } = {}) {
      const rows = after === null
        ? statements.listMessages.all(limit)
        : statements.listMessagesAfter.all(after, limit);
      return rows.map(toMessage);
    },

    addMessage({ author, avatar, body = '', sticker = null }) {
      const createdAt = new Date().toISOString();
      const result = statements.insertMessage.run(author, avatar, body, sticker, createdAt);
      return toMessage(statements.findMessage.get(Number(result.lastInsertRowid)));
    },
  };
}
