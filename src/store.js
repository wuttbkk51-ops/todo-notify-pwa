// ที่เก็บข้อมูลด้วย SQLite (node:sqlite) — ผู้ใช้ แผนก งาน คอมเมนต์ ไฟล์ แชท และ push
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_PREFS = {
  inbox: true,
  assigned: true,
  mention: true,
  due: true,
  stale: true,
  chat: true,
};

const SEED_DEPARTMENTS = ['office', 'ช่าง', 'หน้าร้าน'];
const SEED_ADMIN = { name: 'Admin', role: 'admin', avatar: 'robot', deptIndex: 0 };

function setupSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS departments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      dept_id INTEGER NOT NULL REFERENCES departments(id),
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
      avatar TEXT NOT NULL DEFAULT 'cat',
      pin_hash TEXT,
      pin_salt TEXT,
      notify_prefs TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('inbox', 'todo', 'doing', 'review', 'done')),
      owner_id INTEGER REFERENCES users(id),
      dept_id INTEGER NOT NULL REFERENCES departments(id),
      requested_by_dept INTEGER NOT NULL REFERENCES departments(id),
      created_by INTEGER NOT NULL REFERENCES users(id),
      visibility TEXT NOT NULL DEFAULT 'all' CHECK (visibility IN ('all', 'dept', 'personal')),
      due_at TEXT,
      due_reminded INTEGER NOT NULL DEFAULT 0,
      inbox_reminded INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'shared' CHECK (visibility IN ('shared', 'dept_only')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      file_name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT,
      user_id INTEGER REFERENCES users(id),
      action TEXT NOT NULL,
      meta_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      author TEXT NOT NULL,
      avatar TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      sticker TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      expiration_time INTEGER,
      user_agent TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

// ย้ายข้อมูลจาก schema เดิม (tasks มี done, subscriptions แยกตาราง) แบบไม่ลบข้อมูล
function migrateLegacy(db) {
  const taskCols = db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name);
  if (taskCols.length > 0 && !taskCols.includes('status')) {
    db.exec('ALTER TABLE tasks RENAME TO legacy_tasks');
  }
  const hasLegacySubs = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='subscriptions'").get();
  if (hasLegacySubs) db.exec('ALTER TABLE subscriptions RENAME TO legacy_subscriptions');
}

function migrateLegacyData(db) {
  const hasLegacyTasks = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='legacy_tasks'").get();
  const hasLegacySubs = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='legacy_subscriptions'").get();
  if (!hasLegacyTasks && !hasLegacySubs) return;

  // เพิ่มคอลัมน์ user_id ให้ตาราง messages เดิม (ถ้ามี)
  const messageCols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  if (messageCols.length > 0 && !messageCols.includes('user_id')) {
    db.exec('ALTER TABLE messages ADD COLUMN user_id INTEGER REFERENCES users(id)');
  }

  const admin = db.prepare("SELECT id, dept_id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
  const now = new Date().toISOString();

  if (hasLegacyTasks) {
    const legacyTasks = db.prepare('SELECT * FROM legacy_tasks').all();
    const insert = db.prepare(`
      INSERT OR IGNORE INTO tasks
        (id, title, note, status, owner_id, dept_id, requested_by_dept, created_by, visibility, created_at, updated_at, completed_at)
      VALUES (?, ?, '', ?, ?, ?, ?, ?, 'all', ?, ?, ?)
    `);
    for (const task of legacyTasks) {
      const done = Boolean(task.done);
      insert.run(
        task.id,
        task.title,
        done ? 'done' : 'todo',
        admin.id,
        admin.dept_id,
        admin.dept_id,
        admin.id,
        task.created_at || now,
        task.created_at || now,
        done ? (task.created_at || now) : null,
      );
    }
    db.exec('DROP TABLE legacy_tasks');
  }

  if (hasLegacySubs) {
    const subs = db.prepare('SELECT * FROM legacy_subscriptions').all();
    const insert = db.prepare(`
      INSERT OR IGNORE INTO push_subscriptions
        (endpoint, user_id, p256dh, auth, expiration_time, user_agent, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
    `);
    for (const sub of subs) {
      insert.run(
        sub.endpoint,
        admin.id,
        sub.p256dh,
        sub.auth,
        sub.expiration_time ?? null,
        sub.created_at || now,
        sub.updated_at || now,
      );
    }
    db.exec('DROP TABLE legacy_subscriptions');
  }
}

function seedInitial(db) {
  let depts = db.prepare('SELECT * FROM departments ORDER BY id').all();
  if (depts.length === 0) {
    const insert = db.prepare('INSERT INTO departments (name) VALUES (?)');
    for (const name of SEED_DEPARTMENTS) insert.run(name);
    depts = db.prepare('SELECT * FROM departments ORDER BY id').all();
  }
  const adminCount = db.prepare("SELECT COUNT(*) AS total FROM users WHERE role = 'admin'").get().total;
  if (adminCount === 0) {
    const office = depts[SEED_ADMIN.deptIndex] || depts[0];
    db.prepare(`
      INSERT INTO users (name, dept_id, role, avatar, notify_prefs, created_at)
      VALUES (?, ?, 'admin', ?, ?, ?)
    `).run(SEED_ADMIN.name, office.id, SEED_ADMIN.avatar, JSON.stringify(DEFAULT_PREFS), new Date().toISOString());
  }
}

const toUser = (row) => {
  if (!row) return null;
  let prefs = {};
  try {
    prefs = JSON.parse(row.notify_prefs || '{}');
  } catch {
    prefs = {};
  }
  return {
    id: row.id,
    name: row.name,
    deptId: row.dept_id,
    deptName: row.dept_name ?? null,
    role: row.role,
    avatar: row.avatar,
    pinHash: row.pin_hash ?? null,
    pinSalt: row.pin_salt ?? null,
    notifyPrefs: { ...DEFAULT_PREFS, ...prefs },
    createdAt: row.created_at,
  };
};

const TASK_SELECT = `
  SELECT t.*,
    o.name AS owner_name,
    d.name AS dept_name,
    r.name AS requested_by_dept_name,
    c.name AS creator_name,
    (SELECT COUNT(*) FROM comments cm WHERE cm.task_id = t.id) AS comment_count
  FROM tasks t
  LEFT JOIN users o ON o.id = t.owner_id
  JOIN departments d ON d.id = t.dept_id
  JOIN departments r ON r.id = t.requested_by_dept
  JOIN users c ON c.id = t.created_by
`;

const toTask = (row) => ({
  id: row.id,
  title: row.title,
  note: row.note,
  status: row.status,
  ownerId: row.owner_id ?? null,
  ownerName: row.owner_name ?? null,
  deptId: row.dept_id,
  deptName: row.dept_name,
  requestedByDept: row.requested_by_dept,
  requestedByDeptName: row.requested_by_dept_name,
  createdBy: row.created_by,
  creatorName: row.creator_name,
  visibility: row.visibility,
  dueAt: row.due_at ?? null,
  dueReminded: Boolean(row.due_reminded),
  inboxReminded: Boolean(row.inbox_reminded),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  completedAt: row.completed_at ?? null,
  commentCount: row.comment_count ?? 0,
});

const toComment = (row) => ({
  id: row.id,
  taskId: row.task_id,
  userId: row.user_id,
  author: row.author,
  avatar: row.avatar,
  body: row.body,
  visibility: row.visibility,
  createdAt: row.created_at,
});

const toMessage = (row) => ({
  id: row.id,
  userId: row.user_id ?? null,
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
  migrateLegacy(db);
  setupSchema(db);
  db.exec('BEGIN');
  try {
    // seed ก่อนเพื่อให้มีแผนกและ admin ไว้เป็นเจ้าของข้อมูลที่ย้ายมา
    seedInitial(db);
    migrateLegacyData(db);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const one = (sql, ...params) => db.prepare(sql).get(...params);

  return {
    file,
    close() {
      db.close();
    },

    // ---------- departments ----------
    listDepartments() {
      return db.prepare('SELECT id, name FROM departments ORDER BY id').all();
    },
    addDepartment(name) {
      const result = db.prepare('INSERT INTO departments (name) VALUES (?)').run(name);
      return { id: Number(result.lastInsertRowid), name };
    },

    // ---------- users ----------
    listUsers() {
      return db.prepare(`
        SELECT u.*, d.name AS dept_name FROM users u JOIN departments d ON d.id = u.dept_id ORDER BY u.id
      `).all().map(toUser);
    },
    getUser(id) {
      return toUser(one(`
        SELECT u.*, d.name AS dept_name FROM users u JOIN departments d ON d.id = u.dept_id WHERE u.id = ?
      `, id));
    },
    getUserByName(name) {
      return toUser(one(`
        SELECT u.*, d.name AS dept_name FROM users u JOIN departments d ON d.id = u.dept_id WHERE u.name = ?
      `, name));
    },
    createUser({ name, deptId, role = 'member', avatar = 'cat', pinHash = null, pinSalt = null }) {
      const result = db.prepare(`
        INSERT INTO users (name, dept_id, role, avatar, pin_hash, pin_salt, notify_prefs, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(name, deptId, role, avatar, pinHash, pinSalt, JSON.stringify(DEFAULT_PREFS), new Date().toISOString());
      return this.getUser(Number(result.lastInsertRowid));
    },
    updateUser(id, patch) {
      const columns = { name: 'name', deptId: 'dept_id', role: 'role', avatar: 'avatar', pinHash: 'pin_hash', pinSalt: 'pin_salt' };
      const sets = [];
      const values = [];
      for (const [key, column] of Object.entries(columns)) {
        if (patch[key] !== undefined) {
          sets.push(`${column} = ?`);
          values.push(patch[key]);
        }
      }
      if (sets.length > 0) {
        db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
      }
      return this.getUser(id);
    },
    setNotifyPrefs(userId, prefs) {
      const current = this.getUser(userId);
      if (!current) return null;
      const merged = { ...current.notifyPrefs };
      for (const key of Object.keys(DEFAULT_PREFS)) {
        if (typeof prefs?.[key] === 'boolean') merged[key] = prefs[key];
      }
      db.prepare('UPDATE users SET notify_prefs = ? WHERE id = ?').run(JSON.stringify(merged), userId);
      return this.getUser(userId);
    },

    // ---------- sessions ----------
    createSession(tokenHash, userId, expiresAt) {
      db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(tokenHash, userId, expiresAt);
    },
    findSessionUser(tokenHash, nowIso) {
      const row = one(`
        SELECT u.*, d.name AS dept_name FROM sessions s
        JOIN users u ON u.id = s.user_id JOIN departments d ON d.id = u.dept_id
        WHERE s.token_hash = ? AND s.expires_at > ?
      `, tokenHash, nowIso);
      return toUser(row);
    },
    deleteSession(tokenHash) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    },

    // ---------- tasks ----------
    listTasks() {
      return db.prepare(TASK_SELECT).all().map(toTask);
    },
    getTask(id) {
      const row = one(`${TASK_SELECT} WHERE t.id = ?`, id);
      return row ? toTask(row) : null;
    },
    createTask(data) {
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO tasks (id, title, note, status, owner_id, dept_id, requested_by_dept, created_by,
          visibility, due_at, created_at, updated_at, completed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        data.id, data.title, data.note ?? '', data.status, data.ownerId ?? null,
        data.deptId, data.requestedByDept, data.createdBy, data.visibility ?? 'all',
        data.dueAt ?? null, now, now, data.status === 'done' ? now : null,
      );
      return this.getTask(data.id);
    },
    updateTask(id, patch) {
      const columns = {
        title: 'title',
        note: 'note',
        status: 'status',
        ownerId: 'owner_id',
        deptId: 'dept_id',
        visibility: 'visibility',
        dueAt: 'due_at',
        completedAt: 'completed_at',
        dueReminded: 'due_reminded',
        inboxReminded: 'inbox_reminded',
      };
      const sets = [];
      const values = [];
      for (const [key, column] of Object.entries(columns)) {
        if (patch[key] !== undefined) {
          sets.push(`${column} = ?`);
          values.push(patch[key]);
        }
      }
      sets.push('updated_at = ?');
      values.push(patch.updatedAt ?? new Date().toISOString());
      db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
      return this.getTask(id);
    },
    // งาน inbox ที่ค้างเกินเวลาและยังไม่เคยเตือน
    listStaleInboxTasks(cutoffIso) {
      return db.prepare(`${TASK_SELECT} WHERE t.status = 'inbox' AND t.inbox_reminded = 0 AND t.created_at <= ?`)
        .all(cutoffIso).map(toTask);
    },
    // งานใกล้ครบกำหนด/เลยกำหนดที่ยังไม่เคยเตือน
    listDueTasks(thresholdIso) {
      return db.prepare(`
        ${TASK_SELECT}
        WHERE t.status NOT IN ('inbox', 'done') AND t.owner_id IS NOT NULL
          AND t.due_at IS NOT NULL AND t.due_reminded = 0 AND t.due_at <= ?
      `).all(thresholdIso).map(toTask);
    },

    // ---------- activity ----------
    addActivity({ taskId = null, userId = null, action, meta = {}, createdAt = new Date().toISOString() }) {
      db.prepare(`
        INSERT INTO activity_log (task_id, user_id, action, meta_json, created_at) VALUES (?, ?, ?, ?, ?)
      `).run(taskId, userId, action, JSON.stringify(meta), createdAt);
    },
    listActivity(limit = 50) {
      return db.prepare(`
        SELECT a.*, u.name AS user_name, t.title AS task_title
        FROM activity_log a
        LEFT JOIN users u ON u.id = a.user_id
        LEFT JOIN tasks t ON t.id = a.task_id
        ORDER BY a.id DESC LIMIT ?
      `).all(limit).map((row) => ({
        id: row.id,
        taskId: row.task_id,
        taskTitle: row.task_title ?? null,
        userId: row.user_id,
        userName: row.user_name ?? 'ระบบ',
        action: row.action,
        meta: JSON.parse(row.meta_json || '{}'),
        createdAt: row.created_at,
      }));
    },

    // ---------- comments ----------
    listComments(taskId) {
      return db.prepare(`
        SELECT c.*, u.name AS author, u.avatar FROM comments c JOIN users u ON u.id = c.user_id
        WHERE c.task_id = ? ORDER BY c.id ASC
      `).all(taskId).map(toComment);
    },
    addComment({ taskId, userId, body, visibility = 'shared', createdAt = new Date().toISOString() }) {
      const result = db.prepare(`
        INSERT INTO comments (task_id, user_id, body, visibility, created_at) VALUES (?, ?, ?, ?, ?)
      `).run(taskId, userId, body, visibility, createdAt);
      const row = one(`
        SELECT c.*, u.name AS author, u.avatar FROM comments c JOIN users u ON u.id = c.user_id WHERE c.id = ?
      `, Number(result.lastInsertRowid));
      return toComment(row);
    },
    listRecentComments(limit = 50) {
      return db.prepare(`
        SELECT c.*, u.name AS author, u.avatar, t.title AS task_title
        FROM comments c JOIN users u ON u.id = c.user_id LEFT JOIN tasks t ON t.id = c.task_id
        ORDER BY c.id DESC LIMIT ?
      `).all(limit).map((row) => ({ ...toComment(row), taskTitle: row.task_title ?? '' }));
    },

    // ---------- attachments ----------
    addAttachment({ taskId, userId, fileName, storedName, mime, size }) {
      const result = db.prepare(`
        INSERT INTO attachments (task_id, user_id, file_name, stored_name, mime, size, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(taskId, userId, fileName, storedName, mime, size, new Date().toISOString());
      return this.getAttachment(Number(result.lastInsertRowid));
    },
    getAttachment(id) {
      const row = one(`
        SELECT a.*, u.name AS uploader FROM attachments a JOIN users u ON u.id = a.user_id WHERE a.id = ?
      `, id);
      if (!row) return null;
      return {
        id: row.id,
        taskId: row.task_id,
        userId: row.user_id,
        uploader: row.uploader,
        fileName: row.file_name,
        storedName: row.stored_name,
        mime: row.mime,
        size: row.size,
        createdAt: row.created_at,
      };
    },
    listAttachments(taskId) {
      return db.prepare(`
        SELECT a.*, u.name AS uploader FROM attachments a JOIN users u ON u.id = a.user_id
        WHERE a.task_id = ? ORDER BY a.id ASC
      `).all(taskId).map((row) => ({
        id: row.id,
        taskId: row.task_id,
        userId: row.user_id,
        uploader: row.uploader,
        fileName: row.file_name,
        mime: row.mime,
        size: row.size,
        createdAt: row.created_at,
      }));
    },

    // ---------- messages (แชท) ----------
    listMessages({ after = null, limit = 50 } = {}) {
      const rows = after === null
        ? db.prepare('SELECT * FROM (SELECT * FROM messages ORDER BY id DESC LIMIT ?) ORDER BY id ASC').all(limit)
        : db.prepare('SELECT * FROM messages WHERE id > ? ORDER BY id ASC LIMIT ?').all(after, limit);
      return rows.map(toMessage);
    },
    addMessage({ userId = null, author, avatar, body = '', sticker = null }) {
      const result = db.prepare(`
        INSERT INTO messages (user_id, author, avatar, body, sticker, created_at) VALUES (?, ?, ?, ?, ?, ?)
      `).run(userId, author, avatar, body, sticker, new Date().toISOString());
      const row = one('SELECT * FROM messages WHERE id = ?', Number(result.lastInsertRowid));
      return toMessage(row);
    },

    // ---------- push subscriptions ----------
    listSubscriptions(userIds = null) {
      const rows = Array.isArray(userIds)
        ? (userIds.length === 0 ? [] : db.prepare(
          `SELECT * FROM push_subscriptions WHERE user_id IN (${userIds.map(() => '?').join(',')})`,
        ).all(...userIds))
        : db.prepare('SELECT * FROM push_subscriptions').all();
      return rows.map((row) => ({
        endpoint: row.endpoint,
        userId: row.user_id,
        keys: { p256dh: row.p256dh, auth: row.auth },
        expirationTime: row.expiration_time ?? null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
    },
    countSubscriptions(userId = null) {
      if (userId === null) return db.prepare('SELECT COUNT(*) AS total FROM push_subscriptions').get().total;
      return db.prepare('SELECT COUNT(*) AS total FROM push_subscriptions WHERE user_id = ?').get(userId).total;
    },
    saveSubscription(userId, sub, userAgent = null) {
      const now = new Date().toISOString();
      const exists = Boolean(one('SELECT endpoint FROM push_subscriptions WHERE endpoint = ?', sub.endpoint));
      if (exists) {
        db.prepare(`
          UPDATE push_subscriptions SET user_id = ?, p256dh = ?, auth = ?, expiration_time = ?, user_agent = ?, updated_at = ?
          WHERE endpoint = ?
        `).run(userId, sub.keys.p256dh, sub.keys.auth, sub.expirationTime ?? null, userAgent, now, sub.endpoint);
      } else {
        db.prepare(`
          INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, expiration_time, user_agent, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(sub.endpoint, userId, sub.keys.p256dh, sub.keys.auth, sub.expirationTime ?? null, userAgent, now, now);
      }
      return { created: !exists, deviceCount: this.countSubscriptions(userId) };
    },
    deleteSubscription(endpoint) {
      return db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint).changes > 0;
    },
    deleteSubscriptions(endpoints) {
      if (endpoints.length === 0) return 0;
      db.exec('BEGIN');
      let removed = 0;
      try {
        const stmt = db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?');
        for (const endpoint of endpoints) removed += stmt.run(endpoint).changes;
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return removed;
    },

    // ---------- settings ----------
    getSetting(key, fallback = null) {
      const row = one('SELECT value FROM settings WHERE key = ?', key);
      return row ? row.value : fallback;
    },
    setSetting(key, value) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, String(value));
    },

    newId() {
      return randomUUID();
    },
  };
}
