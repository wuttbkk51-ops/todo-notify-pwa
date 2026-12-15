// ตัวควบคุมแชท: แท็บงาน/แชท, avatar, emoji, สติกเกอร์ และโหลดข้อความใหม่ด้วย polling
const POLL_MS = 4000;
const STORAGE_NAME = 'ilovemyjobs.chat.name';
const STORAGE_AVATAR = 'ilovemyjobs.chat.avatar';

// emoji ใช้ Unicode ของระบบ แทรกที่ตำแหน่ง cursor ในช่องพิมพ์
const EMOJI_GROUPS = [
  { label: 'หน้าตา', items: ['😀', '😁', '😂', '🤣', '😊', '😍', '🥰', '😘', '😎', '🤔', '😅', '😭', '😡', '🥳', '😴', '🤗'] },
  { label: 'ท่าทาง', items: ['👍', '👎', '👏', '🙏', '👌', '💪', '✌️', '🤝', '👋', '🙌', '🫶', '👀'] },
  { label: 'สัญลักษณ์', items: ['❤️', '💖', '💯', '✨', '🔥', '⭐', '🎉', '🎁', '🚀', '✅', '❗', '❓'] },
];

const ui = {
  tabTasksItem: document.getElementById('tabTasksItem'),
  tabChatItem: document.getElementById('tabChatItem'),
  tabTasks: document.getElementById('tabTasks'),
  tabChat: document.getElementById('tabChat'),
  tasksPanel: document.getElementById('tasksPanel'),
  chatPanel: document.getElementById('chatPanel'),
  chatDot: document.getElementById('chatDot'),
  myAvatar: document.getElementById('myAvatar'),
  chatName: document.getElementById('chatName'),
  avatarBtn: document.getElementById('avatarBtn'),
  avatarPicker: document.getElementById('avatarPicker'),
  messageList: document.getElementById('messageList'),
  chatEmpty: document.getElementById('chatEmpty'),
  messageForm: document.getElementById('messageForm'),
  messageBody: document.getElementById('messageBody'),
  emojiBtn: document.getElementById('emojiBtn'),
  stickerBtn: document.getElementById('stickerBtn'),
  emojiPicker: document.getElementById('emojiPicker'),
  stickerPicker: document.getElementById('stickerPicker'),
  sendBtn: document.getElementById('sendBtn'),
  chatStatus: document.getElementById('chatStatus'),
};

const state = {
  activeTab: 'tasks',
  avatars: [],
  avatarById: new Map(),
  stickers: [],
  stickerById: new Map(),
  loaded: false,
  lastMessageId: 0,
  shownIds: new Set(),
  polling: false,
  sending: false,
};

async function request(path, options = {}) {
  const init = { method: options.method || 'GET', headers: {} };
  if (options.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  const res = await fetch(path, init);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) throw new Error(data?.error || `เซิร์ฟเวอร์ตอบกลับ ${res.status}`);
  return data;
}

function formatTime(iso) {
  try {
    return new Intl.DateTimeFormat('th-TH', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function setChatStatus(text, type = 'info') {
  if (!text) {
    ui.chatStatus.className = 'help mt-2 is-hidden';
    ui.chatStatus.textContent = '';
    return;
  }
  const color = type === 'danger' ? 'is-danger' : type === 'success' ? 'is-success' : 'is-info';
  ui.chatStatus.className = `help mt-2 ${color}`;
  ui.chatStatus.textContent = text;
}

function describeNotify(notify, prefix) {
  if (!notify || notify.total === 0) return `${prefix} — ยังไม่มีอุปกรณ์ที่เปิดแจ้งเตือน`;
  let text = `${prefix} — แจ้งเตือน ${notify.sent}/${notify.total} อุปกรณ์`;
  if (notify.failed > 0) text += `, ล้มเหลว ${notify.failed}`;
  return text;
}

function setTab(tab) {
  state.activeTab = tab;
  const isChat = tab === 'chat';
  ui.tasksPanel.hidden = isChat;
  ui.chatPanel.hidden = !isChat;
  ui.tabTasksItem.classList.toggle('is-active', !isChat);
  ui.tabChatItem.classList.toggle('is-active', isChat);
  ui.tabTasks.setAttribute('aria-selected', String(!isChat));
  ui.tabChat.setAttribute('aria-selected', String(isChat));
  if (isChat) {
    ui.chatDot.hidden = true;
    closePickers();
    scrollToBottom();
    poll();
  }
}

function scrollToBottom() {
  if (ui.chatPanel.hidden) return;
  ui.messageList.scrollTop = ui.messageList.scrollHeight;
}

function closePickers() {
  ui.avatarPicker.hidden = true;
  ui.emojiPicker.hidden = true;
  ui.stickerPicker.hidden = true;
  ui.avatarBtn.setAttribute('aria-expanded', 'false');
  ui.emojiBtn.setAttribute('aria-expanded', 'false');
  ui.stickerBtn.setAttribute('aria-expanded', 'false');
}

function togglePicker(picker, button) {
  const willOpen = picker.hidden;
  closePickers();
  picker.hidden = !willOpen;
  button.setAttribute('aria-expanded', String(willOpen));
}

function currentAvatar() {
  const id = localStorage.getItem(STORAGE_AVATAR);
  return state.avatarById.get(id) || state.avatars[0] || { id: 'cat', emoji: '🐱', color: '#ffe0c2' };
}

function renderMyAvatar() {
  const avatar = currentAvatar();
  ui.myAvatar.textContent = avatar.emoji;
  ui.myAvatar.style.background = avatar.color;
}

function renderAvatarPicker() {
  ui.avatarPicker.replaceChildren();
  for (const avatar of state.avatars) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'avatar-choice';
    button.style.background = avatar.color;
    button.textContent = avatar.emoji;
    button.setAttribute('aria-label', `ใช้ avatar ${avatar.id}`);
    if (avatar.id === currentAvatar().id) button.classList.add('is-selected');
    button.addEventListener('click', () => {
      localStorage.setItem(STORAGE_AVATAR, avatar.id);
      renderMyAvatar();
      closePickers();
    });
    ui.avatarPicker.append(button);
  }
}

function renderEmojiPicker() {
  ui.emojiPicker.replaceChildren();
  for (const group of EMOJI_GROUPS) {
    const title = document.createElement('div');
    title.className = 'picker-title';
    title.textContent = group.label;
    const grid = document.createElement('div');
    grid.className = 'emoji-grid';
    for (const emoji of group.items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'emoji-choice';
      button.textContent = emoji;
      button.setAttribute('aria-label', `แทรก ${emoji}`);
      button.addEventListener('click', () => insertEmoji(emoji));
      grid.append(button);
    }
    ui.emojiPicker.append(title, grid);
  }
}

function renderStickerPicker() {
  ui.stickerPicker.replaceChildren();
  for (const sticker of state.stickers) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sticker-choice';
    button.title = sticker.label;
    button.setAttribute('aria-label', `ส่งสติกเกอร์ ${sticker.label}`);
    const img = document.createElement('img');
    img.src = sticker.src;
    img.alt = '';
    img.loading = 'lazy';
    button.append(img);
    button.addEventListener('click', () => sendMessage({ body: '', sticker: sticker.id }));
    ui.stickerPicker.append(button);
  }
}

function insertEmoji(emoji) {
  const input = ui.messageBody;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  input.value = input.value.slice(0, start) + emoji + input.value.slice(end);
  const caret = start + emoji.length;
  input.setSelectionRange(caret, caret);
  input.focus();
}

function createAvatarElement(avatar) {
  const el = document.createElement('span');
  el.className = 'chat-avatar chat-avatar-sm';
  el.style.background = avatar.color;
  el.textContent = avatar.emoji;
  el.setAttribute('aria-hidden', 'true');
  return el;
}

function appendMessage(message) {
  if (state.shownIds.has(message.id)) return false;
  state.shownIds.add(message.id);
  state.lastMessageId = Math.max(state.lastMessageId, message.id);

  const avatar = state.avatarById.get(message.avatar) || { emoji: '🙂', color: '#e6e9f0' };
  const item = document.createElement('div');
  item.className = 'message-item';

  const main = document.createElement('div');
  main.className = 'message-main';

  const meta = document.createElement('div');
  meta.className = 'message-meta';
  const author = document.createElement('span');
  author.className = 'message-author';
  author.textContent = message.author;
  const time = document.createElement('time');
  time.className = 'message-time';
  time.dateTime = message.createdAt;
  time.textContent = formatTime(message.createdAt);
  meta.append(author, time);

  main.append(meta);
  if (message.body) {
    const body = document.createElement('p');
    body.className = 'message-body';
    body.textContent = message.body;
    main.append(body);
  }
  if (message.sticker) {
    const sticker = state.stickerById.get(message.sticker);
    if (sticker) {
      const img = document.createElement('img');
      img.className = 'message-sticker';
      img.src = sticker.src;
      img.alt = `สติกเกอร์ ${sticker.label}`;
      img.loading = 'lazy';
      main.append(img);
    }
  }

  item.append(createAvatarElement(avatar), main);
  ui.messageList.append(item);
  ui.chatEmpty.hidden = true;
  return true;
}

// โหลดข้อความใหม่กว่า lastMessageId (รอบแรกโหลด 50 ล่าสุด)
async function poll() {
  if (state.polling || document.visibilityState === 'hidden') return;
  state.polling = true;
  try {
    const query = state.loaded ? `?after=${state.lastMessageId}` : '';
    const data = await request(`/api/messages${query}`);
    let added = 0;
    for (const message of data.messages) {
      if (appendMessage(message)) added += 1;
    }
    state.loaded = true;
    if (added > 0) {
      if (state.activeTab === 'chat') scrollToBottom();
      else ui.chatDot.hidden = false;
    }
  } catch (err) {
    console.warn('โหลดข้อความไม่สำเร็จ', err);
  } finally {
    state.polling = false;
  }
}

async function loadCatalog() {
  const catalog = await request('/api/chat/catalog');
  state.avatars = catalog.avatars;
  state.avatarById = new Map(catalog.avatars.map((avatar) => [avatar.id, avatar]));
  state.stickers = catalog.stickers;
  state.stickerById = new Map(catalog.stickers.map((sticker) => [sticker.id, sticker]));
  renderMyAvatar();
  renderAvatarPicker();
  renderEmojiPicker();
  renderStickerPicker();
}

async function sendMessage({ body, sticker = null }) {
  if (state.sending) return;
  const author = ui.chatName.value.trim() || 'ไม่ระบุชื่อ';
  if (author.length > 40) {
    setChatStatus('ชื่อยาวเกิน 40 ตัวอักษร', 'danger');
    return;
  }
  const text = body.trim();
  if (!text && !sticker) {
    setChatStatus('พิมพ์ข้อความหรือเลือกสติกเกอร์ก่อน', 'danger');
    ui.messageBody.focus();
    return;
  }

  state.sending = true;
  ui.sendBtn.disabled = true;
  try {
    const data = await request('/api/messages', {
      method: 'POST',
      body: { author, avatar: currentAvatar().id, body: text, sticker },
    });
    appendMessage(data.message);
    if (state.lastMessageId === data.message.id) ui.chatDot.hidden = true;
    if (!sticker) ui.messageBody.value = '';
    closePickers();
    scrollToBottom();
    setChatStatus(describeNotify(data.notify, 'ส่งแล้ว'), data.notify?.failed > 0 ? 'info' : 'success');
  } catch (err) {
    setChatStatus(err?.message || 'ส่งข้อความไม่สำเร็จ', 'danger');
  } finally {
    state.sending = false;
    ui.sendBtn.disabled = false;
  }
}

export function initChat() {
  ui.chatName.value = localStorage.getItem(STORAGE_NAME) || '';
  ui.chatName.addEventListener('input', () => {
    localStorage.setItem(STORAGE_NAME, ui.chatName.value);
  });

  ui.tabTasks.addEventListener('click', (event) => {
    event.preventDefault();
    setTab('tasks');
  });
  ui.tabChat.addEventListener('click', (event) => {
    event.preventDefault();
    setTab('chat');
  });

  ui.avatarBtn.addEventListener('click', () => togglePicker(ui.avatarPicker, ui.avatarBtn));
  ui.emojiBtn.addEventListener('click', () => togglePicker(ui.emojiPicker, ui.emojiBtn));
  ui.stickerBtn.addEventListener('click', () => togglePicker(ui.stickerPicker, ui.stickerBtn));

  ui.messageForm.addEventListener('submit', (event) => {
    event.preventDefault();
    sendMessage({ body: ui.messageBody.value });
  });

  // ปิดแผงเลือกเมื่อคลิกที่อื่น หรือกด Escape
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.picker-panel, #avatarBtn, #emojiBtn, #stickerBtn')) closePickers();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closePickers();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') poll();
  });

  const params = new URLSearchParams(window.location.search);
  if (params.get('tab') === 'chat') setTab('chat');

  loadCatalog().catch((err) => {
    console.warn('โหลดตัวเลือกแชทไม่สำเร็จ', err);
    setChatStatus('โหลดตัวเลือกแชทไม่สำเร็จ — รีเฟรชหน้าเพื่อลองใหม่', 'danger');
  });

  poll();
  setInterval(poll, POLL_MS);

  return {
    open() {
      setTab('chat');
    },
    refresh() {
      poll();
    },
  };
}
