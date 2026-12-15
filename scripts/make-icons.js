// สร้างไอคอน PNG ของ PWA โดยไม่ต้องใช้ dependency ภายนอก
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

// ตาราง CRC32 สำหรับ PNG chunk
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  typeBuf.copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 8 + data.length);
  return out;
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ระยะจากจุดถึงส่วนของเส้นตรง
function distanceToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// วาดพื้นหลังไล่สีน้ำเงินและเครื่องหมายถูกสีขาว (รองรับ maskable ในตัว)
function drawIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = size >= 512 ? 4 : 3;
  const radius = 0.062;
  const points = [
    [0.27, 0.52, 0.43, 0.68],
    [0.43, 0.68, 0.74, 0.34],
  ];
  const from = [72, 95, 199];
  const to = [109, 142, 240];

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let markHits = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const x = (px + (sx + 0.5) / samples) / size;
          const y = (py + (sy + 0.5) / samples) / size;
          const nearMark = points.some(([ax, ay, bx, by]) => distanceToSegment(x, y, ax, ay, bx, by) <= radius);
          if (nearMark) markHits += 1;
        }
      }
      const total = samples * samples;
      const mix = (px / size + py / size) / 2;
      const bg = from.map((value, i) => Math.round(value + (to[i] - value) * mix));
      const white = markHits / total;
      const color = bg.map((value) => Math.round(value + (255 - value) * white));
      const index = (py * size + px) * 4;
      rgba[index] = color[0];
      rgba[index + 1] = color[1];
      rgba[index + 2] = color[2];
      rgba[index + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

mkdirSync(outDir, { recursive: true });
const icons = [
  ['icon-180.png', 180],
  ['icon-192.png', 192],
  ['icon-512.png', 512],
  ['icon-maskable-512.png', 512],
];

for (const [name, size] of icons) {
  writeFileSync(path.join(outDir, name), drawIcon(size));
  console.log(`สร้าง ${name} (${size}x${size})`);
}
