// ตัวควบคุมแท็บอัปเดต/แชท: ตัวเลือก emoji, สติกเกอร์ และโหลดข้อความใหม่ด้วย polling
const POLL_MS = 4000;

// emoji ใช้ Unicode ของระบบ แทรกที่ตำแหน่ง cursor ในช่องพิมพ์
const EMOJI_GROUPS = [
  { label: 'หน้าตา', items: ['😀', '😁', '😂', '🤣', '😊', '😍', '🥰', '😘', '😎', '🤔', '😅', '😭', '😡', '🥳', '😴', '🤗'] },
  { label: 'ท่าทาง', items: ['👍', '👎', '👏', '🙏', '👌', '💪', '✌️', '🤝', '👋', '🙌', '🫶', '👀'] },
  { label: 'สัญลักษณ์', items: ['❤️', '💖', '💯', '✨', '🔥', '⭐', '🎉', '🎁', '🚀', '✅', '❗', '❓'] },
];

const byId = (id) => document.getElementById(id);

const ui = {
  feedUpdate: byId('feedUpdate'),
  chatPanel: byId('chatPanel'),
  feedUpdateTab: byId('feedUpdateTab'),
  feedChatTab: byId('feedChatTab'),
  feedTabUpdate: byId('feedTabUpdate'),
  feedTabChat: byId('feedTabChat'),
  chatDot: byId('chatDot'),
  messageList: byId('messageList'),
  chatEmpty: byId('chatEmpty'),
  messageForm: byId('messageForm'),
  messageBody: byId('messageBody'),
  emojiBtn: byId('emojiBtn'),
  stickerBtn: byId('stickerBtn'),
  emojiPicker: byId('emojiPicker'),
  stickerPicker: byId('stickerPicker'),
  sendBtn: byId('sendBtn'),
  chatStatus: byId('chatStatus'),
};

const state = {
  open: false,
  started: false,
  avatars: [],
  avatarById: new Map(),
  stickers: [],
  stickerById: new Map(),
  loaded: false,
  lastMessageId: 0,
  shownIds: new Set(),
  unread: 0,
  polling: false,
  sending: false,
  onUnread: null,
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
  let text = `${prefix} — แจ้งเตือน ${notify.sent}/${notify.total} เครื่อง`;
  if (notify.failed > 0) text += `, ล้มเหลว ${notify.failed}`;
  return text;
}

function setUnread(count) {
  state.unread = count;
  ui.chatDot.hidden = count === 0;
  if (state.onUnread) state.onUnread(count);
}

function closePickers() {
  ui.emojiPicker.hidden = true;
  ui.stickerPicker.hidden = true;
  ui.emojiBtn.setAttribute('aria-expanded', 'false');
  ui.stickerBtn.setAttribute('aria-expanded', 'false');
}

function togglePicker(picker, button) {
  const willOpen = picker.hidden;
  closePickers();
  picker.hidden = !willOpen;
  button.setAttribute('aria-expanded', String(willOpen));
}

function scrollToBottom() {
  if (ui.chatPanel.hidden) return;
  ui.messageList.scrollTop = ui.messageList.scrollHeight;
}

function showUpdate() {
  state.open = false;
  ui.feedUpdate.hidden = false;
  ui.chatPanel.hidden = true;
  ui.feedUpdateTab.classList.add('is-active');
  ui.feedChatTab.classList.remove('is-active');
  closePickers();
}

function openChat() {
  state.open = true;
  ui.feedUpdate.hidden = true;
  ui.chatPanel.hidden = false;
  ui.feedChatTab.classList.add('is-active');
  ui.feedUpdateTab.classList.remove('is-active');
  closePickers();
  setUnread(0);
  scrollToBottom();
  poll();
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

function appendMessage(message) {
  if (state.shownIds.has(message.id)) return false;
  state.shownIds.add(message.id);
  state.lastMessageId = Math.max(state.lastMessageId, message.id);

  const avatar = state.avatarById.get(message.avatar) || { emoji: '🙂', color: '#e6e9f0' };
  const item = document.createElement('div');
  item.className = 'message-item';

  const avatarEl = document.createElement('span');
  avatarEl.className = 'chat-avatar chat-avatar-sm';
  avatarEl.style.background = avatar.color;
  avatarEl.textContent = avatar.emoji;
  avatarEl.setAttribute('aria-hidden', 'true');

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

  item.append(avatarEl, main);
  ui.messageList.append(item);
  ui.chatEmpty.hidden = true;
  return true;
}

// โหลดข้อความใหม่กว่า lastMessageId (รอบแรกโหลด 50 ล่าสุด)
async function poll() {
  if (!state.started || state.polling || document.visibilityState === 'hidden') return;
  state.polling = true;
  try {
    const query = state.loaded ? `?after=${state.lastMessageId}` : '';
    const data = await request(`/api/messages${query}`);
    let added = 0;
    for (const message of data.messages) {
      if (appendMessage(message)) added += 1;
    }
    const firstLoad = !state.loaded;
    state.loaded = true;
    if (added > 0) {
      if (state.open) scrollToBottom();
      else if (!firstLoad) setUnread(state.unread + added);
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
  renderEmojiPicker();
  renderStickerPicker();
}

async function sendMessage({ body, sticker = null }) {
  if (state.sending) return;
  const text = (body || '').trim();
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
      body: { body: text, sticker },
    });
    appendMessage(data.message);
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

let chatApi = {
  open() {},
  showUpdate() {},
  isChatOpen() {
    return false;
  },
  refresh() {},
  reset() {},
};

export function initChat({ onUnread = null } = {}) {
  if (state.started) return chatApi;
  state.started = true;
  state.onUnread = onUnread;

  ui.feedTabUpdate.addEventListener('click', (event) => {
    event.preventDefault();
    showUpdate();
  });
  ui.feedTabChat.addEventListener('click', (event) => {
    event.preventDefault();
    openChat();
  });

  ui.emojiBtn.addEventListener('click', () => togglePicker(ui.emojiPicker, ui.emojiBtn));
  ui.stickerBtn.addEventListener('click', () => togglePicker(ui.stickerPicker, ui.stickerBtn));

  ui.messageForm.addEventListener('submit', (event) => {
    event.preventDefault();
    sendMessage({ body: ui.messageBody.value });
  });

  // ปิดแผงเลือกเมื่อคลิกที่อื่น หรือกด Escape
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.picker-panel, #emojiBtn, #stickerBtn')) closePickers();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closePickers();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') poll();
  });

  loadCatalog().catch((err) => {
    console.warn('โหลดตัวเลือกแชทไม่สำเร็จ', err);
    setChatStatus('โหลดตัวเลือกแชทไม่สำเร็จ — รีเฟรชหน้าเพื่อลองใหม่', 'danger');
  });
  poll();
  setInterval(poll, POLL_MS);

  chatApi = {
    open() {
      openChat();
    },
    showUpdate,
    isChatOpen() {
      return state.open;
    },
    refresh() {
      if (state.open) poll();
    },
    // เรียกหลัง login ใหม่เพื่อล้างสถานะแชทเดิม
    reset() {
      state.loaded = false;
      state.lastMessageId = 0;
      state.shownIds.clear();
      ui.messageList.replaceChildren();
      ui.chatEmpty.hidden = false;
      setUnread(0);
      poll();
    },
  };
  return chatApi;
}

