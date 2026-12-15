// เส้นทาง HTTP และ API ของระบบประสานงานทีม
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { normalizeSubscription } from './push.js';
import {
  AVATARS,
  STICKERS,
  MAX_BODY as MAX_CHAT_BODY,
  isValidAvatar,
  normalizeChatBody,
  describeForPush,
} from './chat.js';
import {
  canSeeTask,
  canSeeComment,
  listTasksForUser,
  createTask,
  claimTask,
  updateTask,
  returnTask,
  addComment,
  summaryReport,
} from './tasks.js';
import {
  SESSION_COOKIE,
  hashPin,
  verifyPin,
  isValidPin,
  hashToken,
  createSessionToken,
  sessionExpiry,
  parseCookies,
  isSecureRequest,
  setSessionCookie,
  clearSessionCookie,
  publicUser,
} from './auth.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PUBLIC_DIR = path.join(root, 'public');
const BULMA_CSS = path.join(root, 'node_modules', 'bulma', 'css', 'bulma.min.css');
const MAX_TITLE = 200;
const MAX_NAME = 40;

// multer เก็บไฟล์ในหน่วยความจำก่อน ตรวจสิทธิ์ผ่านแล้วค่อยเขียนลง disk
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.mimetype)) {
      cb(Object.assign(new Error('รองรับเฉพาะไฟล์รูป jpeg, png, webp, gif'), { status: 400 }));
      return;
    }
    cb(null, true);
  },
});

const IMAGE_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };

// ช่องโหว่ XSS ถูกกันที่ฝั่ง client ด้วย textContent แต่ยังตรวจชื่อ/ข้อความฝั่งเซิร์ฟเวอร์
const trimmed = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export function createApp({ store, push, publicDir = DEFAULT_PUBLIC_DIR, uploadsDir = null }) {
  if (!store || !push) throw new Error('ต้องระบุ store และ push');

  const uploadDir = uploadsDir || path.join(path.dirname(store.file), 'uploads');

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  const ctx = { store, push };
  const issueSession = (req, res, userId) => {
    const token = createSessionToken();
    store.createSession(hashToken(token), userId, sessionExpiry());
    setSessionCookie(res, token, isSecureRequest(req));
  };
  const loadSession = (req) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token) return null;
    return store.findSessionUser(hashToken(token), new Date().toISOString());
  };

  // ---------- public ----------
  app.get('/api/config', (req, res) => {
    res.json({ publicKey: push.publicKey, deviceCount: store.countSubscriptions() });
  });

  app.get('/api/chat/catalog', (req, res) => {
    res.json({ avatars: AVATARS, stickers: STICKERS, maxBody: MAX_CHAT_BODY });
  });

  app.get('/api/auth/users', (req, res) => {
    const users = store.listUsers().map((user) => ({
      id: user.id,
      name: user.name,
      deptName: user.deptName,
      role: user.role,
      avatar: user.avatar,
      needsSetup: !user.pinHash,
    }));
    res.json({ users });
  });

  // ตั้ง PIN ครั้งแรก (เฉพาะคนที่ยังไม่มี PIN เช่น Admin เริ่มต้น)
  app.post('/api/auth/setup', (req, res) => {
    const user = store.getUser(Number(req.body?.userId));
    if (!user) return res.status(404).json({ error: 'ไม่พบผู้ใช้นี้' });
    if (user.pinHash) return res.status(409).json({ error: 'ผู้ใช้นี้ตั้ง PIN แล้ว กรุณาเข้าสู่ระบบ' });
    if (!isValidPin(req.body?.pin)) return res.status(400).json({ error: 'PIN ต้องเป็นตัวเลข 4-6 หลัก' });
    const { hash, salt } = hashPin(req.body.pin);
    store.updateUser(user.id, { pinHash: hash, pinSalt: salt });
    issueSession(req, res, user.id);
    return res.json({ user: publicUser(store.getUser(user.id)) });
  });

  app.post('/api/auth/login', (req, res) => {
    const user = store.getUser(Number(req.body?.userId));
    if (!user) return res.status(404).json({ error: 'ไม่พบผู้ใช้นี้' });
    if (!user.pinHash) return res.status(409).json({ error: 'ผู้ใช้นี้ยังไม่ได้ตั้ง PIN' });
    if (!verifyPin(String(req.body?.pin ?? ''), user.pinHash, user.pinSalt)) {
      return res.status(401).json({ error: 'PIN ไม่ถูกต้อง' });
    }
    issueSession(req, res, user.id);
    return res.json({ user: publicUser(user) });
  });

  // ---------- ต้อง login ----------
  const requireAuth = (req, res, next) => {
    const user = loadSession(req);
    if (!user) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อน' });
    req.user = user;
    req.tokenHash = hashToken(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    next();
  };
  app.use('/api', requireAuth);

  const requireAdmin = (req, res, next) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'ทำได้เฉพาะ admin' });
    next();
  };

  app.get('/api/auth/me', (req, res) => {
    res.json({
      user: publicUser(req.user),
      departments: store.listDepartments(),
      inboxRemindHours: req.user.role === 'admin'
        ? Number(store.getSetting('inbox_remind_hours', '4')) || 4
        : null,
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    store.deleteSession(req.tokenHash);
    clearSessionCookie(res, isSecureRequest(req));
    res.json({ ok: true });
  });

  app.patch('/api/me', (req, res) => {
    const { avatar, notifyPrefs } = req.body || {};
    if (avatar !== undefined) {
      if (!isValidAvatar(avatar)) return res.status(400).json({ error: 'avatar ไม่ถูกต้อง' });
      store.updateUser(req.user.id, { avatar });
    }
    if (notifyPrefs !== undefined) {
      if (typeof notifyPrefs !== 'object' || notifyPrefs === null) {
        return res.status(400).json({ error: 'notifyPrefs ไม่ถูกต้อง' });
      }
      store.setNotifyPrefs(req.user.id, notifyPrefs);
    }
    return res.json({ user: publicUser(store.getUser(req.user.id)) });
  });

  // ---------- users / departments (admin) ----------
  app.get('/api/users', (req, res) => {
    res.json({
      users: store.listUsers().map((user) => ({ ...publicUser(user), hasPin: Boolean(user.pinHash) })),
    });
  });

  app.post('/api/users', requireAdmin, (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > MAX_NAME) return res.status(400).json({ error: `ชื่อต้องมี 1-${MAX_NAME} ตัวอักษร` });
    if (store.getUserByName(name)) return res.status(409).json({ error: 'มีชื่อนี้อยู่แล้ว' });
    const deptId = Number(req.body?.deptId);
    if (!store.listDepartments().some((d) => d.id === deptId)) return res.status(400).json({ error: 'ไม่พบแผนกนี้' });
    const role = req.body?.role === 'admin' ? 'admin' : 'member';
    const avatar = req.body?.avatar ?? 'cat';
    if (!isValidAvatar(avatar)) return res.status(400).json({ error: 'avatar ไม่ถูกต้อง' });
    let pin = { pinHash: null, pinSalt: null };
    if (req.body?.pin !== undefined && req.body.pin !== '') {
      if (!isValidPin(req.body.pin)) return res.status(400).json({ error: 'PIN ต้องเป็นตัวเลข 4-6 หลัก' });
      const hashed = hashPin(req.body.pin);
      pin = { pinHash: hashed.hash, pinSalt: hashed.salt };
    }
    const user = store.createUser({ name, deptId, role, avatar, ...pin });
    return res.status(201).json({ user: publicUser(user) });
  });

  app.patch('/api/users/:id', requireAdmin, (req, res) => {
    const target = store.getUser(Number(req.params.id));
    if (!target) return res.status(404).json({ error: 'ไม่พบผู้ใช้นี้' });
    const patch = {};
    if (req.body?.name !== undefined) {
      const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
      if (!name || name.length > MAX_NAME) return res.status(400).json({ error: `ชื่อต้องมี 1-${MAX_NAME} ตัวอักษร` });
      const existing = store.getUserByName(name);
      if (existing && existing.id !== target.id) return res.status(409).json({ error: 'มีชื่อนี้อยู่แล้ว' });
      patch.name = name;
    }
    if (req.body?.deptId !== undefined) {
      const deptId = Number(req.body.deptId);
      if (!store.listDepartments().some((d) => d.id === deptId)) return res.status(400).json({ error: 'ไม่พบแผนกนี้' });
      patch.deptId = deptId;
    }
    if (req.body?.role !== undefined) {
      if (!['admin', 'member'].includes(req.body.role)) return res.status(400).json({ error: 'role ไม่ถูกต้อง' });
      if (target.role === 'admin' && req.body.role === 'member') {
        const admins = store.listUsers().filter((u) => u.role === 'admin').length;
        if (admins <= 1) return res.status(400).json({ error: 'ต้องมี admin อย่างน้อย 1 คน' });
      }
      patch.role = req.body.role;
    }
    if (req.body?.avatar !== undefined) {
      if (!isValidAvatar(req.body.avatar)) return res.status(400).json({ error: 'avatar ไม่ถูกต้อง' });
      patch.avatar = req.body.avatar;
    }
    if (req.body?.pin !== undefined) {
      if (!isValidPin(req.body.pin)) return res.status(400).json({ error: 'PIN ต้องเป็นตัวเลข 4-6 หลัก' });
      const hashed = hashPin(req.body.pin);
      patch.pinHash = hashed.hash;
      patch.pinSalt = hashed.salt;
    }
    return res.json({ user: publicUser(store.updateUser(target.id, patch)) });
  });

  app.get('/api/departments', (req, res) => {
    res.json({ departments: store.listDepartments() });
  });

  app.post('/api/departments', requireAdmin, (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > MAX_NAME) return res.status(400).json({ error: `ชื่อแผนกต้องมี 1-${MAX_NAME} ตัวอักษร` });
    if (store.listDepartments().some((d) => d.name === name)) return res.status(409).json({ error: 'มีแผนกนี้อยู่แล้ว' });
    return res.status(201).json({ department: store.addDepartment(name) });
  });

  // ---------- tasks ----------
  const findVisibleTask = (req) => {
    const task = store.getTask(req.params.id);
    if (!task || !canSeeTask(req.user, task)) return null;
    return task;
  };

  app.get('/api/tasks', (req, res) => {
    const view = typeof req.query.view === 'string' ? req.query.view : 'all';
    const tasks = listTasksForUser(req.user, { view, deptId: req.query.dept }, store);
    res.json({ tasks });
  });

  app.post('/api/tasks', async (req, res) => {
    const result = await createTask(ctx, req.user, req.body);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.status(201).json({ task: result.task, notify: result.notify });
  });

  // รายละเอียดงาน: คอมเมนต์ (กรอง dept_only) ไฟล์แนบ และ activity ของงานนั้น
  app.get('/api/tasks/:id', (req, res) => {
    const task = findVisibleTask(req);
    if (!task) return res.status(404).json({ error: 'ไม่พบงานนี้' });
    const comments = store.listComments(task.id).filter((comment) => canSeeComment(req.user, task, comment));
    const attachments = store.listAttachments(task.id);
    const activity = store.listActivity(500).filter((item) => item.taskId === task.id);
    return res.json({ task, comments, attachments, activity });
  });

  app.patch('/api/tasks/:id', async (req, res) => {
    const result = await updateTask(ctx, req.user, req.params.id, req.body);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.json({ task: result.task, notify: result.notify });
  });

  app.post('/api/tasks/:id/claim', async (req, res) => {
    const result = await claimTask(ctx, req.user, req.params.id);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.json({ task: result.task, notify: result.notify });
  });

  app.post('/api/tasks/:id/return', async (req, res) => {
    const result = await returnTask(ctx, req.user, req.params.id);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.json({ task: result.task, notify: result.notify });
  });

  app.post('/api/tasks/:id/comments', async (req, res) => {
    const task = findVisibleTask(req);
    if (!task) return res.status(404).json({ error: 'ไม่พบงานนี้' });
    const result = await addComment(ctx, req.user, task, req.body);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.status(201).json({ comment: result.comment, notify: result.notify });
  });

  app.post('/api/tasks/:id/attachments', (req, res, next) => {
    imageUpload.single('file')(req, res, async (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'ไฟล์ใหญ่เกิน 5MB' });
        return res.status(err.status || 400).json({ error: err.message || 'อัปโหลดไม่สำเร็จ' });
      }
      try {
        const task = findVisibleTask(req);
        if (!task) return res.status(404).json({ error: 'ไม่พบงานนี้' });
        if (!req.file) return res.status(400).json({ error: 'กรุณาเลือกไฟล์รูป' });

        await mkdir(uploadDir, { recursive: true });
        const storedName = `${randomUUID()}${IMAGE_EXT[req.file.mimetype] || ''}`;
        await writeFile(path.join(uploadDir, storedName), req.file.buffer);
        const attachment = store.addAttachment({
          taskId: task.id,
          userId: req.user.id,
          fileName: path.basename(req.file.originalname || 'image').slice(0, 120),
          storedName,
          mime: req.file.mimetype,
          size: req.file.size,
        });
        store.addActivity({ taskId: task.id, userId: req.user.id, action: 'attached', meta: { attachmentId: attachment.id } });
        return res.status(201).json({ attachment });
      } catch (inner) {
        return next(inner);
      }
      return undefined;
    });
  });

  app.get('/api/attachments/:id', (req, res) => {
    const attachment = store.getAttachment(Number(req.params.id));
    if (!attachment) return res.status(404).json({ error: 'ไม่พบไฟล์นี้' });
    const task = store.getTask(attachment.taskId);
    if (!task || !canSeeTask(req.user, task)) return res.status(404).json({ error: 'ไม่พบไฟล์นี้' });
    res.type(attachment.mime);
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`);
    return res.sendFile(path.resolve(uploadDir, attachment.storedName));
  });

  // ---------- feed ----------
  app.get('/api/feed', (req, res) => {
    const tasksById = new Map(store.listTasks().map((task) => [task.id, task]));
    const visibleTask = (taskId) => {
      const task = tasksById.get(taskId);
      return task && canSeeTask(req.user, task) ? task : null;
    };
    const activities = store.listActivity(100)
      .filter((item) => !item.taskId || visibleTask(item.taskId))
      .slice(0, 40);
    const comments = store.listRecentComments(100)
      .filter((comment) => {
        const task = visibleTask(comment.taskId);
        return task && canSeeComment(req.user, task, comment);
      })
      .slice(0, 40);
    res.json({ activities, comments });
  });

  app.get('/api/reports/summary', (req, res) => {
    res.json(summaryReport(store, req.user));
  });

  // ---------- แชท ----------
  app.get('/api/messages', (req, res) => {
    const raw = req.query.after;
    let after = null;
    if (raw !== undefined && raw !== '') {
      const value = Number(raw);
      if (!Number.isInteger(value) || value < 0) {
        return res.status(400).json({ error: 'after ต้องเป็นตัวเลขจำนวนเต็ม' });
      }
      after = value;
    }
    return res.json({ messages: store.listMessages({ after }) });
  });

  app.post('/api/messages', async (req, res) => {
    const result = normalizeChatBody(req.body);
    if (!result.ok) return res.status(400).json({ error: result.error });
    const user = req.user;
    const message = store.addMessage({
      userId: user.id,
      author: user.name,
      avatar: isValidAvatar(user.avatar) ? user.avatar : 'cat',
      ...result.value,
    });
    const recipients = store.listUsers().filter((item) => item.id !== user.id).map((item) => item.id);
    const notify = await push.notifyUsers(
      recipients,
      {
        title: `ข้อความใหม่จาก ${message.author}`,
        body: describeForPush(message),
        url: `/?page=feed&tab=chat&message=${message.id}`,
        tag: `chat-${message.id}`,
      },
      { category: 'chat' },
    );
    return res.status(201).json({ message, notify });
  });

  // ---------- settings (admin) ----------
  app.get('/api/settings', requireAdmin, (req, res) => {
    res.json({ inboxRemindHours: Number(store.getSetting('inbox_remind_hours', '4')) || 4 });
  });

  app.put('/api/settings', requireAdmin, (req, res) => {
    const hours = Number(req.body?.inboxRemindHours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
      return res.status(400).json({ error: 'ชั่วโมงเตือนต้องเป็นจำนวนเต็ม 1-168' });
    }
    store.setSetting('inbox_remind_hours', String(hours));
    return res.json({ inboxRemindHours: hours });
  });

  // ---------- push ----------
  app.post('/api/subscriptions', (req, res) => {
    const result = normalizeSubscription(req.body);
    if (!result.ok) return res.status(400).json({ error: result.error });
    const saved = store.saveSubscription(req.user.id, result.value, trimmed(req.headers['user-agent'], 200) || null);
    return res.status(saved.created ? 201 : 200).json(saved);
  });

  app.delete('/api/subscriptions', (req, res) => {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== 'string' || !endpoint) {
      return res.status(400).json({ error: 'ต้องระบุ endpoint' });
    }
    const own = store.listSubscriptions([req.user.id]).some((sub) => sub.endpoint === endpoint);
    if (!own) return res.status(404).json({ error: 'ไม่พบอุปกรณ์นี้ของคุณ' });
    store.deleteSubscription(endpoint);
    return res.json({ removed: true, deviceCount: store.countSubscriptions(req.user.id) });
  });

  app.post('/api/notifications/test', async (req, res) => {
    const notify = await push.notifyUsers([req.user.id], {
      title: 'ทดสอบการแจ้งเตือน',
      body: 'ระบบแจ้งเตือนทำงานปกติ',
      url: '/',
      tag: `test-${Date.now()}`,
    });
    return res.json({ notify, deviceCount: store.countSubscriptions(req.user.id) });
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'ไม่พบ API นี้' }));

  // ---------- ไฟล์หน้าเว็บ ----------
  app.get('/vendor/bulma.min.css', (req, res) => res.sendFile(BULMA_CSS));
  // ไอคอนเสิร์ฟใต้ /assets/icons เพราะ nginx ของ Plesk จัดการ path /icons เอง
  app.use('/assets/icons', express.static(path.join(publicDir, 'icons')));
  app.use(
    express.static(publicDir, {
      setHeaders(res, filePath) {
        const name = path.basename(filePath);
        if (name === 'sw.js' || name === 'manifest.webmanifest' || name === 'index.html') {
          res.set('Cache-Control', 'no-cache');
        }
      },
    }),
  );

  // จัดการ error ทั้งหมดเป็น JSON
  app.use((err, req, res, next) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON ไม่ถูกต้อง' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'ข้อมูลใหญ่เกินไป' });
    console.error(err);
    return res.status(500).json({ error: 'เซิร์ฟเวอร์ผิดพลาด' });
  });

  return app;
}

// ใช้ลบไฟล์อัปโหลดที่ไม่ผ่านการตรวจ (สำหรับเทส/อนาคต)
export async function removeUploadedFile(filePath) {
  await rm(filePath, { force: true });
}
