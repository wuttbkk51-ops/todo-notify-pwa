// ตัวจับเวลาเตือนงานค้าง inbox และงานใกล้/เลยกำหนด (ทำงานทุก 1 นาที)
import { runReminders } from './tasks.js';

export function createReminderScheduler({ store, push, intervalMs = 60_000, now = () => new Date() }) {
  let timer = null;
  const ctx = { store, push, now };

  async function runOnce() {
    try {
      const result = await runReminders(ctx);
      if (result.stale > 0 || result.due > 0) {
        console.log(`เตือนงานค้าง ${result.stale} รายการ, งานครบกำหนด ${result.due} รายการ`);
      }
      return result;
    } catch (err) {
      console.warn('ตรวจงานเพื่อเตือนไม่สำเร็จ', err?.message || err);
      return { stale: 0, due: 0 };
    }
  }

  return {
    runOnce,
    start() {
      if (timer) return;
      timer = setInterval(runOnce, intervalMs);
      if (typeof timer.unref === 'function') timer.unref();
      runOnce();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
