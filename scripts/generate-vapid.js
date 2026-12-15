// สร้างคีย์ VAPID และเขียนลง .env (ไม่เขียนทับไฟล์เดิม ยกเว้นสั่ง --force)
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as webpush from 'web-push';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(root, '.env');
const force = process.argv.includes('--force');

if (existsSync(envFile) && !force) {
  console.error('.env มีอยู่แล้ว — ใช้ --force ถ้าต้องการสร้างคีย์ใหม่ (อุปกรณ์เดิมจะต้องเปิดแจ้งเตือนใหม่)');
  process.exit(1);
}

const keys = webpush.generateVAPIDKeys();
const subject = process.env.VAPID_SUBJECT || 'mailto:admin@example.com';
const content = [
  '# สร้างโดย scripts/generate-vapid.js — ห้าม commit ไฟล์นี้',
  `VAPID_PUBLIC_KEY=${keys.publicKey}`,
  `VAPID_PRIVATE_KEY=${keys.privateKey}`,
  `VAPID_SUBJECT=${subject}`,
  'PORT=3000',
  'HOST=127.0.0.1',
  '',
].join('\n');

writeFileSync(envFile, content, { mode: 0o600 });
console.log('สร้าง .env พร้อมคีย์ VAPID แล้ว');
console.log(`public key: ${keys.publicKey.slice(0, 16)}…`);
