# i Love My Jobs — ระบบประสานงานทีม (PWA)

PWA สำหรับทีม 5–10 คน 3 แผนก (office, ช่าง, หน้าร้าน): งาน, ส่งต่อข้ามแผนก, คอมเมนต์/รูป, แชท และ Web Push ไปทุกอุปกรณ์ (iPhone, Android, PC) — Node.js + Express 5 + Bulma + SQLite (`node:sqlite`) + `web-push`

## ฟีเจอร์

- **Login ด้วย PIN** (4–6 หลัก) — admin สร้างผู้ใช้/แผนก/รีเซ็ต PIN; Admin เริ่มต้นตั้ง PIN ครั้งแรกตอน login
- **งาน**: สร้างงานด่วน (กรอกแค่ชื่องาน), รายละเอียด/กำหนดส่ง/การมองเห็น (`all` ทุกคน, `dept` แผนกที่เกี่ยวข้อง, `personal` ส่วนตัว) ซ่อนใต้ "เพิ่มรายละเอียด"
- **บอร์ด (Board)** 3 แท็บ:
  - แผนกฉัน: Kanban 5 คอลัมน์ `รอรับงาน / ต้องทำ / กำลังทำ / รอตรวจ / เสร็จ` (drag & drop บน PC, ปุ่มเปลี่ยนสถานะบนมือถือ)
  - ส่งต่อ: ขาเข้า/ขาออก + งานข้ามแผนก
  - ทั้งหมด: Swimlane แยกตามแผนก (ตาม visibility)
- **วันนี้ (Today)**: งานของฉัน + เลยกำหนด + ครบกำหนดวันนี้
- **ส่งต่อข้ามแผนก**: สร้างให้แผนกอื่น → `inbox` (ยังไม่มี owner) → สมาชิกแผนกปลายทางกด "รับงาน" → ทำ → เสร็จ แจ้งกลับผู้ขออัตโนมัติ → ผู้ขอ "ตีกลับ" ได้
- **คอมเมนต์** แนบการ์ดงาน: `ทุกคนที่เกี่ยวข้อง` หรือ `เฉพาะแผนกที่ทำงานนี้`, รองรับ `@ชื่อ` (แจ้งเตือน), แนบรูปได้ (≤ 5MB: jpeg/png/webp/gif)
- **อัปเดต (Feed)**: activity ล่าสุด + คอมเมนต์ล่าสุด และแท็บ **แชท** (ห้องเดียว, มี emoji picker, สติกเกอร์ Fluent Emoji MIT, avatar จากโปรไฟล์)
- **ฉัน (Me)**: เปลี่ยน avatar, เปิด/ปิดแจ้งเตือนรายหมวด (inbox / assigned / mention / due / stale / chat), เปิด Push/ทดสอบ/ติดตั้งแอป, สรุปภาพรวม, (admin) จัดการผู้ใช้/แผนก/ชั่วโมงเตือน inbox, ออกจากระบบ
- **Web Push**: แจ้งตามเหตุการณ์และตามคน/แผนก; ส่งตาม pref ของแต่ละคน; ลบ subscription ที่ 404/410; เตือนงานค้าง inbox เกินเวลาที่ตั้ง (default 4 ชม.) และงานใกล้/เลยกำหนด (ครั้งเดียว)
- **PWA**: manifest + service worker cache หน้าเว็บ (network-first) + offline shell; ต้อง HTTPS บนอุปกรณ์จริง

## สิ่งที่ต้องมี

- Node.js **22.13 ขึ้นไป** (ต้องมี `node:sqlite`; พัฒนา/ทดสอบบน v24.15.0)
- HTTPS สำหรับอุปกรณ์จริง (`http://127.0.0.1` ใช้ได้เฉพาะเครื่องที่รันเซิร์ฟเวอร์)
- iPhone/iPad: iOS/iPadOS 16.4 ขึ้นไป และต้อง Add to Home Screen ก่อน

## เริ่มใช้งาน

```bash
npm install
npm run vapid   # สร้างคีย์ VAPID ลง .env (ทำครั้งเดียว)
npm start       # http://127.0.0.1:3000
```

ครั้งแรก: เลือก **Admin** → ตั้ง PIN → เข้าหน้า "ฉัน" เพื่อเพิ่มผู้ใช้ (ชื่อ, แผนก, role, PIN ถ้าต้องการ) แล้วให้ทีม login ด้วย PIN

Development auto-reload: `npm run dev`

## ตัวแปร 환경

| ตัวแปร | default | หมายเหตุ |
| --- | --- | --- |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | — | ต้องมี (สร้างด้วย `npm run vapid`) |
| `VAPID_SUBJECT` | `mailto:admin@example.com` | แนะนำ `mailto:your@email.com` |
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Plesk Passenger ตั้ง `PORT` เอง |
| `DATA_DIR` | `./data` | เก็บ `app.db` (SQLite) และ `uploads/` (รูปที่แนบ) |

## ข้อมูลและ migration

- ข้อมูลทั้งหมดอยู่ใน SQLite `data/app.db` (WAL mode) ตาราง: `departments`, `users`, `sessions`, `tasks`, `comments`, `attachments`, `activity_log`, `messages`, `push_subscriptions`, `settings`
- อัปเกรดจากเวอร์ชันก่อน (todo list + แชท): ระบบสร้าง 3 แผนก + admin ให้อัตโนมัติ, ย้าย tasks เดิมเข้างาน admin (`done` → `done`, อื่น ๆ → `todo`), ย้าย subscriptions เดิมให้ admin และเก็บ `messages` เดิมไว้ — ไม่ลบข้อมูล
- ไฟล์แนบเก็บใน `data/uploads/` เสิร์ฟผ่าน `/api/attachments/:id` (ตรวจสิทธิ์ตาม visibility ของงาน)

## ข้อจำกัดแพลตฟอร์ม (Push)

| อุปกรณ์ | ใช้งานอย่างไร |
| --- | --- |
| iPhone / iPad | iOS/iPadOS 16.4+ ต้อง Share → Add to Home Screen แล้วเปิดจากไอคอน ต้องกดปุ่มอนุญาตเอง |
| Android | Chrome/Edge/Firefox ใช้ได้ทันที หรือติดตั้งเป็นแอป |
| PC / Mac | Chrome/Edge/Firefox และ Safari macOS 13+ ใช้ได้ทันที หรือติดตั้งเป็นแอป |

- ทุกอุปกรณ์ต้องเปิดผ่าน HTTPS
- ถ้าบล็อกการแจ้งเตือนไว้ ต้องไปอนุญาตในการตั้งค่าเว็บไซต์/การตั้งค่าเครื่องก่อน
- ลบแอปจาก Home Screen หรือล้างข้อมูลเว็บไซต์ → ต้องเปิดการแจ้งเตือนใหม่ (login ใหม่ด้วย)

## ทดสอบ

```bash
npm test
```

ครอบคลุม: seed/migration จาก schema เก่า, login PIN/session, สิทธิ์ admin/member, visibility 3 แบบ, flow ข้ามแผนก (inbox → claim → doing → done → ตีกลับ + push), คอมเมนต์ dept_only/@mention, อัปโหลดรูป/ตรวจชนิด/สิทธิ์, แชท + pref, feed/summary/settings, ตัวเตือน inbox/due ด้วยเวลาปลอม

## Deploy บน Plesk

- ต้องเป็น Node.js app (Phusion Passenger) ผ่าน HTTPS
- ตั้ง Node version ของ app ให้เป็น **22.13+**
- หลัง `git pull` / webhook ให้ Restart แอป
- ไฟล์อัปโหลด (`data/uploads/`) ต้องเขียนได้ by app user (โฟลเดอร์ `data/` เขียนได้อยู่แล้ว)
- ตัวเตือนทำงานด้วย `setInterval` ใน process เดียวกัน (ไม่ต้องใช้ cron)

## ข้อจำกัดที่ยังมี

- ยังไม่มีลบคอมเมนต์/ไฟล์แนบ, เปลี่ยน PIN เอง (admin รีเซ็ตให้), แจ้งเตือนทางอีเมล/LINE, รายงานเชิงลึก (Gantt/time tracking)
- แชทเป็นห้องเดียวสำหรับทุกคนที่ login (ตามที่ตกลงให้เก็บไว้คู่กับคอมเมนต์)
