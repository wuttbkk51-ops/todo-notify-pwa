// จุดเริ่มเซิร์ฟเวอร์ i Love My Jobs
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './src/app.js';
import { createStore } from './src/store.js';
import { createPushService } from './src/push.js';
import { createReminderScheduler } from './src/reminders.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env;
if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
  console.error('ยังไม่มีคีย์ VAPID — รัน `npm run vapid` ก่อน');
  process.exit(1);
}

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';
const dataDir = process.env.DATA_DIR || path.join(root, 'data');

const store = await createStore(dataDir);
const push = createPushService({
  store,
  publicKey: VAPID_PUBLIC_KEY,
  privateKey: VAPID_PRIVATE_KEY,
  subject: process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
});
const app = createApp({ store, push });
const reminders = createReminderScheduler({ store, push });
reminders.start();

app.listen(port, host, () => {
  console.log(`i Love My Jobs ทำงานที่ http://${host}:${port} (ข้อมูล: ${path.relative(root, dataDir)})`);
});
