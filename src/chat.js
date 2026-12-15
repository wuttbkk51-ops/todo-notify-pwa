// แคตตาล็อก avatar/สติกเกอร์ของแชท และตัวตรวจข้อความ
export const MAX_AUTHOR = 40;
export const MAX_BODY = 1000;

// avatar เป็น emoji preset พร้อมสีพื้นวงกลม (id ต้องตรงกับฝั่ง client)
export const AVATARS = [
  { id: 'cat', emoji: '🐱', color: '#ffe0c2' },
  { id: 'dog', emoji: '🐶', color: '#f5e0c8' },
  { id: 'fox', emoji: '🦊', color: '#ffd9c7' },
  { id: 'bear', emoji: '🐻', color: '#e8d8c8' },
  { id: 'panda', emoji: '🐼', color: '#e6e9f0' },
  { id: 'lion', emoji: '🦁', color: '#ffedb8' },
  { id: 'frog', emoji: '🐸', color: '#d4f5c8' },
  { id: 'octopus', emoji: '🐙', color: '#ffd6e8' },
  { id: 'unicorn', emoji: '🦄', color: '#ecdcff' },
  { id: 'robot', emoji: '🤖', color: '#d6e8ff' },
  { id: 'alien', emoji: '👽', color: '#d9f7ec' },
  { id: 'ghost', emoji: '👻', color: '#eceff6' },
  { id: 'star', emoji: '⭐', color: '#fff3c4' },
  { id: 'rocket', emoji: '🚀', color: '#d9e2ff' },
  { id: 'sun', emoji: '🌞', color: '#ffe9b8' },
  { id: 'heart', emoji: '💖', color: '#ffd6e0' },
];

// สติกเกอร์จาก Microsoft Fluent Emoji (สัญญาอนุญาต MIT)
export const STICKERS = [
  { id: 'smile', label: 'ยิ้ม', src: '/stickers/smile.png' },
  { id: 'joy', label: 'หัวเราะ', src: '/stickers/joy.png' },
  { id: 'wink', label: 'ขยิบตา', src: '/stickers/wink.png' },
  { id: 'heart-eyes', label: 'ตาหัวใจ', src: '/stickers/heart-eyes.png' },
  { id: 'cool', label: 'แว่นกันแดด', src: '/stickers/cool.png' },
  { id: 'thinking', label: 'คิดหนัก', src: '/stickers/thinking.png' },
  { id: 'cry', label: 'ร้องไห้', src: '/stickers/cry.png' },
  { id: 'heart', label: 'หัวใจ', src: '/stickers/heart.png' },
  { id: 'thumbs-up', label: 'เยี่ยม', src: '/stickers/thumbs-up.png' },
  { id: 'thumbs-down', label: 'ไม่โอเค', src: '/stickers/thumbs-down.png' },
  { id: 'clap', label: 'ปรบมือ', src: '/stickers/clap.png' },
  { id: 'pray', label: 'ขอบคุณ', src: '/stickers/pray.png' },
  { id: 'ok', label: 'โอเค', src: '/stickers/ok.png' },
  { id: 'muscle', label: 'สู้ ๆ', src: '/stickers/muscle.png' },
  { id: 'party', label: 'ฉลอง', src: '/stickers/party.png' },
  { id: 'sparkles', label: 'ประกาย', src: '/stickers/sparkles.png' },
  { id: 'star', label: 'ดาว', src: '/stickers/star.png' },
  { id: 'fire', label: 'ไฟ', src: '/stickers/fire.png' },
  { id: 'rocket', label: 'พุ่งทะยาน', src: '/stickers/rocket.png' },
  { id: 'trophy', label: 'ถ้วยรางวัล', src: '/stickers/trophy.png' },
  { id: 'gift', label: 'ของขวัญ', src: '/stickers/gift.png' },
  { id: 'cake', label: 'เค้ก', src: '/stickers/cake.png' },
  { id: 'pizza', label: 'พิซซ่า', src: '/stickers/pizza.png' },
  { id: 'coffee', label: 'กาแฟ', src: '/stickers/coffee.png' },
  { id: 'cat', label: 'แมว', src: '/stickers/cat.png' },
  { id: 'dog', label: 'หมา', src: '/stickers/dog.png' },
  { id: 'rainbow', label: 'รุ้ง', src: '/stickers/rainbow.png' },
  { id: 'sun', label: 'แดด', src: '/stickers/sun.png' },
  { id: 'hundred', label: 'ร้อยแต้ม', src: '/stickers/hundred.png' },
  { id: 'check', label: 'เรียบร้อย', src: '/stickers/check.png' },
];

const avatarIds = new Set(AVATARS.map((avatar) => avatar.id));
const stickerById = new Map(STICKERS.map((sticker) => [sticker.id, sticker]));

export function normalizeMessage(input) {
  if (!input || typeof input !== 'object') return { ok: false, error: 'ข้อมูลข้อความไม่ถูกต้อง' };

  const author = typeof input.author === 'string' ? input.author.trim() : '';
  if (!author || author.length > MAX_AUTHOR) {
    return { ok: false, error: `กรุณาตั้งชื่อ 1-${MAX_AUTHOR} ตัวอักษร` };
  }
  if (!avatarIds.has(input.avatar)) return { ok: false, error: 'avatar ไม่ถูกต้อง' };

  const body = typeof input.body === 'string' ? input.body.trim() : '';
  if (body.length > MAX_BODY) return { ok: false, error: `ข้อความยาวเกิน ${MAX_BODY} ตัวอักษร` };

  const sticker = input.sticker ?? null;
  if (sticker !== null && !stickerById.has(sticker)) return { ok: false, error: 'ไม่พบสติกเกอร์นี้' };
  if (!body && !sticker) return { ok: false, error: 'พิมพ์ข้อความหรือเลือกสติกเกอร์ก่อน' };

  return { ok: true, value: { author, avatar: input.avatar, body, sticker } };
}

// ข้อความสั้น ๆ สำหรับแสดงใน push notification
export function describeForPush(message) {
  if (message.body) return message.body;
  return `[สติกเกอร์] ${stickerById.get(message.sticker)?.label ?? ''}`.trim();
}
