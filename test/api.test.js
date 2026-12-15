import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { createStore } from '../src/store.js';

let dir;
let uploadsDir;
let server;
let baseUrl;
let store;
let sent;
let admin;
let shop;
let tech;
let office;

const PIN = '1234';
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function request(pathname, { method = 'GET', body, cookie, form } = {}) {
  const headers = {};
  const init = { method, headers };
  if (cookie) headers.Cookie = cookie;
  if (form) {
    init.body = form;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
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

const cookieOf = (res) => {
  const raw = res.headers.getSetCookie?.()[0] || '';
  return raw.split(';')[0];
};

async function login(userId, pin = PIN) {
  const { res } = await request('/api/auth/login', { method: 'POST', body: { userId, pin } });
  assert.equal(res.status, 200);
  return cookieOf(res);
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'i-love-my-jobs-api-'));
  uploadsDir = path.join(dir, 'uploads');
  store = await createStore(dir);
  sent = [];
  // stub จำลองการกรอง pref เหมือน push service จริง
  const push = {
    publicKey: 'test-public-key',
    notifyUsers: async (userIds, payload, options = {}) => {
      const allowed = [...new Set(userIds)].filter((id) => {
        const user = store.getUser(id);
        return user && (!options.category || user.notifyPrefs[options.category] !== false);
      });
      sent.push({ userIds: allowed, payload, category: options.category ?? null });
      const total = allowed.length;
      return { sent: total, failed: 0, removed: 0, total };
    },
  };
  const app = createApp({ store, push, uploadsDir });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  // ตั้ง PIN ครั้งแรกของ Admin
  const setup = await request('/api/auth/setup', { method: 'POST', body: { userId: 1, pin: PIN } });
  assert.equal(setup.res.status, 200);
  admin = { id: 1, cookie: cookieOf(setup.res) };

  // admin สร้างผู้ใช้ 3 คน (คนละแผนก) ผ่าน API
  const bodyFor = (name, deptId, pin) => ({ name, deptId, role: 'member', avatar: 'cat', pin });
  let created = await request('/api/users', { method: 'POST', cookie: admin.cookie, body: bodyFor('หน้าร้านหนึ่ง', 3, '1111') });
  assert.equal(created.res.status, 201);
  shop = { id: created.data.user.id, cookie: await login(created.data.user.id, '1111') };

  created = await request('/api/users', { method: 'POST', cookie: admin.cookie, body: bodyFor('ช่างหนึ่ง', 2, '2222') });
  assert.equal(created.res.status, 201);
  tech = { id: created.data.user.id, cookie: await login(created.data.user.id, '2222') };

  created = await request('/api/users', { method: 'POST', cookie: admin.cookie, body: bodyFor('ออฟฟิศหนึ่ง', 1, '3333') });
  assert.equal(created.res.status, 201);
  office = { id: created.data.user.id, cookie: await login(created.data.user.id, '3333') };
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  store.close();
  await rm(dir, { recursive: true, force: true });
});

test('public: config, catalog, ไอคอน, สติกเกอร์ และ API อื่นต้อง login', async () => {
  const config = await request('/api/config');
  assert.equal(config.res.status, 200);
  assert.equal(config.data.publicKey, 'test-public-key');

  const html = await fetch(`${baseUrl}/`);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /i Love My Jobs/);

  const sw = await fetch(`${baseUrl}/sw.js`);
  assert.equal(sw.status, 200);
  assert.equal(sw.headers.get('cache-control'), 'no-cache');

  const manifest = await fetch(`${baseUrl}/manifest.webmanifest`);
  assert.equal((await manifest.json()).display, 'standalone');

  const bulma = await fetch(`${baseUrl}/vendor/bulma.min.css`);
  assert.equal(bulma.status, 200);

  const icon = await fetch(`${baseUrl}/assets/icons/icon-192.png`);
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/png');

  const catalog = await request('/api/chat/catalog');
  assert.equal(catalog.res.status, 200);
  assert.ok(catalog.data.avatars.length >= 12);
  assert.ok(catalog.data.stickers.length >= 20);
  const sticker = await fetch(`${baseUrl}${catalog.data.stickers[0].src}`);
  assert.equal(sticker.status, 200);
  assert.equal(sticker.headers.get('content-type'), 'image/png');

  const users = await request('/api/auth/users');
  assert.equal(users.res.status, 200);
  assert.equal(users.data.users[0].needsSetup, false);
  assert.equal(JSON.stringify(users.data).includes('pin'), false);

  const denied = await request('/api/tasks');
  assert.equal(denied.res.status, 401);
  const badJson = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad',
  });
  assert.equal(badJson.status, 400);
});

test('auth: PIN ผิดถูกปฏิเสธ, me คืนข้อมูลผู้ใช้, logout แล้วใช้ cookie เดิมไม่ได้', async () => {
  const wrong = await request('/api/auth/login', { method: 'POST', body: { userId: 1, pin: '9999' } });
  assert.equal(wrong.res.status, 401);

  const me = await request('/api/auth/me', { cookie: shop.cookie });
  assert.equal(me.res.status, 200);
  assert.equal(me.data.user.name, 'หน้าร้านหนึ่ง');
  assert.equal(me.data.user.deptName, 'หน้าร้าน');
  assert.equal(me.data.user.notifyPrefs.inbox, true);
  assert.equal(me.data.user.pinHash, undefined);

  const temp = await login(office.id, '3333');
  const out = await request('/api/auth/logout', { method: 'POST', cookie: temp });
  assert.equal(out.res.status, 200);
  const again = await request('/api/auth/me', { cookie: temp });
  assert.equal(again.res.status, 401);
});

test('admin: จัดการผู้ใช้/แผนกได้เฉพาะ admin และกัน admin คนสุดท้ายถูกเปลี่ยน role', async () => {
  const forbidden = await request('/api/users', {
    method: 'POST', cookie: shop.cookie, body: { name: 'ไม่มีสิทธิ์', deptId: 1 },
  });
  assert.equal(forbidden.res.status, 403);

  const dup = await request('/api/users', {
    method: 'POST', cookie: admin.cookie, body: { name: 'ช่างหนึ่ง', deptId: 2 },
  });
  assert.equal(dup.res.status, 409);

  const badPin = await request('/api/users', {
    method: 'POST', cookie: admin.cookie, body: { name: 'ทดสอบ', deptId: 2, pin: '12' },
  });
  assert.equal(badPin.res.status, 400);

  const lastAdmin = await request('/api/users/1', {
    method: 'PATCH', cookie: admin.cookie, body: { role: 'member' },
  });
  assert.equal(lastAdmin.res.status, 400);

  const reset = await request(`/api/users/${office.id}`, {
    method: 'PATCH', cookie: admin.cookie, body: { pin: '4321' },
  });
  assert.equal(reset.res.status, 200);
  office.cookie = await login(office.id, '4321');

  const dept = await request('/api/departments', { method: 'POST', cookie: admin.cookie, body: { name: 'คลังสินค้า' } });
  assert.equal(dept.res.status, 201);
  const dupDept = await request('/api/departments', { method: 'POST', cookie: admin.cookie, body: { name: 'คลังสินค้า' } });
  assert.equal(dupDept.res.status, 409);
});

test('visibility: personal/dept/all ตาม scope และ admin เห็นทุกงาน', async () => {
  // personal: เฉพาะหน้าร้านหนึ่ง + admin
  let { res, data } = await request('/api/tasks', {
    method: 'POST', cookie: shop.cookie, body: { title: 'งานส่วนตัว', visibility: 'personal' },
  });
  assert.equal(res.status, 201);
  const personalId = data.task.id;
  assert.equal(data.task.status, 'todo');
  assert.equal(data.task.ownerId, shop.id);

  assert.equal((await request(`/api/tasks/${personalId}`, { cookie: office.cookie })).res.status, 404);
  assert.equal((await request(`/api/tasks/${personalId}`, { cookie: shop.cookie })).res.status, 200);
  assert.equal((await request(`/api/tasks/${personalId}`, { cookie: admin.cookie })).res.status, 200);

  // dept: คนในแผนกเห็น คนนอกแผนกไม่เห็น
  ({ data } = await request('/api/tasks', {
    method: 'POST', cookie: shop.cookie, body: { title: 'งานแผนกหน้าร้าน', visibility: 'dept' },
  }));
  const deptId = data.task.id;
  assert.equal((await request(`/api/tasks/${deptId}`, { cookie: office.cookie })).res.status, 404);
  assert.equal((await request(`/api/tasks/${deptId}`, { cookie: admin.cookie })).res.status, 200);

  // list view=all กรองตาม visibility
  const officeList = await request('/api/tasks?view=all', { cookie: office.cookie });
  assert.equal(officeList.data.tasks.some((t) => t.id === personalId || t.id === deptId), false);
  const adminList = await request('/api/tasks?view=all', { cookie: admin.cookie });
  assert.equal(adminList.data.tasks.some((t) => t.id === personalId), true);

  // validation
  for (const body of [{}, { title: '' }, { title: 'ก'.repeat(201) }, { title: 'x', visibility: 'bad' }, { title: 'x', deptId: 999 }, { title: 'x', dueAt: 'ไม่ใช่เวลา' }]) {
    const bad = await request('/api/tasks', { method: 'POST', cookie: shop.cookie, body });
    assert.equal(bad.res.status, 400, JSON.stringify(body));
  }
  const unknown = await request('/api/tasks/ไม่มีจริง', { cookie: shop.cookie });
  assert.equal(unknown.res.status, 404);
});

test('flow ข้ามแผนก: inbox → รับงาน → doing → done แจ้งผู้ขอ → ตีกลับ', async () => {
  const before = sent.length;
  const { res, data } = await request('/api/tasks', {
    method: 'POST', cookie: shop.cookie,
    body: { title: 'ซ่อมเครื่อง', note: 'ลูกค้าเร่ง', deptId: 2, dueAt: '2026-12-30T10:00:00.000Z' },
  });
  assert.equal(res.status, 201);
  assert.equal(data.task.status, 'inbox');
  assert.equal(data.task.ownerId, null);
  assert.equal(data.task.deptId, 2);
  assert.equal(data.task.requestedByDept, 3);
  assert.equal(sent.length, before + 1);
  assert.deepEqual(sent.at(-1).userIds, [tech.id]);
  assert.equal(sent.at(-1).category, 'inbox');
  const taskId = data.task.id;

  // คนนอกแผนกปลายทางรับงานไม่ได้
  const wrongClaim = await request(`/api/tasks/${taskId}/claim`, { method: 'POST', cookie: shop.cookie });
  assert.equal(wrongClaim.res.status, 403);

  // เปลี่ยนสถานะจาก inbox ตรง ๆ ไม่ได้
  const direct = await request(`/api/tasks/${taskId}`, { method: 'PATCH', cookie: admin.cookie, body: { status: 'doing' } });
  assert.equal(direct.res.status, 400);

  // ช่างกดรับงาน
  const claimed = await request(`/api/tasks/${taskId}/claim`, { method: 'POST', cookie: tech.cookie });
  assert.equal(claimed.res.status, 200);
  assert.equal(claimed.data.task.status, 'todo');
  assert.equal(claimed.data.task.ownerId, tech.id);
  assert.equal(sent.at(-1).category, 'assigned');
  assert.deepEqual(sent.at(-1).userIds, [tech.id]);

  // เปลี่ยน doing → ไม่ push
  const countBeforeMove = sent.length;
  const moving = await request(`/api/tasks/${taskId}`, { method: 'PATCH', cookie: tech.cookie, body: { status: 'doing' } });
  assert.equal(moving.res.status, 200);
  assert.equal(sent.length, countBeforeMove);

  // คนอื่นที่เกี่ยวข้องไม่ได้เป็น owner แก้ไม่ได้ (เห็นงานแต่ไม่มีสิทธิ์)
  const notOwner = await request(`/api/tasks/${taskId}`, { method: 'PATCH', cookie: office.cookie, body: { status: 'done' } });
  assert.equal(notOwner.res.status, 403);

  // เสร็จ → push กลับหาผู้ขอ
  const done = await request(`/api/tasks/${taskId}`, { method: 'PATCH', cookie: tech.cookie, body: { status: 'done' } });
  assert.equal(done.res.status, 200);
  assert.equal(done.data.task.status, 'done');
  assert.ok(done.data.task.completedAt);
  assert.equal(sent.at(-1).category, 'assigned');
  assert.deepEqual(sent.at(-1).userIds, [shop.id]);
  assert.match(sent.at(-1).payload.title, /เสร็จ/);

  // ตีกลับได้เฉพาะผู้ขอ
  const wrongReturn = await request(`/api/tasks/${taskId}/return`, { method: 'POST', cookie: tech.cookie });
  assert.equal(wrongReturn.res.status, 403);
  const returned = await request(`/api/tasks/${taskId}/return`, { method: 'POST', cookie: shop.cookie });
  assert.equal(returned.res.status, 200);
  assert.equal(returned.data.task.status, 'todo');
  assert.equal(returned.data.task.ownerId, tech.id);
  assert.deepEqual(sent.at(-1).userIds, [tech.id]);
  assert.match(sent.at(-1).payload.title, /ตีกลับ/);

  // activity ถูกบันทึก
  const detail = await request(`/api/tasks/${taskId}`, { cookie: admin.cookie });
  const actions = detail.data.activity.map((item) => item.action);
  for (const action of ['created', 'claimed', 'moved', 'completed', 'returned']) {
    assert.ok(actions.includes(action), action);
  }
});

test('คอมเมนต์: dept_only จำกัดแผนก, shared เห็นทั้งทีม, @mention แจ้งเตือน', async () => {
  const { data: created } = await request('/api/tasks', {
    method: 'POST', cookie: shop.cookie, body: { title: 'งานทดสอบคอมเมนต์' },
  });
  const taskId = created.task.id;

  // dept_only ของหน้าร้าน: office เห็นงานแต่ไม่เห็นคอมเมนต์นี้
  let res = await request(`/api/tasks/${taskId}/comments`, {
    method: 'POST', cookie: shop.cookie, body: { body: 'คุยในแผนก', visibility: 'dept_only' },
  });
  assert.equal(res.res.status, 201);

  const shared = await request(`/api/tasks/${taskId}/comments`, {
    method: 'POST', cookie: shop.cookie, body: { body: 'ทุกคนดูได้', visibility: 'shared' },
  });
  assert.equal(shared.res.status, 201);
  assert.equal(shared.data.comment.author, 'หน้าร้านหนึ่ง');

  const forOffice = await request(`/api/tasks/${taskId}`, { cookie: office.cookie });
  assert.deepEqual(forOffice.data.comments.map((c) => c.body), ['ทุกคนดูได้']);
  const forShop = await request(`/api/tasks/${taskId}`, { cookie: shop.cookie });
  assert.equal(forShop.data.comments.length, 2);

  // office พยายามคอมเมนต์ dept_only ในงานแผนกหน้าร้าน → 403 (ไม่ใช่ admin)
  const crossDeptComment = await request(`/api/tasks/${taskId}/comments`, {
    method: 'POST', cookie: office.cookie, body: { body: 'แอบคุย', visibility: 'dept_only' },
  });
  assert.equal(crossDeptComment.res.status, 403);

  // @mention แจ้งเตือนคนที่ถูกกล่าวถึง
  const before = sent.length;
  const mention = await request(`/api/tasks/${taskId}/comments`, {
    method: 'POST', cookie: shop.cookie, body: { body: '@ช่างหนึ่ง ช่วยดูหน่อย' },
  });
  assert.equal(mention.res.status, 201);
  assert.equal(sent.length, before + 1);
  assert.deepEqual(sent.at(-1).userIds, [tech.id]);
  assert.equal(sent.at(-1).category, 'mention');
  assert.match(sent.at(-1).payload.title, /กล่าวถึง/);

  const invalid = await request(`/api/tasks/${taskId}/comments`, {
    method: 'POST', cookie: shop.cookie, body: { body: '' },
  });
  assert.equal(invalid.res.status, 400);
});

test('ไฟล์แนบ: อัปโหลดรูป ตรวจชนิด/สิทธิ์ และดาวน์โหลดได้เฉพาะคนที่เห็นงาน', async () => {
  const { data: created } = await request('/api/tasks', {
    method: 'POST', cookie: shop.cookie, body: { title: 'งานมีรูป', visibility: 'personal' },
  });
  const taskId = created.task.id;

  const form = new FormData();
  form.append('file', new Blob([PNG_1X1], { type: 'image/png' }), 'รูปทดสอบ.png');
  let res = await request(`/api/tasks/${taskId}/attachments`, { method: 'POST', cookie: shop.cookie, form });
  assert.equal(res.res.status, 201);
  assert.equal(res.data.attachment.mime, 'image/png');
  const attachmentId = res.data.attachment.id;

  // คนที่เห็นงาน télécharge ได้
  const own = await fetch(`${baseUrl}/api/attachments/${attachmentId}`, { headers: { Cookie: shop.cookie } });
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await own.arrayBuffer()), PNG_1X1);

  // office ไม่เห็นงาน personal → 404
  const hidden = await request(`/api/attachments/${attachmentId}`, { cookie: office.cookie });
  assert.equal(hidden.res.status, 404);

  // ชนิดไฟล์ไม่รองรับ
  const badForm = new FormData();
  badForm.append('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt');
  res = await request(`/api/tasks/${taskId}/attachments`, { method: 'POST', cookie: shop.cookie, form: badForm });
  assert.equal(res.res.status, 400);
});

test('แชท: ใช้ชื่อ/avatar จาก user ที่ login, push ตาม pref และ ?after=', async () => {
  const before = sent.length;
  let res = await request('/api/messages', {
    method: 'POST', cookie: shop.cookie, body: { body: 'สวัสดีทุกคน', author: 'ปลอม', avatar: 'alien' },
  });
  assert.equal(res.res.status, 201);
  assert.equal(res.data.message.author, 'หน้าร้านหนึ่ง');
  assert.equal(res.data.message.avatar, 'cat');
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1).category, 'chat');
  assert.equal(sent.at(-1).userIds.includes(shop.id), false);
  assert.ok(sent.at(-1).userIds.includes(tech.id));
  const firstId = res.data.message.id;

  // สติกเกอร์อย่างเดียวได้
  res = await request('/api/messages', {
    method: 'POST', cookie: shop.cookie, body: { body: '', sticker: 'rocket' },
  });
  assert.equal(res.res.status, 201);
  assert.match(sent.at(-1).payload.body, /สติกเกอร์/);

  for (const body of [{}, { author: 'x', avatar: 'cat', body: '' }, { body: 'ก'.repeat(1001) }, { body: '', sticker: 'bad' }]) {
    const bad = await request('/api/messages', { method: 'POST', cookie: shop.cookie, body });
    assert.equal(bad.res.status, 400, JSON.stringify(body));
  }

  // ปิดแจ้งเตือนแชทของ office แล้ว office ต้องไม่อยู่ในรายการรับ push
  await request('/api/me', {
    method: 'PATCH', cookie: office.cookie, body: { notifyPrefs: { chat: false } },
  });
  await request('/api/messages', { method: 'POST', cookie: tech.cookie, body: { body: 'ทดสอบ pref' } });
  assert.equal(sent.at(-1).userIds.includes(office.id), false);

  const list = await request('/api/messages', { cookie: shop.cookie });
  assert.equal(list.res.status, 200);
  const after = await request(`/api/messages?after=${firstId}`, { cookie: shop.cookie });
  assert.equal(after.data.messages.every((m) => m.id > firstId), true);
  const badAfter = await request('/api/messages?after=abc', { cookie: shop.cookie });
  assert.equal(badAfter.res.status, 400);

  const publicList = await request('/api/messages');
  assert.equal(publicList.res.status, 401);
});

test('feed, รายงานสรุป, ตั้งค่า admin และทดสอบ push เฉพาะตัวเอง', async () => {
  const feed = await request('/api/feed', { cookie: office.cookie });
  assert.equal(feed.res.status, 200);
  assert.ok(feed.data.activities.length > 0);
  assert.equal(feed.data.comments.some((c) => c.visibility === 'dept_only' && c.taskId), feed.data.comments.some((c) => c.visibility === 'dept_only'));

  const summary = await request('/api/reports/summary', { cookie: admin.cookie });
  assert.equal(summary.res.status, 200);
  assert.ok(summary.data.total >= 3);
  assert.ok(summary.data.byStatus.done >= 0);

  const forbiddenGet = await request('/api/settings', { cookie: office.cookie });
  assert.equal(forbiddenGet.res.status, 403);
  const forbiddenPut = await request('/api/settings', { method: 'PUT', cookie: office.cookie, body: { inboxRemindHours: 2 } });
  assert.equal(forbiddenPut.res.status, 403);
  const badHours = await request('/api/settings', { method: 'PUT', cookie: admin.cookie, body: { inboxRemindHours: 0 } });
  assert.equal(badHours.res.status, 400);
  const okHours = await request('/api/settings', { method: 'PUT', cookie: admin.cookie, body: { inboxRemindHours: 2 } });
  assert.equal(okHours.res.status, 200);

  const meUpdate = await request('/api/me', { method: 'PATCH', cookie: shop.cookie, body: { avatar: 'fox' } });
  assert.equal(meUpdate.data.user.avatar, 'fox');
  const badAvatar = await request('/api/me', { method: 'PATCH', cookie: shop.cookie, body: { avatar: 'bad' } });
  assert.equal(badAvatar.res.status, 400);

  const before = sent.length;
  const testPush = await request('/api/notifications/test', { method: 'POST', cookie: shop.cookie });
  assert.equal(testPush.res.status, 200);
  assert.deepEqual(sent.at(-1).userIds, [shop.id]);
  assert.equal(sent.length, before + 1);
});

test('subscriptions: ผูกกับผู้ใช้ที่ login และลบได้เฉพาะของตัวเอง', async () => {
  const keys = { p256dh: 'BOr7b2xQ2m0d4i1q9m3q6c7x8y', auth: '5x9y2m4k7p1q' };
  const body = { endpoint: 'https://fcm.googleapis.com/fcm/send/api-1', keys };
  let res = await request('/api/subscriptions', { method: 'POST', cookie: shop.cookie, body });
  assert.equal(res.res.status, 201);
  assert.deepEqual(res.data, { created: true, deviceCount: 1 });

  res = await request('/api/subscriptions', { method: 'POST', cookie: shop.cookie, body });
  assert.equal(res.res.status, 200);
  assert.equal(res.data.created, false);

  const other = await request('/api/subscriptions', { method: 'DELETE', cookie: tech.cookie, body: { endpoint: body.endpoint } });
  assert.equal(other.res.status, 404);

  const removed = await request('/api/subscriptions', { method: 'DELETE', cookie: shop.cookie, body: { endpoint: body.endpoint } });
  assert.equal(removed.res.status, 200);
  assert.equal(removed.data.removed, true);
});
