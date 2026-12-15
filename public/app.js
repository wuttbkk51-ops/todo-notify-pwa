// ตัวควบคุมแอประบบประสานงานทีม: login PIN, งาน, บอร์ด, อัปเดต, แชท, ฉัน และ push
import { initChat } from './chat.js';

const STATUS_LABEL = { inbox: 'รอรับงาน', todo: 'ต้องทำ', doing: 'กำลังทำ', review: 'รอตรวจ', done: 'เสร็จ' };
const VISIBILITY_LABEL = { all: 'ทุกคนในทีม', dept: 'เฉพาะแผนก', personal: 'ส่วนตัว' };
const ACTIVITY_LABEL = {
  created: 'สร้างงาน',
  claimed: 'รับงาน',
  moved: 'เปลี่ยนสถานะ',
  assigned: 'มอบหมายผู้รับผิดชอบ',
  completed: 'ทำเสร็จ',
  returned: 'ตีกลับงาน',
  updated: 'แก้ไขรายละเอียด',
  commented: 'คอมเมนต์',
  attached: 'แนบไฟล์',
};
const PREFS = [
  { key: 'inbox', label: 'มีงานส่งเข้าแผนก (รอรับงาน)' },
  { key: 'assigned', label: 'ได้รับมอบหมาย / รับงาน / ถูกตีกลับ / งานข้ามแผนกเสร็จ' },
  { key: 'mention', label: 'คอมเมนต์และการกล่าวถึง (@mention)' },
  { key: 'due', label: 'งานใกล้ครบกำหนด / เลยกำหนด' },
  { key: 'stale', label: 'งานค้างรอรับงานเกินเวลา' },
  { key: 'chat', label: 'ข้อความแชทใหม่' },
];
const COMMENT_EMOJI = ['😀', '😊', '😂', '👍', '🙏', '👌', '❤️', '🔥', '✅', '🎉', '👀', '🚀'];
const PAGE_TITLE = { today: 'วันนี้', board: 'บอร์ด', feed: 'อัปเดต', me: 'ฉัน' };
const POLL_PAGE_MS = 15000;

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

const state = {
  me: null,
  departments: [],
  users: [],
  catalog: { avatars: [], stickers: [] },
  page: 'today',
  boardTab: 'dept',
  deptFilter: null,
  detail: null,
  editingTaskId: null,
  login: { user: null, mode: 'login' },
  installPrompt: null,
  push: { registration: null, subscription: null, publicKey: null },
  chat: null,
  statusTimer: null,
};

// ---------- API ----------
async function api(path, { method = 'GET', body, form } = {}) {
  const init = { method, headers: {} };
  if (form) {
    init.body = form;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  if (res.status === 401 && state.me) {
    showLoginView();
    throw new Error('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) throw Object.assign(new Error(data?.error || `เซิร์ฟเวอร์ตอบกลับ ${res.status}`), { status: res.status });
  return data;
}

function showStatus(text, type = 'info') {
  const box = $('appStatus');
  if (!text) {
    box.classList.add('is-hidden');
    box.textContent = '';
    return;
  }
  box.className = `notification is-${type} is-light`;
  box.textContent = text;
  clearTimeout(state.statusTimer);
  state.statusTimer = setTimeout(() => box.classList.add('is-hidden'), 5000);
}

function describeNotify(notify, prefix) {
  if (!notify) return prefix;
  if (notify.total === 0) return `${prefix} — ยังไม่มีอุปกรณ์ที่เปิดแจ้งเตือน`;
  let text = `${prefix} — แจ้งเตือน ${notify.sent}/${notify.total} เครื่อง`;
  if (notify.failed > 0) text += `, ล้มเหลว ${notify.failed}`;
  return text;
}

// ---------- date helpers ----------
function formatDateTime(iso) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('th-TH', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function formatDay(iso) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function toLocalInput(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isOverdue(task) {
  return Boolean(task.dueAt) && task.dueAt < new Date().toISOString() && task.status !== 'done';
}

function isDueToday(task) {
  if (!task.dueAt) return false;
  const due = new Date(task.dueAt);
  const now = new Date();
  return due.getFullYear() === now.getFullYear() && due.getMonth() === now.getMonth() && due.getDate() === now.getDate();
}

// ---------- avatar helper ----------
function avatarInfo(id) {
  return state.catalog.avatars.find((avatar) => avatar.id === id) || { id: 'cat', emoji: '🐱', color: '#ffe0c2' };
}

function makeAvatar(id, small = true) {
  const info = avatarInfo(id);
  const span = el('span', `chat-avatar${small ? ' chat-avatar-sm' : ''}`, info.emoji);
  span.style.background = info.color;
  span.setAttribute('aria-hidden', 'true');
  return span;
}

// ---------- login ----------
function showLoginView() {
  state.me = null;
  $('appView').hidden = true;
  $('loginView').hidden = false;
  $('pinForm').hidden = true;
  $('loginPick').hidden = false;
  loadLoginUsers();
}

async function loadLoginUsers() {
  const { users } = await api('/api/auth/users');
  const list = $('userList');
  list.replaceChildren();
  for (const user of users) {
    const button = el('button', 'user-choice');
    button.type = 'button';
    button.append(makeAvatar(user.avatar), el('span', 'has-text-weight-semibold', user.name), el('span', 'tag is-light is-small', user.deptName));
    button.addEventListener('click', () => pickLoginUser(user));
    list.append(button);
  }
}

function pickLoginUser(user) {
  state.login.user = user;
  state.login.mode = user.needsSetup ? 'setup' : 'login';
  $('loginPick').hidden = true;
  $('pinForm').hidden = false;
  $('pinUserName').textContent = user.needsSetup ? `${user.name} — ตั้ง PIN ครั้งแรก` : `${user.name} — ใส่ PIN`;
  $('pinConfirmField').hidden = state.login.mode !== 'setup';
  $('pinInput').value = '';
  $('pinConfirm').value = '';
  $('loginError').hidden = true;
  $('loginHint').classList.toggle('is-hidden', state.login.mode !== 'setup');
  $('loginHint').textContent = 'PIN เป็นตัวเลข 4-6 หลัก ใช้เข้าสู่ระบบบนอุปกรณ์ทุกเครื่อง';
  $('pinInput').focus();
}

async function submitPin(event) {
  event.preventDefault();
  const pin = $('pinInput').value.trim();
  const error = $('loginError');
  error.hidden = true;
  if (!/^\d{4,6}$/.test(pin)) {
    error.textContent = 'PIN ต้องเป็นตัวเลข 4-6 หลัก';
    error.hidden = false;
    return;
  }
  if (state.login.mode === 'setup' && pin !== $('pinConfirm').value.trim()) {
    error.textContent = 'PIN ทั้งสองช่องไม่ตรงกัน';
    error.hidden = false;
    return;
  }
  try {
    const path = state.login.mode === 'setup' ? '/api/auth/setup' : '/api/auth/login';
    const { user } = await api(path, { method: 'POST', body: { userId: state.login.user.id, pin } });
    await enterApp(user);
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
  }
}

// ---------- shell ----------
function renderShellUser() {
  const me = state.me;
  const sideAvatar = $('sideAvatar');
  const info = avatarInfo(me.avatar);
  sideAvatar.textContent = info.emoji;
  sideAvatar.style.background = info.color;
  $('sideName').textContent = me.name;
  $('sideDept').textContent = `${me.deptName}${me.role === 'admin' ? ' · admin' : ''}`;
  $('userChip').textContent = `${me.name} · ${me.deptName}`;
}

function setActiveNav(page) {
  for (const link of document.querySelectorAll('[data-page]')) {
    link.classList.toggle('is-active', link.dataset.page === page);
  }
  $('pageTitle').textContent = PAGE_TITLE[page];
  for (const name of Object.keys(PAGE_TITLE)) {
    $(`page-${name}`).hidden = name !== page;
  }
}

async function enterApp(user) {
  state.me = user;
  $('loginView').hidden = true;
  $('appView').hidden = false;

  const [meData, usersData] = await Promise.all([api('/api/auth/me'), api('/api/users')]);
  state.me = meData.user;
  state.departments = meData.departments;
  state.inboxRemindHours = meData.inboxRemindHours;
  state.users = usersData.users;

  const catalog = await api('/api/chat/catalog');
  state.catalog = catalog;
  state.chat = initChat({ onUnread: (count) => setBadge('chat', count) });
  state.chat.reset();

  renderShellUser();
  setupPush();

  // ถ้าเปิดมาจาก notification: ?task=... หรือ ?page=feed&tab=chat
  const params = new URLSearchParams(window.location.search);
  const taskId = params.get('task');
  const page = params.get('page');
  const tab = params.get('tab');
  history.replaceState({}, '', window.location.pathname);

  if (page === 'feed' && tab === 'chat') {
    await setPage('feed');
    state.chat.open();
  } else {
    await setPage(page && PAGE_TITLE[page] ? page : 'today');
  }
  if (taskId) openTaskDetail(taskId);
  refreshPushUI();
  await syncPushIfGranted();
  refreshPushUI();
  startPagePolling();
}

function setBadge(kind, count) {
  for (const badge of document.querySelectorAll(`[data-badge="${kind}"]`)) {
    badge.hidden = !count;
    badge.textContent = count > 99 ? '99+' : String(count);
  }
}

async function refreshBoardBadge() {
  try {
    const { tasks } = await api('/api/tasks?view=all');
    const count = tasks.filter((task) => task.status === 'inbox' && (state.me.role === 'admin' || task.deptId === state.me.deptId)).length;
    setBadge('board', count);
  } catch {
    // ไม่ต้องรบกวนผู้ใช้ถ้าโหลด badge ไม่สำเร็จ
  }
}

async function setPage(page) {
  state.page = page;
  setActiveNav(page);
  await loadPage();
  refreshBoardBadge();
}

async function loadPage() {
  try {
    if (state.page === 'today') await loadToday();
    else if (state.page === 'board') await loadBoard();
    else if (state.page === 'feed') await loadFeed();
    else await loadMe();
  } catch (err) {
    showStatus(err.message || 'โหลดข้อมูลไม่สำเร็จ', 'danger');
  }
}

function refreshCurrent() {
  if (!state.me) return;
  loadPage();
  refreshBoardBadge();
  if (state.chat) state.chat.refresh();
}

// polling เบา ๆ เพื่ออัปเดตงานเมื่อหน้าจอเปิดอยู่
let pollingStarted = false;
function startPagePolling() {
  if (pollingStarted) return;
  pollingStarted = true;
  setInterval(() => {
    if (state.me && document.visibilityState === 'visible' && !$('taskDialog').open) refreshCurrent();
  }, POLL_PAGE_MS);
  document.addEventListener('visibilitychange', () => {
    if (state.me && document.visibilityState === 'visible') refreshCurrent();
  });
}

// ---------- task card ----------
function canEdit(task) {
  return state.me.role === 'admin' || state.me.id === task.ownerId || state.me.id === task.createdBy;
}

function canClaim(task) {
  return task.status === 'inbox' && (state.me.role === 'admin' || task.deptId === state.me.deptId);
}

function canReturn(task) {
  return task.status === 'done' && (state.me.role === 'admin' || state.me.id === task.createdBy);
}

function makeStatusTag(status) {
  const colors = { inbox: 'is-warning', todo: 'is-info', doing: 'is-primary', review: 'is-link', done: 'is-success' };
  return el('span', `tag ${colors[status] || 'is-light'} status-tag`, STATUS_LABEL[status] || status);
}

async function patchTask(taskId, patch, message) {
  try {
    const result = await api(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'PATCH', body: patch });
    if (message) showStatus(describeNotify(result.notify, message), 'success');
    await loadPage();
    refreshBoardBadge();
    if ($('taskDialog').open && state.detail?.task.id === taskId) openTaskDetail(taskId);
  } catch (err) {
    showStatus(err.message, 'danger');
  }
}

async function claimTask(taskId, button) {
  if (button) button.disabled = true;
  try {
    const result = await api(`/api/tasks/${encodeURIComponent(taskId)}/claim`, { method: 'POST' });
    showStatus(describeNotify(result.notify, 'รับงานแล้ว'), 'success');
    await loadPage();
    refreshBoardBadge();
    if ($('taskDialog').open && state.detail?.task.id === taskId) openTaskDetail(taskId);
  } catch (err) {
    showStatus(err.message, 'danger');
    if (button) button.disabled = false;
  }
}

async function returnTask(taskId, button) {
  if (button) button.disabled = true;
  try {
    const result = await api(`/api/tasks/${encodeURIComponent(taskId)}/return`, { method: 'POST' });
    showStatus(describeNotify(result.notify, 'ตีกลับงานแล้ว'), 'success');
    await loadPage();
    refreshBoardBadge();
    if ($('taskDialog').open && state.detail?.task.id === taskId) openTaskDetail(taskId);
  } catch (err) {
    showStatus(err.message, 'danger');
    if (button) button.disabled = false;
  }
}

// สร้างการ์ดงาน: คลิกเพื่อเปิดรายละเอียด + ปุ่ม/ตัวเลือกสถานะตามสิทธิ์ + drag & drop
function makeTaskCard(task) {
  const card = el('div', `task-card${isOverdue(task) ? ' is-overdue' : ''}`);
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.append(el('div', 'task-card-title', task.title));

  const meta = el('div', 'task-meta');
  meta.append(makeStatusTag(task.status));
  meta.append(el('span', '', task.ownerName ? `👤 ${task.ownerName}` : '👤 ยังไม่มีผู้รับ'));
  meta.append(el('span', '', `🏷 ${task.deptName}`));
  if (task.deptId !== task.requestedByDept) meta.append(el('span', '', `↪ จาก ${task.requestedByDeptName}`));
  if (task.dueAt) {
    meta.append(el('span', isOverdue(task) ? 'due-overdue' : '', `📅 ${formatDateTime(task.dueAt)}`));
  }
  if (task.visibility !== 'all') meta.append(el('span', '', `👁 ${VISIBILITY_LABEL[task.visibility]}`));
  if (task.commentCount > 0) meta.append(el('span', '', `💬 ${task.commentCount}`));
  card.append(meta);

  const actions = el('div', 'task-actions');
  if (canClaim(task)) {
    const button = el('button', 'button is-small is-warning', 'รับงาน');
    button.type = 'button';
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      claimTask(task.id, button);
    });
    actions.append(button);
  }
  if (canEdit(task) && task.status !== 'inbox' && task.status !== 'done') {
    const select = el('select', 'select is-small');
    select.setAttribute('aria-label', `เปลี่ยนสถานะงาน ${task.title}`);
    for (const status of ['todo', 'doing', 'review', 'done']) {
      const option = el('option', '', STATUS_LABEL[status]);
      option.value = status;
      option.selected = status === task.status;
      select.append(option);
    }
    select.addEventListener('click', (event) => event.stopPropagation());
    select.addEventListener('change', () => patchTask(task.id, { status: select.value }));
    actions.append(select);
  }
  if (canReturn(task)) {
    const button = el('button', 'button is-small is-danger is-light', 'ตีกลับ');
    button.type = 'button';
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      returnTask(task.id, button);
    });
    actions.append(button);
  }
  if (actions.childElementCount > 0) card.append(actions);

  if (canEdit(task) && task.status !== 'inbox' && task.status !== 'done') {
    card.draggable = true;
    card.addEventListener('dragstart', (event) => {
      event.dataTransfer.setData('text/plain', task.id);
      event.dataTransfer.effectAllowed = 'move';
    });
  }
  card.addEventListener('click', () => openTaskDetail(task.id));
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target === card) openTaskDetail(task.id);
  });
  return card;
}

function makeEmptyState(text) {
  return el('div', 'empty-state', text);
}

function makeSectionTitle(text) {
  return el('h2', 'list-section-title', text);
}

function makeStack(tasks, emptyText) {
  const stack = el('div', 'task-stack');
  if (tasks.length === 0) stack.append(makeEmptyState(emptyText));
  else for (const task of tasks) stack.append(makeTaskCard(task));
  return stack;
}

// ---------- Today ----------
async function loadToday() {
  const { tasks } = await api('/api/tasks?view=today');
  const overdue = tasks.filter((task) => isOverdue(task));
  const today = tasks.filter((task) => !isOverdue(task) && isDueToday(task));
  const later = tasks.filter((task) => !isOverdue(task) && !isDueToday(task));

  const content = $('todayContent');
  content.replaceChildren();
  if (tasks.length === 0) {
    content.append(makeEmptyState('ยังไม่มีงานวันนี้ — กดปุ่ม + เพื่อเพิ่มงาน'));
    return;
  }
  if (overdue.length > 0) {
    content.append(makeSectionTitle(`เลยกำหนด (${overdue.length})`), makeStack(overdue));
  }
  if (today.length > 0) {
    content.append(makeSectionTitle(`ครบกำหนดวันนี้ (${today.length})`), makeStack(today));
  }
  if (later.length > 0) {
    content.append(makeSectionTitle(`งานของฉัน (${later.length})`), makeStack(later));
  }
}

// ---------- Board ----------
function makeKanban(tasks, { draggableColumns = true } = {}) {
  const board = el('div', 'kanban');
  for (const status of ['inbox', 'todo', 'doing', 'review', 'done']) {
    const column = el('div', 'kanban-col');
    column.dataset.status = status;
    const items = tasks.filter((task) => task.status === status);
    const head = el('div', 'kanban-col-head');
    head.append(el('span', '', STATUS_LABEL[status]), el('span', 'kanban-col-count', String(items.length)));
    column.append(head);
    for (const task of items) column.append(makeTaskCard(task));

    if (draggableColumns) {
      column.addEventListener('dragover', (event) => {
        event.preventDefault();
        column.classList.add('is-dragover');
      });
      column.addEventListener('dragleave', () => column.classList.remove('is-dragover'));
      column.addEventListener('drop', (event) => {
        event.preventDefault();
        column.classList.remove('is-dragover');
        const taskId = event.dataTransfer.getData('text/plain');
        const task = state.boardTasks?.find((item) => item.id === taskId);
        if (!task || task.status === status) return;
        if (status === 'inbox' || task.status === 'inbox' || task.status === 'done') return;
        if (!canEdit(task)) return;
        patchTask(taskId, { status });
      });
    }
    board.append(column);
  }
  return board;
}

async function loadBoard() {
  const content = $('boardContent');
  const filterRow = $('deptFilterRow');
  const isAdmin = state.me.role === 'admin';
  filterRow.hidden = !(state.boardTab === 'dept' && isAdmin);

  if (state.boardTab === 'dept') {
    const deptSelect = $('deptFilter');
    if (isAdmin) {
      const current = Number(state.deptFilter) || state.me.deptId;
      deptSelect.replaceChildren();
      for (const dept of state.departments) {
        const option = el('option', '', dept.name);
        option.value = dept.id;
        option.selected = dept.id === current;
        deptSelect.append(option);
      }
      state.deptFilter = current;
    }
    const deptId = isAdmin ? (Number(state.deptFilter) || state.me.deptId) : state.me.deptId;
    const { tasks } = await api(`/api/tasks?view=dept&dept=${deptId}`);
    state.boardTasks = tasks;
    content.replaceChildren(makeKanban(tasks));
    if (tasks.length === 0) content.append(makeEmptyState('ยังไม่มีงานในแผนกนี้ — กด + เพื่อเพิ่ม'));
    return;
  }

  if (state.boardTab === 'handoff') {
    const { tasks } = await api('/api/tasks?view=handoff');
    state.boardTasks = tasks;
    const incoming = tasks.filter((task) => task.deptId === state.me.deptId && task.requestedByDept !== state.me.deptId);
    const outgoing = tasks.filter((task) => task.requestedByDept === state.me.deptId && task.deptId !== state.me.deptId);
    const split = el('div', 'handoff-split');
    const inBox = el('div');
    inBox.append(makeSectionTitle(`ขาเข้า — แผนกอื่นขอให้เราทำ (${incoming.length})`), makeStack(incoming, 'ไม่มีงานขาเข้า'));
    const outBox = el('div');
    outBox.append(makeSectionTitle(`ขาออก — เราขอให้แผนกอื่นทำ (${outgoing.length})`), makeStack(outgoing, 'ไม่มีงานขาออก'));
    split.append(inBox, outBox);
    content.replaceChildren(split);
    return;
  }

  // ทั้งหมด: swimlane ตามแผนก
  const { tasks } = await api('/api/tasks?view=all');
  state.boardTasks = tasks;
  content.replaceChildren();
  if (tasks.length === 0) {
    content.append(makeEmptyState('ยังไม่มีงาน'));
    return;
  }
  const byDept = new Map();
  for (const task of tasks) {
    if (!byDept.has(task.deptName)) byDept.set(task.deptName, []);
    byDept.get(task.deptName).push(task);
  }
  for (const [deptName, deptTasks] of byDept) {
    const lane = el('div', 'swimlane');
    lane.append(el('div', 'swimlane-title', `${deptName} (${deptTasks.length})`));
    lane.append(makeKanban(deptTasks));
    content.append(lane);
  }
}

// ---------- Feed ----------
function feedItem(prefix, actor, actionText, taskTitle, createdAt, taskId) {
  const item = el('div', 'feed-item');
  item.append(el('span', '', prefix));
  const body = el('div');
  const line = el('div');
  line.append(el('strong', '', actor ? `${actor} ` : ''), document.createTextNode(actionText));
  if (taskTitle) line.append(document.createTextNode(` — ${taskTitle}`));
  body.append(line, el('div', 'feed-time', formatDateTime(createdAt)));
  item.append(body);
  if (taskId) {
    item.style.cursor = 'pointer';
    item.addEventListener('click', () => openTaskDetail(taskId));
  }
  return item;
}

async function loadFeed() {
  const data = await api('/api/feed');
  const box = $('feedUpdate');
  box.replaceChildren();

  const updateCard = el('div', 'box feed-box');
  updateCard.append(el('h2', 'title is-6', 'ความเคลื่อนไหวล่าสุด'));
  if (data.activities.length === 0) updateCard.append(makeEmptyState('ยังไม่มีความเคลื่อนไหว'));
  for (const item of data.activities) {
    updateCard.append(feedItem('🔔', item.userName, ACTIVITY_LABEL[item.action] || item.action, item.taskTitle, item.createdAt, item.taskId));
  }
  box.append(updateCard);

  const commentCard = el('div', 'box feed-box');
  commentCard.append(el('h2', 'title is-6', 'คอมเมนต์ล่าสุด'));
  if (data.comments.length === 0) commentCard.append(makeEmptyState('ยังไม่มีคอมเมนต์'));
  for (const comment of data.comments) {
    const prefix = comment.visibility === 'dept_only' ? '🔒' : '💬';
    const item = feedItem(prefix, comment.author, `คอมเมนต์: ${comment.body}`, comment.taskTitle, comment.createdAt, comment.taskId);
    commentCard.append(item);
  }
  box.append(commentCard);
}

// ---------- Me ----------
async function loadMe() {
  // ดึงรายชื่อผู้ใช้ล่าสุดก่อนวาดหน้า "ฉัน" (admin ใช้แสดงรายการทีม)
  try {
    state.users = (await api('/api/users')).users;
  } catch {
    // ใช้รายชื่อเดิมต่อได้ถ้าโหลดไม่สำเร็จ
  }
  renderMePage();
}

function renderMePage() {
  const me = state.me;
  const root = $('meContent');
  root.replaceChildren();

  // โปรไฟล์ + avatar
  const profile = el('div', 'box me-card');
  profile.append(el('h2', 'title is-6', 'โปรไฟล์'));
  const profileRow = el('div', 'is-flex is-align-items-center mb-3');
  profileRow.style.gap = '10px';
  profileRow.append(makeAvatar(me.avatar, false));
  const info = el('div');
  info.append(el('div', 'has-text-weight-semibold', me.name));
  info.append(el('div', 'is-size-7 has-text-grey', `${me.deptName} · ${me.role === 'admin' ? 'admin' : 'member'}`));
  profileRow.append(info);
  profile.append(profileRow);
  profile.append(el('p', 'label is-small', 'เลือก avatar'));
  const grid = el('div', 'avatar-grid');
  for (const avatar of state.catalog.avatars) {
    const button = el('button', `avatar-choice${avatar.id === me.avatar ? ' is-selected' : ''}`, avatar.emoji);
    button.type = 'button';
    button.style.background = avatar.color;
    button.setAttribute('aria-label', `ใช้ avatar ${avatar.id}`);
    button.addEventListener('click', async () => {
      try {
        const { user } = await api('/api/me', { method: 'PATCH', body: { avatar: avatar.id } });
        state.me = user;
        renderShellUser();
        renderMePage();
        showStatus('เปลี่ยน avatar แล้ว', 'success');
      } catch (err) {
        showStatus(err.message, 'danger');
      }
    });
    grid.append(button);
  }
  profile.append(grid);
  root.append(profile);

  // การแจ้งเตือน: push + หมวด
  const notify = el('div', 'box me-card');
  notify.append(el('h2', 'title is-6', 'การแจ้งเตือน'));
  const pushHead = el('div', 'is-flex is-align-items-center mb-2');
  pushHead.style.gap = '8px';
  const pushBadge = el('span', 'tag is-light', 'กำลังตรวจสอบ…');
  pushBadge.id = 'pushBadge';
  pushHead.append(pushBadge);
  notify.append(pushHead);
  const pushStatus = el('p', 'mb-2', 'กำลังตรวจสอบสถานะ…');
  pushStatus.id = 'pushStatus';
  notify.append(pushStatus);

  const iosHint = el('div', 'notification is-info is-light is-hidden');
  iosHint.id = 'iosHint';
  iosHint.append(el('strong', '', 'วิธีติดตั้งบน iPhone / iPad'));
  const steps = el('ol', 'ios-steps');
  for (const text of [
    'เปิดหน้านี้ใน Safari แล้วแตะปุ่ม แชร์',
    'เลือก เพิ่มไปที่หน้าจอโฮม (Add to Home Screen)',
    'เปิดแอปจากไอคอนบนหน้าจอโฮม',
    'กดปุ่มเปิดการแจ้งเตือนบนอุปกรณ์นี้ แล้วอนุญาต',
  ]) steps.append(el('li', '', text));
  iosHint.append(steps, el('p', '', 'ต้องใช้ iOS / iPadOS 16.4 ขึ้นไป'));
  notify.append(iosHint);

  const hint = el('div', 'notification is-warning is-light is-hidden');
  hint.id = 'pushHint';
  notify.append(hint);

  const buttons = el('div', 'buttons are-small is-flex-wrap-wrap');
  const enableBtn = el('button', 'button is-primary', 'เปิดการแจ้งเตือนบนอุปกรณ์นี้');
  enableBtn.type = 'button';
  enableBtn.id = 'enableBtn';
  enableBtn.hidden = true;
  const installBtn = el('button', 'button is-light', 'ติดตั้งแอป');
  installBtn.type = 'button';
  installBtn.id = 'installBtn';
  installBtn.hidden = true;
  const testBtn = el('button', 'button is-link is-light', 'ทดสอบแจ้งเตือน');
  testBtn.type = 'button';
  testBtn.id = 'testBtn';
  testBtn.hidden = true;
  const disableBtn = el('button', 'button is-danger is-light', 'ปิดบนอุปกรณ์นี้');
  disableBtn.type = 'button';
  disableBtn.id = 'disableBtn';
  disableBtn.hidden = true;
  buttons.append(enableBtn, installBtn, testBtn, disableBtn);
  notify.append(buttons);

  notify.append(el('hr'));
  notify.append(el('p', 'label is-small', 'หมวดที่ต้องการรับแจ้งเตือน'));
  const prefList = el('div', 'pref-list');
  for (const pref of PREFS) {
    const row = el('label', 'pref-row');
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = me.notifyPrefs[pref.key] !== false;
    checkbox.addEventListener('change', async () => {
      try {
        const { user } = await api('/api/me', { method: 'PATCH', body: { notifyPrefs: { [pref.key]: checkbox.checked } } });
        state.me = user;
        showStatus('บันทึกการตั้งค่าแจ้งเตือนแล้ว', 'success');
      } catch (err) {
        checkbox.checked = !checkbox.checked;
        showStatus(err.message, 'danger');
      }
    });
    row.append(checkbox, el('span', '', pref.label));
    prefList.append(row);
  }
  notify.append(prefList);
  root.append(notify);

  // สรุป
  const summary = el('div', 'box me-card');
  summary.append(el('h2', 'title is-6', 'สรุปภาพรวม'));
  summary.id = 'summaryCard';
  root.append(summary);

  // admin
  if (me.role === 'admin') root.append(renderAdminCard());

  // ออกจากระบบ
  const logoutBtn = el('button', 'button is-danger is-light is-fullwidth', 'ออกจากระบบ');
  logoutBtn.type = 'button';
  logoutBtn.addEventListener('click', logout);
  root.append(logoutBtn);

  bindPushButtons();
  refreshPushUI();
  loadSummary($('summaryCard'));
  if (me.role === 'admin') loadSettingsIntoForm();
}

function renderAdminCard() {
  const card = el('div', 'box me-card');
  card.append(el('h2', 'title is-6', 'จัดการทีม (admin)'));

  // เพิ่มผู้ใช้
  card.append(el('p', 'label is-small', 'เพิ่มผู้ใช้'));
  const form = el('div', 'mb-4');
  const nameInput = el('input', 'input is-small mb-2');
  nameInput.placeholder = 'ชื่อผู้ใช้';
  nameInput.maxLength = 40;
  const deptSelect = el('select', 'select is-small mb-2');
  deptSelect.style.width = '100%';
  for (const dept of state.departments) {
    const option = el('option', '', dept.name);
    option.value = dept.id;
    deptSelect.append(option);
  }
  const roleSelect = el('select', 'select is-small mb-2');
  roleSelect.style.width = '100%';
  for (const [value, label] of [['member', 'member'], ['admin', 'admin']]) {
    const option = el('option', '', label);
    option.value = value;
    roleSelect.append(option);
  }
  const pinInput = el('input', 'input is-small mb-2');
  pinInput.type = 'password';
  pinInput.inputMode = 'numeric';
  pinInput.maxLength = 6;
  pinInput.placeholder = 'PIN 4-6 หลัก (เว้นว่าง = ให้ตั้งเองตอน login)';
  const addBtn = el('button', 'button is-small is-primary', 'เพิ่มผู้ใช้');
  addBtn.type = 'button';
  addBtn.addEventListener('click', async () => {
    try {
      await api('/api/users', {
        method: 'POST',
        body: {
          name: nameInput.value.trim(),
          deptId: Number(deptSelect.value),
          role: roleSelect.value,
          pin: pinInput.value.trim() || undefined,
        },
      });
      state.users = (await api('/api/users')).users;
      renderMePage();
      showStatus('เพิ่มผู้ใช้แล้ว', 'success');
    } catch (err) {
      showStatus(err.message, 'danger');
    }
  });
  form.append(nameInput, deptSelect, roleSelect, pinInput, addBtn);
  card.append(form);

  // รายชื่อผู้ใช้ + รีเซ็ต PIN
  card.append(el('p', 'label is-small', 'ผู้ใช้ในทีม'));
  const userList = el('div', 'admin-list mb-4');
  for (const user of state.users) {
    const row = el('div', 'admin-row');
    row.append(makeAvatar(user.avatar), el('span', 'has-text-weight-semibold', user.name));
    row.append(el('span', 'tag is-light is-small', user.deptName), el('span', 'tag is-light is-small', user.role));
    if (!user.hasPin) row.append(el('span', 'tag is-warning is-light is-small', 'ยังไม่ตั้ง PIN'));
    const resetBtn = el('button', 'button is-small is-light', 'รีเซ็ต PIN');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', async () => {
      const pin = window.prompt(`ตั้ง PIN ใหม่ให้ ${user.name} (ตัวเลข 4-6 หลัก)`);
      if (!pin) return;
      try {
        await api(`/api/users/${user.id}`, { method: 'PATCH', body: { pin } });
        showStatus(`รีเซ็ต PIN ของ ${user.name} แล้ว`, 'success');
      } catch (err) {
        showStatus(err.message, 'danger');
      }
    });
    row.append(resetBtn);
    userList.append(row);
  }
  card.append(userList);

  // แผนก
  card.append(el('p', 'label is-small', 'เพิ่มแผนก'));
  const deptRow = el('div', 'is-flex mb-4');
  deptRow.style.gap = '6px';
  const deptInput = el('input', 'input is-small');
  deptInput.placeholder = 'ชื่อแผนกใหม่';
  deptInput.maxLength = 40;
  const deptBtn = el('button', 'button is-small is-primary', 'เพิ่ม');
  deptBtn.type = 'button';
  deptBtn.addEventListener('click', async () => {
    try {
      await api('/api/departments', { method: 'POST', body: { name: deptInput.value.trim() } });
      const meData = await api('/api/auth/me');
      state.departments = meData.departments;
      renderMePage();
      showStatus('เพิ่มแผนกแล้ว', 'success');
    } catch (err) {
      showStatus(err.message, 'danger');
    }
  });
  deptRow.append(deptInput, deptBtn);
  card.append(deptRow);
  card.append(el('p', 'help mb-4', `แผนกปัจจุบัน: ${state.departments.map((d) => d.name).join(', ')}`));

  // เวลาเตือน inbox
  card.append(el('p', 'label is-small', 'เตือนงานค้างรอรับงาน (ชั่วโมง)'));
  const hoursRow = el('div', 'is-flex mb-2');
  hoursRow.style.gap = '6px';
  const hoursInput = el('input', 'input is-small');
  hoursInput.type = 'number';
  hoursInput.min = '1';
  hoursInput.max = '168';
  hoursInput.id = 'inboxRemindHours';
  const hoursBtn = el('button', 'button is-small is-primary', 'บันทึก');
  hoursBtn.type = 'button';
  hoursBtn.addEventListener('click', async () => {
    try {
      const data = await api('/api/settings', { method: 'PUT', body: { inboxRemindHours: Number(hoursInput.value) } });
      state.inboxRemindHours = data.inboxRemindHours;
      showStatus('บันทึกเวลาเตือนแล้ว', 'success');
    } catch (err) {
      showStatus(err.message, 'danger');
    }
  });
  hoursRow.append(hoursInput, hoursBtn);
  card.append(hoursRow);

  return card;
}

async function loadSettingsIntoForm() {
  try {
    const { inboxRemindHours } = await api('/api/settings');
    const input = $('inboxRemindHours');
    if (input) input.value = inboxRemindHours;
  } catch {
    // ไม่ต้องแจ้งถ้าโหลดไม่สำเร็จ
  }
}

async function loadSummary(card) {
  try {
    const data = await api('/api/reports/summary');
    card.replaceChildren();
    card.append(el('h2', 'title is-6', 'สรุปภาพรวม'));
    const grid = el('div', 'summary-grid');
    const tiles = [
      ['งานทั้งหมด', data.total],
      ['เสร็จแล้ว', data.byStatus.done],
      ['กำลังทำ', data.byStatus.doing],
      ['รอรับงาน', data.byStatus.inbox],
      ['เลยกำหนด', data.overdue],
      ['เสร็จ 7 วันล่าสุด', data.completedLast7],
    ];
    for (const [label, value] of tiles) {
      const tile = el('div', 'summary-tile');
      tile.append(el('strong', '', String(value)), el('span', 'is-size-7', label));
      grid.append(tile);
    }
    card.append(grid);
    const deptLine = el('p', 'is-size-7 has-text-grey mt-3');
    deptLine.textContent = Object.entries(data.byDept)
      .map(([name, stat]) => `${name}: ${stat.done}/${stat.total} เสร็จ`)
      .join(' · ');
    card.append(deptLine);
  } catch {
    // ปล่อยว่างถ้าโหลดไม่ได้
  }
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    // ออกจากระบบฝั่ง client ต่อได้
  }
  showLoginView();
}

// ---------- Task dialog ----------
function fillSelect(select, options, selectedValue) {
  select.replaceChildren();
  for (const [value, label] of options) {
    const option = el('option', '', label);
    option.value = value;
    option.selected = String(value) === String(selectedValue);
    select.append(option);
  }
}

function setupFabAndDialog() {
  $('fabAdd').addEventListener('click', openCreateTask);
  $('taskDialogClose').addEventListener('click', closeDialog);
  $('taskCancelBtn').addEventListener('click', closeDialog);
  $('taskForm').addEventListener('submit', submitTaskForm);
  $('commentForm').addEventListener('submit', submitComment);
  $('attachmentInput').addEventListener('change', uploadAttachment);

  // แถบ emoji เล็ก ๆ สำหรับคอมเมนต์
  const strip = $('commentEmoji');
  strip.replaceChildren();
  for (const emoji of COMMENT_EMOJI) {
    const button = el('button', 'emoji-chip', emoji);
    button.type = 'button';
    button.addEventListener('click', () => {
      $('commentBody').value += emoji;
      $('commentBody').focus();
    });
    strip.append(button);
  }
}

function closeDialog() {
  $('taskDialog').close();
  state.detail = null;
  state.editingTaskId = null;
}

function resetTaskDialog() {
  $('taskForm').reset();
  $('taskReadOnly').hidden = true;
  $('taskActionRow').hidden = true;
  $('taskActionRow').replaceChildren();
  $('taskExtras').hidden = true;
  $('taskDetails').open = false;
  $('taskForm').hidden = false;
}

function openCreateTask() {
  resetTaskDialog();
  state.detail = null;
  state.editingTaskId = null;
  $('taskDialogTitle').textContent = 'งานใหม่';
  $('taskSubmitBtn').textContent = 'สร้างงาน';
  $('taskDeptField').hidden = false;
  $('taskOwnerField').hidden = true;
  fillSelect($('taskDeptInput'), state.departments.map((d) => [d.id, d.name]), state.me.deptId);
  $('taskVisibilityInput').value = 'all';
  $('taskTitleInput').value = '';
  $('taskNoteInput').value = '';
  $('taskDueInput').value = '';
  $('taskDialog').showModal();
  $('taskTitleInput').focus();
}

async function openTaskDetail(taskId) {
  try {
    const detail = await api(`/api/tasks/${encodeURIComponent(taskId)}`);
    state.detail = detail;
    state.editingTaskId = detail.task.id;
    const task = detail.task;
    resetTaskDialog();
    $('taskDialogTitle').textContent = 'รายละเอียดงาน';

    // ข้อมูลสรุป
    const summary = $('taskReadOnly');
    summary.hidden = false;
    summary.replaceChildren();
    const line = (label, value) => {
      const row = el('div');
      row.append(el('span', 'has-text-grey', `${label}: `), el('span', '', value));
      summary.append(row);
    };
    const statusRow = el('div');
    statusRow.append(el('span', 'has-text-grey', 'สถานะ: '), makeStatusTag(task.status));
    summary.append(statusRow);
    line('ผู้รับผิดชอบ', task.ownerName || 'ยังไม่มีผู้รับ');
    line('แผนกที่ทำ', task.deptName);
    line('ผู้ขอ', `${task.creatorName} (${task.requestedByDeptName})`);
    line('กำหนดส่ง', task.dueAt ? formatDateTime(task.dueAt) : 'ไม่กำหนด');
    line('การมองเห็น', VISIBILITY_LABEL[task.visibility]);
    line('สร้างเมื่อ', formatDateTime(task.createdAt));
    if (task.completedAt) line('เสร็จเมื่อ', formatDateTime(task.completedAt));
    if (task.note) line('รายละเอียด', task.note);

    // ปุ่ม動作: รับงาน / เปลี่ยนสถานะ / ตีกลับ
    const actions = $('taskActionRow');
    actions.hidden = false;
    actions.replaceChildren();
    if (canClaim(task)) {
      const button = el('button', 'button is-warning', 'รับงาน');
      button.type = 'button';
      button.addEventListener('click', () => claimTask(task.id, button));
      actions.append(button);
    }
    if (canEdit(task) && task.status !== 'inbox' && task.status !== 'done') {
      const select = el('select', 'select');
      select.setAttribute('aria-label', 'เปลี่ยนสถานะ');
      fillSelect(select, ['todo', 'doing', 'review', 'done'].map((s) => [s, STATUS_LABEL[s]]), task.status);
      select.addEventListener('change', () => patchTask(task.id, { status: select.value }));
      actions.append(select);
    }
    if (canReturn(task)) {
      const button = el('button', 'button is-danger is-light', 'ตีกลับงาน');
      button.type = 'button';
      button.addEventListener('click', () => returnTask(task.id, button));
      actions.append(button);
    }
    if (actions.childElementCount === 0) actions.hidden = true;

    // ฟอร์มแก้ไข: เฉพาะคนที่มีสิทธิ์
    const form = $('taskForm');
    if (!canEdit(task)) {
      form.hidden = true;
    } else {
      form.hidden = false;
      $('taskTitleInput').value = task.title;
      $('taskNoteInput').value = task.note || '';
      $('taskDueInput').value = toLocalInput(task.dueAt);
      $('taskVisibilityInput').value = task.visibility;
      $('taskDeptField').hidden = true;
      $('taskOwnerField').hidden = false;
      const ownerOptions = [['', 'ยังไม่ระบุ'], ...state.users.map((u) => [u.id, `${u.name} (${u.deptName})`])];
      fillSelect($('taskOwnerInput'), ownerOptions, task.ownerId ?? '');
      $('taskSubmitBtn').textContent = 'บันทึก';
      $('taskDetails').open = true;
    }

    renderTaskExtras(detail);
    $('taskDialog').showModal();
  } catch (err) {
    showStatus(err.message, 'danger');
  }
}

function renderTaskExtras(detail) {
  $('taskExtras').hidden = false;
  const { task, comments, attachments, activity } = detail;

  const commentList = $('commentList');
  commentList.replaceChildren();
  if (comments.length === 0) commentList.append(makeEmptyState('ยังไม่มีคอมเมนต์'));
  for (const comment of comments) {
    const item = el('div', 'comment-item');
    item.append(makeAvatar(comment.avatar));
    const main = el('div', 'comment-main');
    const meta = el('div', 'message-meta');
    meta.append(el('span', 'message-author', comment.author));
    if (comment.visibility === 'dept_only') meta.append(el('span', 'tag is-light is-small', 'เฉพาะแผนก'));
    meta.append(el('time', 'message-time', formatDateTime(comment.createdAt)));
    main.append(meta, el('p', 'comment-body', comment.body));
    item.append(main);
    commentList.append(item);
  }

  const attachmentList = $('attachmentList');
  attachmentList.replaceChildren();
  if (attachments.length === 0) attachmentList.append(el('p', 'help', 'ยังไม่มีไฟล์แนบ'));
  for (const attachment of attachments) {
    const link = el('a');
    link.href = `/api/attachments/${attachment.id}`;
    link.target = '_blank';
    link.rel = 'noopener';
    const img = el('img');
    img.src = `/api/attachments/${attachment.id}`;
    img.alt = attachment.fileName;
    img.loading = 'lazy';
    link.append(img);
    attachmentList.append(link);
  }

  const activityList = $('activityList');
  activityList.replaceChildren();
  for (const item of activity) {
    activityList.append(el('li', '', `${formatDateTime(item.createdAt)} — ${item.userName}: ${ACTIVITY_LABEL[item.action] || item.action}`));
  }
  void task;
}

async function submitTaskForm(event) {
  event.preventDefault();
  const title = $('taskTitleInput').value.trim();
  if (!title) return;
  const payload = {
    title,
    note: $('taskNoteInput').value.trim(),
    dueAt: $('taskDueInput').value ? new Date($('taskDueInput').value).toISOString() : null,
    visibility: $('taskVisibilityInput').value,
  };

  try {
    if (state.editingTaskId) {
      if ($('taskOwnerInput').value !== '') payload.ownerId = Number($('taskOwnerInput').value);
      const result = await api(`/api/tasks/${encodeURIComponent(state.editingTaskId)}`, { method: 'PATCH', body: payload });
      showStatus(describeNotify(result.notify, 'บันทึกแล้ว'), 'success');
      await openTaskDetail(state.editingTaskId);
    } else {
      payload.deptId = Number($('taskDeptInput').value);
      const result = await api('/api/tasks', { method: 'POST', body: payload });
      showStatus(describeNotify(result.notify, `สร้างงาน "${result.task.title}" แล้ว`), 'success');
      closeDialog();
    }
    await loadPage();
    refreshBoardBadge();
  } catch (err) {
    showStatus(err.message, 'danger');
  }
}

async function submitComment(event) {
  event.preventDefault();
  if (!state.detail) return;
  const body = $('commentBody').value.trim();
  if (!body) return;
  const button = $('commentSubmit');
  button.disabled = true;
  try {
    const result = await api(`/api/tasks/${encodeURIComponent(state.detail.task.id)}/comments`, {
      method: 'POST',
      body: { body, visibility: $('commentVisibility').value },
    });
    $('commentBody').value = '';
    showStatus(describeNotify(result.notify, 'ส่งคอมเมนต์แล้ว'), 'success');
    await openTaskDetail(state.detail.task.id);
    await loadPage();
  } catch (err) {
    showStatus(err.message, 'danger');
  } finally {
    button.disabled = false;
  }
}

async function uploadAttachment() {
  if (!state.detail) return;
  const input = $('attachmentInput');
  const file = input.files?.[0];
  if (!file) return;
  const form = new FormData();
  form.append('file', file);
  try {
    await api(`/api/tasks/${encodeURIComponent(state.detail.task.id)}/attachments`, { method: 'POST', form });
    input.value = '';
    showStatus('แนบรูปแล้ว', 'success');
    await openTaskDetail(state.detail.task.id);
  } catch (err) {
    input.value = '';
    showStatus(err.message, 'danger');
  }
}

// ---------- Web Push / PWA ----------
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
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

function showPushHint(text) {
  const hint = $('pushHint');
  if (!hint) return;
  hint.textContent = text;
  hint.classList.remove('is-hidden');
}

function hidePushHint() {
  const hint = $('pushHint');
  if (!hint) return;
  hint.classList.add('is-hidden');
  hint.textContent = '';
}

function refreshPushUI() {
  const badge = $('pushBadge');
  if (!badge) return;
  const status = $('pushStatus');
  const iosHint = $('iosHint');
  const enableBtn = $('enableBtn');
  const disableBtn = $('disableBtn');
  const testBtn = $('testBtn');
  const installBtn = $('installBtn');
  enableBtn.hidden = true;
  disableBtn.hidden = true;
  testBtn.hidden = true;
  iosHint.classList.add('is-hidden');
  hidePushHint();
  if (state.installPrompt) installBtn.hidden = false;

  if (isIOS() && !isStandalone()) {
    badge.textContent = 'ต้องติดตั้งก่อน';
    badge.className = 'tag is-warning is-light';
    status.textContent = 'ต้องเพิ่มแอปนี้ลง Home Screen ก่อน จึงจะเปิดการแจ้งเตือนได้';
    iosHint.classList.remove('is-hidden');
    return;
  }
  if (!pushSupported()) {
    badge.textContent = 'ไม่รองรับ';
    badge.className = 'tag is-danger is-light';
    status.textContent = 'เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือนแบบ Push';
    return;
  }
  const permission = Notification.permission;
  if (permission === 'denied') {
    badge.textContent = 'ถูกบล็อก';
    badge.className = 'tag is-danger is-light';
    status.textContent = 'อุปกรณ์นี้ไม่อนุญาตการแจ้งเตือน';
    showPushHint('เปิดได้อีกครั้งในการตั้งค่าเว็บไซต์ของเบราว์เซอร์ หรือ การตั้งค่า > การแจ้งเตือน (iOS) แล้วเปิดแอปใหม่');
    return;
  }
  if (permission === 'granted' && state.push.subscription && state.push.registration) {
    badge.textContent = 'เปิดอยู่';
    badge.className = 'tag is-success is-light';
    status.textContent = 'อุปกรณ์นี้จะได้รับการแจ้งเตือนตามหมวดที่เลือกไว้';
    testBtn.hidden = false;
    disableBtn.hidden = false;
    return;
  }
  badge.textContent = 'ยังไม่เปิด';
  badge.className = 'tag is-light';
  status.textContent = 'กดปุ่มด้านล่างเพื่ออนุญาตให้อุปกรณ์นี้รับการแจ้งเตือน';
  enableBtn.hidden = false;
}

function subscriptionMatchesKey(sub, publicKey) {
  const current = sub.options?.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  const expected = urlBase64ToUint8Array(publicKey);
  if (bytes.length !== expected.length) return false;
  return bytes.every((value, index) => value === expected[index]);
}

async function ensureSubscription() {
  const reg = state.push.registration || await navigator.serviceWorker.ready;
  state.push.registration = reg;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !subscriptionMatchesKey(sub, state.push.publicKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(state.push.publicKey),
    });
  }
  state.push.subscription = sub;
  return sub;
}

async function syncSubscription() {
  const sub = await ensureSubscription();
  await api('/api/subscriptions', { method: 'POST', body: sub.toJSON() });
  return sub;
}

async function syncPushIfGranted() {
  const config = await api('/api/config');
  state.push.publicKey = config.publicKey;
  if (!('serviceWorker' in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.register('/sw.js');
    state.push.registration = registration;
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'push-received' || event.data?.type === 'notification-click') refreshCurrent();
    });
    if (pushSupported() && Notification.permission === 'granted') {
      try {
        await syncSubscription();
      } catch (err) {
        console.warn('ซิงก์การแจ้งเตือนไม่สำเร็จ', err);
      }
    }
  } catch (err) {
    console.warn('ลงทะเบียน service worker ไม่สำเร็จ', err);
  }
}

function bindPushButtons() {
  $('enableBtn')?.addEventListener('click', async () => {
    if (!state.push.publicKey) {
      showStatus('ยังโหลดข้อมูลไม่เสร็จ ลองใหม่อีกครั้ง', 'warning');
      return;
    }
    const button = $('enableBtn');
    button.classList.add('is-loading');
    button.disabled = true;
    try {
      // ต้องเรียกจากคลิกของผู้ใช้เท่านั้น โดยเฉพาะบน iOS
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        refreshPushUI();
        showStatus('ยังไม่ได้อนุญาตการแจ้งเตือน — เปิดได้จากการตั้งค่าเว็บไซต์ของเบราว์เซอร์', 'warning');
        return;
      }
      await syncSubscription();
      refreshPushUI();
      showStatus('เปิดการแจ้งเตือนบนอุปกรณ์นี้แล้ว', 'success');
    } catch (err) {
      showStatus(err?.message || 'เปิดการแจ้งเตือนไม่สำเร็จ', 'danger');
      refreshPushUI();
    } finally {
      button.classList.remove('is-loading');
      button.disabled = false;
    }
  });

  $('disableBtn')?.addEventListener('click', async () => {
    const button = $('disableBtn');
    button.disabled = true;
    try {
      const sub = state.push.subscription || await state.push.registration?.pushManager.getSubscription();
      if (sub) {
        try {
          await api('/api/subscriptions', { method: 'DELETE', body: { endpoint: sub.endpoint } });
        } catch (err) {
          console.warn('ลบ subscription ฝั่งเซิร์ฟเวอร์ไม่สำเร็จ', err);
        }
        await sub.unsubscribe();
      }
      state.push.subscription = null;
      refreshPushUI();
      showStatus('ปิดการแจ้งเตือนบนอุปกรณ์นี้แล้ว', 'info');
    } catch (err) {
      showStatus(err?.message || 'ปิดการแจ้งเตือนไม่สำเร็จ', 'danger');
    } finally {
      button.disabled = false;
    }
  });

  $('testBtn')?.addEventListener('click', async () => {
    const button = $('testBtn');
    button.classList.add('is-loading');
    button.disabled = true;
    try {
      const { notify } = await api('/api/notifications/test', { method: 'POST' });
      showStatus(describeNotify(notify, 'ส่งแจ้งเตือนทดสอบแล้ว'), notify?.failed > 0 ? 'warning' : 'success');
    } catch (err) {
      showStatus(err.message, 'danger');
    } finally {
      button.classList.remove('is-loading');
      button.disabled = false;
    }
  });

  $('installBtn')?.addEventListener('click', async () => {
    const promptEvent = state.installPrompt;
    if (!promptEvent) return;
    state.installPrompt = null;
    $('installBtn').hidden = true;
    promptEvent.prompt();
    try {
      await promptEvent.userChoice;
    } catch (err) {
      console.warn('ยกเลิกการติดตั้ง', err);
    }
  });
}

function setupPush() {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.installPrompt = event;
    refreshPushUI();
  });
  window.addEventListener('appinstalled', () => {
    state.installPrompt = null;
    refreshPushUI();
    showStatus('ติดตั้งแอปแล้ว เปิดจากไอคอนบนอุปกรณ์ได้เลย', 'success');
  });
}

// ---------- init ----------
function bindNav() {
  for (const link of document.querySelectorAll('[data-page]')) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      setPage(link.dataset.page);
    });
  }
  for (const link of document.querySelectorAll('#boardTabs [data-board]')) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      for (const other of document.querySelectorAll('#boardTabs [data-board]')) {
        other.parentElement.classList.toggle('is-active', other === link);
      }
      state.boardTab = link.dataset.board;
      loadBoard().catch((err) => showStatus(err.message, 'danger'));
    });
  }
  $('deptFilter').addEventListener('change', () => {
    state.deptFilter = Number($('deptFilter').value);
    loadBoard().catch((err) => showStatus(err.message, 'danger'));
  });
}

async function init() {
  $('pinForm').addEventListener('submit', submitPin);
  $('pinBack').addEventListener('click', () => {
    $('pinForm').hidden = true;
    $('loginPick').hidden = false;
    $('loginError').hidden = true;
  });
  bindNav();
  setupFabAndDialog();
  refreshPushUI();

  try {
    const me = await api('/api/auth/me');
    await enterApp(me.user);
  } catch {
    showLoginView();
  }
}

init().catch((err) => {
  console.error(err);
  showLoginView();
});
