// ตัวควบคุมหน้าเว็บ: งาน, การแจ้งเตือน และการติดตั้ง PWA
import { initChat } from './chat.js';

const ui = {
  deviceTag: document.getElementById('deviceTag'),
  notifyBtn: document.getElementById('notifyBtn'),
  notifyDot: document.getElementById('notifyDot'),
  notifyPanel: document.getElementById('notifyPanel'),
  notifyCloseBtn: document.getElementById('notifyCloseBtn'),
  notifyBadge: document.getElementById('notifyBadge'),
  notifyStatus: document.getElementById('notifyStatus'),
  iosHint: document.getElementById('iosHint'),
  notifyHint: document.getElementById('notifyHint'),
  enableBtn: document.getElementById('enableBtn'),
  installBtn: document.getElementById('installBtn'),
  testBtn: document.getElementById('testBtn'),
  disableBtn: document.getElementById('disableBtn'),
  taskForm: document.getElementById('taskForm'),
  taskTitle: document.getElementById('taskTitle'),
  addBtn: document.getElementById('addBtn'),
  feedback: document.getElementById('feedback'),
  taskList: document.getElementById('taskList'),
  emptyState: document.getElementById('emptyState'),
};

const state = {
  publicKey: null,
  registration: null,
  subscription: null,
  deviceCount: 0,
  installPrompt: null,
  tasks: [],
};

function api(path, { method = 'GET', body } = {}) {
  const options = { method, headers: {} };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  return fetch(path, options).then(async (res) => {
    if (res.status === 204) return null;
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) throw new Error(data?.error || `เซิร์ฟเวอร์ตอบกลับ ${res.status}`);
    return data;
  });
}

function isIOS() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

// แปลง VAPID public key จาก base64url เป็น Uint8Array ตามที่ Push API ต้องการ
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

function showFeedback(text, type = 'info') {
  ui.feedback.className = `notification mt-4 mb-0 is-${type}`;
  ui.feedback.textContent = text;
}

function hideFeedback() {
  ui.feedback.className = 'notification mt-4 mb-0 is-hidden';
  ui.feedback.textContent = '';
}

function showNotifyHint(text) {
  ui.notifyHint.textContent = text;
  ui.notifyHint.classList.remove('is-hidden');
}

function hideNotifyHint() {
  ui.notifyHint.classList.add('is-hidden');
  ui.notifyHint.textContent = '';
}

function setDeviceCount(count) {
  state.deviceCount = Number(count) || 0;
  ui.deviceTag.textContent = `อุปกรณ์ ${state.deviceCount} เครื่อง`;
}

function setButtonBusy(button, busy, label) {
  button.disabled = busy;
  button.classList.toggle('is-loading', busy);
  if (label) button.textContent = label;
}

function describeNotify(notify, prefix) {
  if (!notify || notify.total === 0) return `${prefix} แต่ยังไม่มีอุปกรณ์ที่เปิดแจ้งเตือน`;
  let text = `${prefix} — ส่งสำเร็จ ${notify.sent}/${notify.total} อุปกรณ์`;
  if (notify.failed > 0) text += `, ล้มเหลว ${notify.failed}`;
  if (notify.removed > 0) text += `, ลบอุปกรณ์ที่หมดอายุ ${notify.removed}`;
  return text;
}

function openNotifyPanel() {
  ui.notifyPanel.hidden = false;
  ui.notifyBtn.setAttribute('aria-expanded', 'true');
}

function closeNotifyPanel() {
  ui.notifyPanel.hidden = true;
  ui.notifyBtn.setAttribute('aria-expanded', 'false');
}

function toggleNotifyPanel() {
  if (ui.notifyPanel.hidden) openNotifyPanel();
  else closeNotifyPanel();
}

function refreshNotificationUI() {
  ui.enableBtn.hidden = true;
  ui.disableBtn.hidden = true;
  ui.testBtn.hidden = true;
  ui.iosHint.classList.add('is-hidden');
  hideNotifyHint();

  // จุดบนปุ่มกระดิ่งบอกว่าอุปกรณ์นี้เปิดแจ้งเตือนอยู่หรือไม่
  const enabled = pushSupported() && Notification.permission === 'granted'
    && Boolean(state.subscription && state.registration);
  ui.notifyDot.classList.toggle('is-on', enabled);

  // บน iPhone/iPad ต้องเปิดจากไอคอน Home Screen เท่านั้น
  if (isIOS() && !isStandalone()) {
    ui.notifyBadge.textContent = 'ต้องติดตั้งก่อน';
    ui.notifyBadge.className = 'tag is-warning is-light';
    ui.notifyStatus.textContent = 'ต้องเพิ่มแอปนี้ลง Home Screen ก่อน จึงจะเปิดการแจ้งเตือนได้';
    ui.iosHint.classList.remove('is-hidden');
    return;
  }

  if (!pushSupported()) {
    ui.notifyBadge.textContent = 'ไม่รองรับ';
    ui.notifyBadge.className = 'tag is-danger is-light';
    ui.notifyStatus.textContent = 'เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือนแบบ Push';
    return;
  }

  const permission = Notification.permission;
  if (permission === 'denied') {
    ui.notifyBadge.textContent = 'ถูกบล็อก';
    ui.notifyBadge.className = 'tag is-danger is-light';
    ui.notifyStatus.textContent = 'อุปกรณ์นี้ไม่อนุญาตการแจ้งเตือน';
    showNotifyHint('เปิดได้อีกครั้งในการตั้งค่าเว็บไซต์ของเบราว์เซอร์ หรือ การตั้งค่า > การแจ้งเตือน (iOS) แล้วเปิดแอปนี้ใหม่');
    return;
  }

  if (permission === 'granted' && state.subscription && state.registration) {
    const current = state.subscription;
    ui.notifyBadge.textContent = 'เปิดอยู่';
    ui.notifyBadge.className = 'tag is-success is-light';
    ui.notifyStatus.textContent = 'อุปกรณ์นี้จะได้รับการแจ้งเตือนเมื่อมีงานใหม่';
    ui.testBtn.hidden = false;
    ui.disableBtn.hidden = false;
    return;
  }

  ui.notifyBadge.textContent = 'ยังไม่เปิด';
  ui.notifyBadge.className = 'tag is-light';
  ui.notifyStatus.textContent = permission === 'granted'
    ? 'พร้อมเปิดการแจ้งเตือนบนอุปกรณ์นี้'
    : 'กดปุ่มด้านล่างเพื่ออนุญาตให้อุปกรณ์นี้รับการแจ้งเตือน';
  ui.enableBtn.hidden = false;
}

// ตรวจว่า subscription เดิมผูกกับ VAPID public key ปัจจุบันหรือไม่
// (ถ้าเซิร์ฟเวอร์สร้างคีย์ใหม่ ต้องสมัคร subscription ใหม่)
function subscriptionMatchesKey(sub, publicKey) {
  const current = sub.options?.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  const expected = urlBase64ToUint8Array(publicKey);
  if (bytes.length !== expected.length) return false;
  return bytes.every((value, index) => value === expected[index]);
}

async function ensureSubscription() {
  const reg = state.registration || await navigator.serviceWorker.ready;
  state.registration = reg;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !subscriptionMatchesKey(sub, state.publicKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(state.publicKey),
    });
  }
  state.subscription = sub;
  return sub;
}

// ส่ง subscription ปัจจุบันให้เซิร์ฟเวอร์ (เรียกซ้ำได้ ไม่สร้างรายการซ้ำ)
async function syncSubscription() {
  const sub = await ensureSubscription();
  const saved = await api('/api/subscriptions', { method: 'POST', body: sub.toJSON() });
  setDeviceCount(saved.deviceCount);
  return sub;
}

async function enableNotifications() {
  if (!state.publicKey) {
    showFeedback('ยังโหลดข้อมูลจากเซิร์ฟเวอร์ไม่เสร็จ ลองใหม่อีกครั้ง', 'warning');
    return;
  }
  setButtonBusy(ui.enableBtn, true, 'กำลังเปิด…');
  try {
    // ต้องเรียกจากเหตุการณ์คลิกของผู้ใช้เท่านั้น โดยเฉพาะบน iOS
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      refreshNotificationUI();
      showFeedback('ยังไม่ได้อนุญาตการแจ้งเตือน — เปิดได้จากการตั้งค่าเว็บไซต์ของเบราว์เซอร์', 'warning');
      return;
    }
    await syncSubscription();
    refreshNotificationUI();
    showFeedback('เปิดการแจ้งเตือนบนอุปกรณ์นี้แล้ว', 'success');
  } catch (err) {
    console.error(err);
    const message = err?.name === 'NotAllowedError'
      ? 'เบราว์เซอร์ไม่อนุญาต — ตรวจว่ากดปุ่มโดยตรงและไม่ได้บล็อกการแจ้งเตือนไว้'
      : (err?.message || 'เปิดการแจ้งเตือนไม่สำเร็จ');
    showFeedback(message, 'danger');
    refreshNotificationUI();
  } finally {
    setButtonBusy(ui.enableBtn, false, 'เปิดการแจ้งเตือนบนอุปกรณ์นี้');
  }
}

async function disableNotifications() {
  setButtonBusy(ui.disableBtn, true, 'กำลังปิด…');
  try {
    const sub = state.subscription || await state.registration?.pushManager.getSubscription();
    if (sub) {
      try {
        await api('/api/subscriptions', { method: 'DELETE', body: { endpoint: sub.endpoint } });
      } catch (err) {
        console.warn('ลบ subscription ฝั่งเซิร์ฟเวอร์ไม่สำเร็จ', err);
      }
      await sub.unsubscribe();
    }
    state.subscription = null;
    const data = await api('/api/tasks');
    state.tasks = data.tasks;
    setDeviceCount(data.deviceCount);
    renderTasks();
    refreshNotificationUI();
    showFeedback('ปิดการแจ้งเตือนบนอุปกรณ์นี้แล้ว', 'info');
  } catch (err) {
    showFeedback(err?.message || 'ปิดการแจ้งเตือนไม่สำเร็จ', 'danger');
  } finally {
    setButtonBusy(ui.disableBtn, false, 'ปิดบนอุปกรณ์นี้');
  }
}

async function sendTestNotification() {
  setButtonBusy(ui.testBtn, true, 'กำลังส่ง…');
  try {
    const { notify, deviceCount } = await api('/api/notifications/test', { method: 'POST' });
    setDeviceCount(deviceCount);
    showFeedback(describeNotify(notify, 'ส่งแจ้งเตือนทดสอบแล้ว'), notify?.failed > 0 ? 'warning' : 'success');
  } catch (err) {
    showFeedback(err?.message || 'ส่งแจ้งเตือนทดสอบไม่สำเร็จ', 'danger');
  } finally {
    setButtonBusy(ui.testBtn, false, 'ทดสอบแจ้งเตือน');
  }
}

async function installApp() {
  if (!state.installPrompt) return;
  const promptEvent = state.installPrompt;
  state.installPrompt = null;
  ui.installBtn.hidden = true;
  promptEvent.prompt();
  try {
    await promptEvent.userChoice;
  } catch (err) {
    console.warn('ยกเลิกการติดตั้ง', err);
  }
}

function formatTime(iso) {
  try {
    return new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function renderTasks() {
  ui.taskList.replaceChildren();
  ui.emptyState.classList.toggle('is-hidden', state.tasks.length > 0);

  for (const task of state.tasks) {
    const item = document.createElement('div');
    item.className = `task-item${task.done ? ' is-done' : ''}`;

    const label = document.createElement('label');
    label.className = 'checkbox';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = task.done;
    checkbox.setAttribute('aria-label', `ทำเครื่องหมายว่างาน "${task.title}" เสร็จแล้ว`);
    checkbox.addEventListener('change', () => toggleTask(task, checkbox, item));
    label.append(checkbox);

    const main = document.createElement('div');
    main.className = 'task-main';
    const title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = task.title;
    const time = document.createElement('time');
    time.className = 'task-time';
    time.dateTime = task.createdAt;
    time.textContent = formatTime(task.createdAt);
    main.append(title, time);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'button is-small is-danger is-light task-delete';
    del.textContent = 'ลบ';
    del.setAttribute('aria-label', `ลบงาน "${task.title}"`);
    del.addEventListener('click', () => removeTask(task, del));

    item.append(label, main, del);
    ui.taskList.append(item);
  }
}

async function toggleTask(task, checkbox, item) {
  const done = checkbox.checked;
  checkbox.disabled = true;
  try {
    const { task: updated } = await api(`/api/tasks/${encodeURIComponent(task.id)}`, {
      method: 'PATCH',
      body: { done },
    });
    Object.assign(task, updated);
    item.classList.toggle('is-done', done);
  } catch (err) {
    checkbox.checked = !done;
    showFeedback(err?.message || 'อัปเดตงานไม่สำเร็จ', 'danger');
  } finally {
    checkbox.disabled = false;
  }
}

async function removeTask(task, button) {
  button.disabled = true;
  try {
    await api(`/api/tasks/${encodeURIComponent(task.id)}`, { method: 'DELETE' });
    state.tasks = state.tasks.filter((item) => item.id !== task.id);
    renderTasks();
  } catch (err) {
    button.disabled = false;
    showFeedback(err?.message || 'ลบงานไม่สำเร็จ', 'danger');
  }
}

async function addTask(event) {
  event.preventDefault();
  const title = ui.taskTitle.value.trim();
  if (!title) {
    showFeedback('กรุณาพิมพ์ชื่องานก่อน', 'warning');
    ui.taskTitle.focus();
    return;
  }
  hideFeedback();
  setButtonBusy(ui.addBtn, true, 'กำลังเพิ่ม…');
  try {
    const { task, notify, deviceCount } = await api('/api/tasks', { method: 'POST', body: { title } });
    state.tasks = [task, ...state.tasks.filter((item) => item.id !== task.id)];
    setDeviceCount(deviceCount ?? state.deviceCount);
    ui.taskTitle.value = '';
    renderTasks();
    showFeedback(
      describeNotify(notify, `เพิ่มงาน "${task.title}" แล้ว`),
      notify?.failed > 0 ? 'warning' : 'success',
    );
  } catch (err) {
    showFeedback(err?.message || 'เพิ่มงานไม่สำเร็จ', 'danger');
  } finally {
    setButtonBusy(ui.addBtn, false, 'เพิ่มงาน');
    ui.taskTitle.focus();
  }
}

async function reloadTasks() {
  try {
    const data = await api('/api/tasks');
    state.tasks = data.tasks;
    setDeviceCount(data.deviceCount);
    renderTasks();
  } catch (err) {
    console.warn('โหลดรายการงานไม่สำเร็จ', err);
  }
}

async function init() {
  const chat = initChat();
  ui.notifyBtn.addEventListener('click', toggleNotifyPanel);
  ui.notifyCloseBtn.addEventListener('click', closeNotifyPanel);
  // ปิดเมนูเมื่อคลิกนอกแผง หรือกด Escape
  document.addEventListener('click', (event) => {
    if (ui.notifyPanel.hidden) return;
    if (ui.notifyPanel.contains(event.target) || ui.notifyBtn.contains(event.target)) return;
    closeNotifyPanel();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !ui.notifyPanel.hidden) closeNotifyPanel();
  });
  ui.taskForm.addEventListener('submit', addTask);
  ui.enableBtn.addEventListener('click', enableNotifications);
  ui.disableBtn.addEventListener('click', disableNotifications);
  ui.testBtn.addEventListener('click', sendTestNotification);
  ui.installBtn.addEventListener('click', installApp);

  // ปุ่มติดตั้งแอปสำหรับ Android/PC ที่เบราว์เซอร์รองรับ
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.installPrompt = event;
    ui.installBtn.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    state.installPrompt = null;
    ui.installBtn.hidden = true;
    showFeedback('ติดตั้งแอปแล้ว เปิดจากไอคอนบนอุปกรณ์ได้เลย', 'success');
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.publicKey) reloadTasks();
  });

  refreshNotificationUI();
  ui.emptyState.classList.remove('is-hidden');

  try {
    const [config, data] = await Promise.all([api('/api/config'), api('/api/tasks')]);
    state.publicKey = config.publicKey;
    state.tasks = data.tasks;
    setDeviceCount(data.deviceCount);
    renderTasks();
  } catch (err) {
    console.error(err);
    showFeedback('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — ตรวจว่าเปิดเซิร์ฟเวอร์อยู่และอินเทอร์เน็ตพร้อม', 'danger');
    return;
  }

  if (!('serviceWorker' in navigator)) return;

  try {
    state.registration = await navigator.serviceWorker.register('/sw.js');
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'push-received') {
        reloadTasks();
        chat.refresh();
      }
      if (event.data?.type === 'notification-click') {
        reloadTasks();
        chat.open();
      }
    });

    // ถ้าเคยอนุญาตแล้ว ให้ซิงก์ subscription ใหม่ทุกครั้งที่เปิดแอป
    if (pushSupported() && Notification.permission === 'granted') {
      try {
        await syncSubscription();
      } catch (err) {
        console.warn('ซิงก์การแจ้งเตือนไม่สำเร็จ', err);
      }
    }
  } catch (err) {
    console.error('ลงทะเบียน service worker ไม่สำเร็จ', err);
    showFeedback('โหลดระบบ PWA ไม่สำเร็จ ลองรีเฟรชหน้าอีกครั้ง', 'warning');
  }

  refreshNotificationUI();
}

init();
