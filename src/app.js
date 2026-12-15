// เส้นทาง HTTP และ API ของแอป (รับ dependency เข้ามาเพื่อให้เทสได้ง่าย)
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeSubscription } from './push.js';
import { AVATARS, STICKERS, MAX_BODY, normalizeMessage, describeForPush } from './chat.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PUBLIC_DIR = path.join(root, 'public');
const BULMA_CSS = path.join(root, 'node_modules', 'bulma', 'css', 'bulma.min.css');
const MAX_TITLE = 200;

export function createApp({ store, push, publicDir = DEFAULT_PUBLIC_DIR }) {
  if (!store || !push) throw new Error('ต้องระบุ store และ push');

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/config', (req, res) => {
    res.json({ publicKey: push.publicKey, deviceCount: store.countSubscriptions() });
  });

  app.get('/api/tasks', (req, res) => {
    res.json({ tasks: store.listTasks(), deviceCount: store.countSubscriptions() });
  });

  // เพิ่มงานใหม่ แล้วส่งแจ้งเตือนไปทุกอุปกรณ์ที่ลงทะเบียนไว้
  app.post('/api/tasks', async (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title || title.length > MAX_TITLE) {
      return res.status(400).json({ error: `กรุณาพิมพ์ชื่องาน 1-${MAX_TITLE} ตัวอักษร` });
    }
    const task = await store.addTask(title);
    const notify = await push.notifyAll({
      title: 'มีงานใหม่',
      body: task.title,
      url: '/',
      tag: `task-${task.id}`,
    });
    return res.status(201).json({ task, notify, deviceCount: store.countSubscriptions() });
  });

  app.patch('/api/tasks/:id', async (req, res) => {
    if (typeof req.body?.done !== 'boolean') {
      return res.status(400).json({ error: 'ต้องส่งค่า done เป็น true หรือ false' });
    }
    const task = await store.setTaskDone(req.params.id, req.body.done);
    if (!task) return res.status(404).json({ error: 'ไม่พบงานนี้' });
    return res.json({ task });
  });

  app.delete('/api/tasks/:id', async (req, res) => {
    const deleted = await store.deleteTask(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'ไม่พบงานนี้' });
    return res.status(204).end();
  });

  app.post('/api/subscriptions', async (req, res) => {
    const result = normalizeSubscription(req.body);
    if (!result.ok) return res.status(400).json({ error: result.error });
    const saved = await store.saveSubscription(result.value);
    return res.status(saved.created ? 201 : 200).json(saved);
  });

  app.delete('/api/subscriptions', async (req, res) => {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== 'string' || !endpoint) {
      return res.status(400).json({ error: 'ต้องระบุ endpoint' });
    }
    return res.json(await store.deleteSubscription(endpoint));
  });

  app.get('/api/chat/catalog', (req, res) => {
    res.json({ avatars: AVATARS, stickers: STICKERS, maxAuthor: 40, maxBody: MAX_BODY });
  });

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

  // บันทึกข้อความแชท แล้วส่งแจ้งเตือนไปทุกอุปกรณ์
  app.post('/api/messages', async (req, res) => {
    const result = normalizeMessage(req.body);
    if (!result.ok) return res.status(400).json({ error: result.error });
    const message = store.addMessage(result.value);
    const notify = await push.notifyAll({
      title: `ข้อความใหม่จาก ${message.author}`,
      body: describeForPush(message),
      url: `/?tab=chat&message=${message.id}`,
      tag: `chat-${message.id}`,
    });
    return res.status(201).json({ message, notify, deviceCount: store.countSubscriptions() });
  });

  app.post('/api/notifications/test', async (req, res) => {
    const notify = await push.notifyAll({
      title: 'ทดสอบการแจ้งเตือน',
      body: 'ระบบแจ้งเตือนทำงานปกติ',
      url: '/',
      tag: `test-${Date.now()}`,
    });
    return res.json({ notify, deviceCount: store.countSubscriptions() });
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'ไม่พบ API นี้' }));

  // หน้าเว็บและไฟล์ PWA (Bulma อ่านจาก node_modules โดยตรง ไม่แก้ไฟล์ vendor)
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
