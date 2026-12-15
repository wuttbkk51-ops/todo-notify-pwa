// ย้ายข้อมูลจาก db.json แบบเดิมเข้า SQLite ครั้งเดียวตอนเริ่มระบบ
import { readFile, rename } from 'node:fs/promises';
import path from 'node:path';

function isEmpty(db) {
  const total = db.prepare(`
    SELECT (SELECT COUNT(*) FROM tasks) + (SELECT COUNT(*) FROM subscriptions) + (SELECT COUNT(*) FROM messages) AS total
  `).get().total;
  return total === 0;
}

export async function migrateLegacyJson(db, dataDir) {
  if (!isEmpty(db)) return null;

  const legacyFile = path.join(dataDir, 'db.json');
  let parsed;
  try {
    parsed = JSON.parse(await readFile(legacyFile, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`อ่านไฟล์ข้อมูลเดิมไม่สำเร็จ (${legacyFile}): ${err.message}`);
  }

  const tasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
  const subscriptions = Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [];
  const now = new Date().toISOString();

  const insertTask = db.prepare('INSERT OR IGNORE INTO tasks (id, title, done, created_at) VALUES (?, ?, ?, ?)');
  const insertSubscription = db.prepare(`
    INSERT OR IGNORE INTO subscriptions (endpoint, p256dh, auth, expiration_time, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  db.exec('BEGIN');
  try {
    for (const task of tasks) {
      if (typeof task?.id !== 'string' || typeof task?.title !== 'string') continue;
      insertTask.run(task.id, task.title, task.done ? 1 : 0, task.createdAt || now);
    }
    for (const sub of subscriptions) {
      if (typeof sub?.endpoint !== 'string' || typeof sub?.keys?.p256dh !== 'string' || typeof sub?.keys?.auth !== 'string') continue;
      insertSubscription.run(
        sub.endpoint,
        sub.keys.p256dh,
        sub.keys.auth,
        typeof sub.expirationTime === 'number' ? sub.expirationTime : null,
        sub.createdAt || now,
        sub.updatedAt || now,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // เก็บไฟล์เดิมไว้เป็น .migrated กันย้ายซ้ำ
  await rename(legacyFile, `${legacyFile}.migrated`);
  return { tasks: tasks.length, subscriptions: subscriptions.length };
}
