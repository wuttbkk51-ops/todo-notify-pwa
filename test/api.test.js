import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { createStore } from '../src/store.js';

let dir;
let server;
let baseUrl;
let store;
let sent;

const keys = { p256dh: 'BOr7b2xQ2m0d4i1q9m3q6c7x8y', auth: '5x9y2m4k7p1q' };
const subBody = (name) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys });

async function request(pathname, { method = 'GET', body, rawBody, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (rawBody !== undefined) {
    init.body = rawBody;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${pathname}`, init);
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { res, data };
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'todo-notify-api-'));
  store = await createStore(dir);
  sent = [];
  const push = {
    publicKey: 'test-public-key',
    notifyAll: async (payload) => {
      sent.push(payload);
      const total = store.countSubscriptions();
      return { sent: total, failed: 0, removed: 0, total };
    },
  };
  const app = createApp({ store, push });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  store.close();
  await rm(dir, { recursive: true, force: true });
});

test('GET /api/config และไฟล์หน้าเว็บถูกเสิร์ฟพร้อม cache header', async () => {
  const { res, data } = await request('/api/config');
  assert.equal(res.status, 200);
  assert.equal(data.publicKey, 'test-public-key');

  const html = await fetch(`${baseUrl}/`);
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type'), /text\/html/);
  assert.match(await html.text(), /i Love My Jobs/);

  const sw = await fetch(`${baseUrl}/sw.js`);
  assert.equal(sw.status, 200);
  assert.equal(sw.headers.get('cache-control'), 'no-cache');

  const manifest = await fetch(`${baseUrl}/manifest.webmanifest`);
  assert.equal(manifest.status, 200);
  assert.equal((await manifest.json()).display, 'standalone');

  const bulma = await fetch(`${baseUrl}/vendor/bulma.min.css`);
  assert.equal(bulma.status, 200);
  assert.match(bulma.headers.get('content-type'), /text\/css/);

  const icon = await fetch(`${baseUrl}/assets/icons/icon-192.png`);
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/png');
});

test('POST /api/tasks: ตรวจชื่องานและปฏิเสธ JSON เสีย', async () => {
  for (const body of [{}, { title: '   ' }, { title: 'ก'.repeat(201) }, { title: 123 }]) {
    const { res, data } = await request('/api/tasks', { method: 'POST', body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.ok(data.error);
  }

  const bad = await request('/api/tasks', {
    method: 'POST',
    rawBody: '{bad',
    headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(bad.res.status, 400);

  const unknown = await request('/api/does-not-exist');
  assert.equal(unknown.res.status, 404);
  assert.ok(unknown.data.error);
  assert.equal(sent.length, 0);
});

test('subscriptions: ลงทะเบียนไม่ซ้ำ ปฏิเสธ endpoint แปลกปลอม และลบได้', async () => {
  let { res, data } = await request('/api/subscriptions', { method: 'POST', body: subBody('api-1') });
  assert.equal(res.status, 201);
  assert.deepEqual(data, { created: true, deviceCount: 1 });

  ({ res, data } = await request('/api/subscriptions', { method: 'POST', body: subBody('api-1') }));
  assert.equal(res.status, 200);
  assert.deepEqual(data, { created: false, deviceCount: 1 });

  ({ res } = await request('/api/subscriptions', {
    method: 'POST',
    body: { endpoint: 'https://evil.example/push', keys },
  }));
  assert.equal(res.status, 400);

  ({ res, data } = await request('/api/subscriptions', { method: 'POST', body: subBody('api-2') }));
  assert.equal(res.status, 201);
  assert.equal(data.deviceCount, 2);

  ({ res, data } = await request('/api/subscriptions', {
    method: 'DELETE',
    body: { endpoint: subBody('api-2').endpoint },
  }));
  assert.equal(res.status, 200);
  assert.deepEqual(data, { removed: true, deviceCount: 1 });

  ({ res } = await request('/api/subscriptions', { method: 'DELETE', body: {} }));
  assert.equal(res.status, 400);
});

test('tasks: เพิ่มงานแล้วยิงแจ้งเตือน ติ๊กเสร็จ และลบ', async () => {
  let { res, data } = await request('/api/tasks', { method: 'POST', body: { title: '  ส่งรายงาน  ' } });
  assert.equal(res.status, 201);
  assert.equal(data.task.title, 'ส่งรายงาน');
  assert.equal(data.task.done, false);
  assert.equal(data.notify.total, 1);
  assert.equal(data.notify.sent, 1);
  assert.equal(data.deviceCount, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, 'มีงานใหม่');
  assert.equal(sent[0].body, 'ส่งรายงาน');
  const id = data.task.id;

  ({ res, data } = await request('/api/tasks'));
  assert.equal(data.tasks.length, 1);
  assert.equal(data.tasks[0].id, id);

  ({ res, data } = await request(`/api/tasks/${id}`, { method: 'PATCH', body: { done: true } }));
  assert.equal(res.status, 200);
  assert.equal(data.task.done, true);

  ({ res } = await request(`/api/tasks/${id}`, { method: 'PATCH', body: { done: 'yes' } }));
  assert.equal(res.status, 400);

  ({ res } = await request('/api/tasks/ไม่มีจริง', { method: 'PATCH', body: { done: true } }));
  assert.equal(res.status, 404);

  ({ res } = await request(`/api/tasks/${id}`, { method: 'DELETE' }));
  assert.equal(res.status, 204);
  ({ res } = await request(`/api/tasks/${id}`, { method: 'DELETE' }));
  assert.equal(res.status, 404);

  ({ data } = await request('/api/tasks'));
  assert.deepEqual(data.tasks, []);
});

test('GET /api/chat/catalog และไฟล์สติกเกอร์ถูกเสิร์ฟ', async () => {
  const { res, data } = await request('/api/chat/catalog');
  assert.equal(res.status, 200);
  assert.ok(data.avatars.length >= 12);
  assert.ok(data.stickers.length >= 20);
  assert.ok(data.stickers.every((sticker) => sticker.src.startsWith('/stickers/')));

  const sticker = await fetch(`${baseUrl}${data.stickers[0].src}`);
  assert.equal(sticker.status, 200);
  assert.equal(sticker.headers.get('content-type'), 'image/png');
});

test('messages: ตรวจข้อมูล ส่ง push และดึงเฉพาะข้อความใหม่หลัง after', async () => {
  const beforeCount = sent.length;
  const invalid = [
    {},
    { author: '', avatar: 'cat', body: 'x' },
    { author: 'ก'.repeat(41), avatar: 'cat', body: 'x' },
    { author: 'มิ้น', avatar: 'unknown', body: 'x' },
    { author: 'มิ้น', avatar: 'cat', body: '' },
    { author: 'มิ้น', avatar: 'cat', body: 'ก'.repeat(1001) },
    { author: 'มิ้น', avatar: 'cat', body: '', sticker: 'not-real' },
  ];
  for (const body of invalid) {
    const { res, data } = await request('/api/messages', { method: 'POST', body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.ok(data.error);
  }
  assert.equal(sent.length, beforeCount);

  let { res, data } = await request('/api/messages', {
    method: 'POST',
    body: { author: ' มิ้น ', avatar: 'cat', body: ' สวัสดี ' },
  });
  assert.equal(res.status, 201);
  assert.equal(data.message.author, 'มิ้น');
  assert.equal(data.message.body, 'สวัสดี');
  assert.equal(data.message.sticker, null);
  assert.equal(sent.length, beforeCount + 1);
  assert.equal(sent.at(-1).title, 'ข้อความใหม่จาก มิ้น');
  assert.equal(sent.at(-1).body, 'สวัสดี');
  assert.equal(sent.at(-1).url, `/?tab=chat&message=${data.message.id}`);
  const firstId = data.message.id;

  // ส่งสติกเกอร์อย่างเดียวได้ (ไม่ต้องมี body)
  ({ res, data } = await request('/api/messages', {
    method: 'POST',
    body: { author: 'โจ', avatar: 'fox', body: '', sticker: 'rocket' },
  }));
  assert.equal(res.status, 201);
  assert.equal(data.message.sticker, 'rocket');
  assert.equal(sent.at(-1).title, 'ข้อความใหม่จาก โจ');
  assert.match(sent.at(-1).body, /สติกเกอร์/);

  ({ res, data } = await request('/api/messages'));
  assert.equal(res.status, 200);
  assert.deepEqual(data.messages.map((msg) => msg.body), ['สวัสดี', '']);

  ({ data } = await request(`/api/messages?after=${firstId}`));
  assert.equal(data.messages.length, 1);
  assert.equal(data.messages[0].sticker, 'rocket');

  ({ res } = await request('/api/messages?after=abc'));
  assert.equal(res.status, 400);
});

test('POST /api/notifications/test ส่งแจ้งเตือนทดสอบไปทุกอุปกรณ์', async () => {
  const beforeCount = sent.length;
  const { res, data } = await request('/api/notifications/test', { method: 'POST' });
  assert.equal(res.status, 200);
  assert.equal(data.notify.total, 1);
  assert.equal(data.deviceCount, 1);
  assert.equal(sent.length, beforeCount + 1);
  assert.equal(sent.at(-1).title, 'ทดสอบการแจ้งเตือน');
});
