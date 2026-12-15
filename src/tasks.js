// ตรรกะงาน: สิทธิ์, การมองเห็น, flow ส่งต่อข้ามแผนก, คอมเมนต์ และตัวเตือน
export const STATUSES = ['inbox', 'todo', 'doing', 'review', 'done'];
export const VISIBILITIES = ['all', 'dept', 'personal'];
export const MAX_TITLE = 200;
export const MAX_NOTE = 2000;

const fail = (status, error) => ({ ok: false, status, error });

// กฎการมองเห็นงาน: all = ทุกคน, dept = แผนกที่ทำ/แผนกที่ขอ, personal = ผู้สร้าง/owner/admin
// งาน inbox ข้ามแผนกที่ visibility เป็น personal ยังให้สมาชิกแผนกปลายทางเห็นเพื่อกดรับงาน
export function canSeeTask(user, task) {
  if (user.role === 'admin') return true;
  if (task.ownerId === user.id || task.createdBy === user.id) return true;
  if (task.visibility === 'all') return true;
  if (task.visibility === 'dept') return user.deptId === task.deptId || user.deptId === task.requestedByDept;
  if (task.visibility === 'personal') return task.status === 'inbox' && user.deptId === task.deptId;
  return false;
}

const isDeptMember = (user, deptId) => user.deptId === deptId;
const isAdmin = (user) => user.role === 'admin';
const isEditor = (user, task) => isAdmin(user) || user.id === task.ownerId || user.id === task.createdBy;

// คอมเมนต์ dept_only เห็นได้เฉพาะสมาชิกแผนกที่ทำงานนี้และ admin
export function canSeeComment(user, task, comment) {
  if (!canSeeTask(user, task)) return false;
  if (comment.visibility === 'dept_only' && !isAdmin(user) && user.deptId !== task.deptId) return false;
  return true;
}

export function listTasksForUser(user, { view = 'all', deptId = null } = {}, store) {
  const visible = store.listTasks().filter((task) => canSeeTask(user, task));
  let list;
  switch (view) {
    case 'today':
      list = visible.filter((task) => task.ownerId === user.id && task.status !== 'done');
      break;
    case 'mine':
      list = visible.filter((task) => task.ownerId === user.id);
      break;
    case 'dept': {
      const target = Number(deptId) || user.deptId;
      list = visible.filter((task) => task.deptId === target);
      break;
    }
    case 'handoff':
      list = visible.filter((task) =>
        task.deptId !== task.requestedByDept &&
        (isAdmin(user) || task.deptId === user.deptId || task.requestedByDept === user.deptId));
      break;
    default:
      list = visible;
  }
  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const pushBody = (task, text) => ({ body: task.title, url: `/?task=${task.id}`, tag: `task-${task.id}`, ...text });
const snippet = (text, max = 120) => (text.length > max ? `${text.slice(0, max)}…` : text);

function validDueAt(value) {
  if (value === null || value === '') return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const time = Date.parse(value);
  if (Number.isNaN(time)) return { ok: false };
  return { ok: true, value: new Date(time).toISOString() };
}

// ---------- สร้างงาน ----------
export async function createTask(ctx, actor, input) {
  const title = typeof input?.title === 'string' ? input.title.trim() : '';
  if (!title || title.length > MAX_TITLE) return fail(400, `กรุณาพิมพ์ชื่องาน 1-${MAX_TITLE} ตัวอักษร`);
  const note = typeof input?.note === 'string' ? input.note.trim() : '';
  if (note.length > MAX_NOTE) return fail(400, `รายละเอียดยาวเกิน ${MAX_NOTE} ตัวอักษร`);

  const visibility = input?.visibility ?? 'all';
  if (!VISIBILITIES.includes(visibility)) return fail(400, 'visibility ไม่ถูกต้อง');

  const due = validDueAt(input?.dueAt ?? null);
  if (!due.ok) return fail(400, 'กำหนดส่งไม่ถูกต้อง');

  const depts = ctx.store.listDepartments();
  const targetDeptId = input?.deptId !== undefined && input?.deptId !== null ? Number(input.deptId) : actor.deptId;
  if (!depts.some((d) => d.id === targetDeptId)) return fail(400, 'ไม่พบแผนกปลายทาง');

  const crossDept = targetDeptId !== actor.deptId;
  let ownerId = null;
  if (!crossDept) {
    ownerId = actor.id;
    if (input?.ownerId !== undefined && input?.ownerId !== null) {
      const owner = ctx.store.getUser(Number(input.ownerId));
      if (!owner) return fail(400, 'ไม่พบผู้รับผิดชอบ');
      ownerId = owner.id;
    }
  }

  const status = crossDept ? 'inbox' : 'todo';
  const task = ctx.store.createTask({
    id: ctx.store.newId(),
    title,
    note,
    status,
    ownerId,
    deptId: targetDeptId,
    requestedByDept: actor.deptId,
    createdBy: actor.id,
    visibility,
    dueAt: due.value,
  });
  ctx.store.addActivity({ taskId: task.id, userId: actor.id, action: 'created', meta: { crossDept } });

  let notify = null;
  if (crossDept) {
    const memberIds = ctx.store.listUsers().filter((u) => u.deptId === targetDeptId).map((u) => u.id);
    notify = await ctx.push.notifyUsers(
      memberIds,
      pushBody(task, { title: 'มีงานส่งเข้าแผนก', body: `${actor.name}: ${task.title}` }),
      { category: 'inbox' },
    );
  } else if (ownerId !== actor.id) {
    notify = await ctx.push.notifyUsers(
      [ownerId],
      pushBody(task, { title: 'คุณได้รับมอบหมายงาน', body: `${actor.name}: ${task.title}` }),
      { category: 'assigned' },
    );
  }
  return { ok: true, task, notify };
}

// ---------- รับงานจาก inbox ----------
export async function claimTask(ctx, actor, taskId) {
  const task = ctx.store.getTask(taskId);
  if (!task || !canSeeTask(actor, task)) return fail(404, 'ไม่พบงานนี้');
  if (task.status !== 'inbox') return fail(400, 'งานนี้ถูกรับไปแล้วหรือไม่ได้อยู่ในสถานะรอรับงาน');
  if (!isDeptMember(actor, task.deptId) && !isAdmin(actor)) {
    return fail(403, 'รับงานได้เฉพาะสมาชิกแผนกปลายทาง');
  }

  const updated = ctx.store.updateTask(taskId, { status: 'todo', ownerId: actor.id });
  ctx.store.addActivity({ taskId, userId: actor.id, action: 'claimed', meta: {} });
  const notify = await ctx.push.notifyUsers(
    [actor.id],
    pushBody(updated, { title: 'รับงานแล้ว', body: updated.title }),
    { category: 'assigned' },
  );
  return { ok: true, task: updated, notify };
}

// ---------- แก้ไข/เปลี่ยนสถานะ ----------
export async function updateTask(ctx, actor, taskId, patch) {
  const task = ctx.store.getTask(taskId);
  if (!task || !canSeeTask(actor, task)) return fail(404, 'ไม่พบงานนี้');
  if (!isEditor(actor, task)) return fail(403, 'แก้ไขได้เฉพาะผู้รับผิดชอบ ผู้สร้าง หรือ admin');

  const changes = {};

  if (patch?.title !== undefined) {
    const title = typeof patch.title === 'string' ? patch.title.trim() : '';
    if (!title || title.length > MAX_TITLE) return fail(400, `กรุณาพิมพ์ชื่องาน 1-${MAX_TITLE} ตัวอักษร`);
    changes.title = title;
  }
  if (patch?.note !== undefined) {
    if (typeof patch.note !== 'string' || patch.note.length > MAX_NOTE) return fail(400, 'รายละเอียดไม่ถูกต้อง');
    changes.note = patch.note.trim();
  }
  if (patch?.visibility !== undefined) {
    if (!VISIBILITIES.includes(patch.visibility)) return fail(400, 'visibility ไม่ถูกต้อง');
    changes.visibility = patch.visibility;
  }
  if (patch?.dueAt !== undefined) {
    const due = validDueAt(patch.dueAt);
    if (!due.ok) return fail(400, 'กำหนดส่งไม่ถูกต้อง');
    changes.dueAt = due.value;
    if (due.value !== task.dueAt) changes.dueReminded = 0;
  }

  let newOwnerId = null;
  if (patch?.ownerId !== undefined) {
    if (patch.ownerId === null) {
      newOwnerId = null;
    } else {
      const owner = ctx.store.getUser(Number(patch.ownerId));
      if (!owner) return fail(400, 'ไม่พบผู้รับผิดชอบ');
      newOwnerId = owner.id;
    }
    if (newOwnerId !== task.ownerId) changes.ownerId = newOwnerId;
  }

  let statusChanged = false;
  if (patch?.status !== undefined && patch.status !== task.status) {
    if (!STATUSES.includes(patch.status)) return fail(400, 'สถานะไม่ถูกต้อง');
    if (task.status === 'inbox') return fail(400, 'ต้องกดรับงานก่อนเปลี่ยนสถานะ');
    if (task.status === 'done') return fail(400, 'งานที่เสร็จแล้วต้องใช้การตีกลับ');
    if (patch.status === 'inbox') return fail(400, 'เปลี่ยนกลับเป็นรอรับงานไม่ได้');
    changes.status = patch.status;
    changes.completedAt = patch.status === 'done' ? new Date().toISOString() : null;
    statusChanged = true;
  }

  if (Object.keys(changes).length === 0) return { ok: true, task, notify: null };

  const updated = ctx.store.updateTask(taskId, changes);
  let notify = null;

  if (statusChanged) {
    ctx.store.addActivity({
      taskId,
      userId: actor.id,
      action: updated.status === 'done' ? 'completed' : 'moved',
      meta: { from: task.status, to: updated.status },
    });
    // งานข้ามแผนกเสร็จ → แจ้งผู้ขอ (ใช้ pref หมวด assigned)
    if (updated.status === 'done' && updated.deptId !== updated.requestedByDept && updated.createdBy !== actor.id) {
      notify = await ctx.push.notifyUsers(
        [updated.createdBy],
        pushBody(updated, { title: 'งานข้ามแผนกเสร็จแล้ว', body: `${actor.name}: ${updated.title}` }),
        { category: 'assigned' },
      );
    }
  }
  if (changes.ownerId !== undefined) {
    ctx.store.addActivity({ taskId, userId: actor.id, action: 'assigned', meta: { ownerId: changes.ownerId } });
    if (changes.ownerId !== null && changes.ownerId !== actor.id) {
      notify = await ctx.push.notifyUsers(
        [changes.ownerId],
        pushBody(updated, { title: 'คุณได้รับมอบหมายงาน', body: `${actor.name}: ${updated.title}` }),
        { category: 'assigned' },
      );
    }
  }
  if (changes.title !== undefined || changes.note !== undefined || changes.visibility !== undefined || changes.dueAt !== undefined) {
    ctx.store.addActivity({ taskId, userId: actor.id, action: 'updated', meta: {} });
  }
  return { ok: true, task: updated, notify };
}

// ---------- ตีกลับงาน (done → todo) ----------
export async function returnTask(ctx, actor, taskId) {
  const task = ctx.store.getTask(taskId);
  if (!task || !canSeeTask(actor, task)) return fail(404, 'ไม่พบงานนี้');
  if (task.status !== 'done') return fail(400, 'ตีกลับได้เฉพาะงานที่เสร็จแล้ว');
  if (actor.id !== task.createdBy && !isAdmin(actor)) return fail(403, 'ตีกลับได้เฉพาะผู้ขอหรือ admin');

  const updated = ctx.store.updateTask(taskId, { status: 'todo', completedAt: null });
  ctx.store.addActivity({ taskId, userId: actor.id, action: 'returned', meta: {} });
  let notify = null;
  if (updated.ownerId && updated.ownerId !== actor.id) {
    notify = await ctx.push.notifyUsers(
      [updated.ownerId],
      pushBody(updated, { title: 'งานถูกตีกลับ', body: `${actor.name}: ${updated.title}` }),
      { category: 'assigned' },
    );
  }
  return { ok: true, task: updated, notify };
}

// ---------- คอมเมนต์ + @mention ----------
export async function addComment(ctx, actor, task, input) {
  const body = typeof input?.body === 'string' ? input.body.trim() : '';
  if (!body || body.length > 1000) return fail(400, 'กรุณาพิมพ์คอมเมนต์ 1-1000 ตัวอักษร');
  const visibility = input?.visibility ?? 'shared';
  if (!['shared', 'dept_only'].includes(visibility)) return fail(400, 'visibility ไม่ถูกต้อง');
  if (visibility === 'dept_only' && !isAdmin(actor) && actor.deptId !== task.deptId) {
    return fail(403, 'คอมเมนต์เฉพาะแผนกใช้ได้เฉพาะสมาชิกแผนกที่ทำงานนี้');
  }

  const comment = ctx.store.addComment({ taskId: task.id, userId: actor.id, body, visibility });
  ctx.store.addActivity({ taskId: task.id, userId: actor.id, action: 'commented', meta: { commentId: comment.id } });

  // หา @ชื่อ ที่ตรงกับผู้ใช้จริงและเห็นงานนี้ได้
  const mentioned = new Map();
  for (const match of body.matchAll(/@([^\s@]+)/g)) {
    const user = ctx.store.getUserByName(match[1]);
    if (!user || user.id === actor.id) continue;
    if (!canSeeTask(user, task)) continue;
    if (visibility === 'dept_only' && !isAdmin(user) && user.deptId !== task.deptId) continue;
    mentioned.set(user.id, user);
  }

  const payload = pushBody(task, { title: '', body: snippet(body), tag: `comment-${comment.id}` });
  let notify = null;
  if (mentioned.size > 0) {
    notify = await ctx.push.notifyUsers(
      [...mentioned.keys()],
      { ...payload, title: `${actor.name} กล่าวถึงคุณ` },
      { category: 'mention' },
    );
  }

  // แจ้ง owner/ผู้สร้าง ถ้าไม่ได้ถูก mention ไปแล้ว
  const others = [task.ownerId, task.createdBy].filter(
    (id, index, arr) => id && id !== actor.id && !mentioned.has(id) && arr.indexOf(id) === index,
  );
  if (others.length > 0) {
    const extra = await ctx.push.notifyUsers(
      others,
      { ...payload, title: `${actor.name} คอมเมนต์` },
      { category: 'mention' },
    );
    notify = notify
      ? { sent: notify.sent + extra.sent, failed: notify.failed + extra.failed, removed: notify.removed + extra.removed, total: notify.total + extra.total }
      : extra;
  }
  return { ok: true, comment, notify };
}

// ---------- ตัวเตือน: งานค้าง inbox และงานใกล้/เลยกำหนด ----------
export async function runReminders(ctx) {
  const nowDate = ctx.now ? new Date(ctx.now()) : new Date();
  const nowIso = nowDate.toISOString();
  let stale = 0;
  let due = 0;

  const hours = Number(ctx.store.getSetting('inbox_remind_hours', '4')) || 4;
  const staleCutoff = new Date(nowDate.getTime() - hours * 3600 * 1000).toISOString();
  for (const task of ctx.store.listStaleInboxTasks(staleCutoff)) {
    ctx.store.updateTask(task.id, { inboxReminded: 1 });
    const memberIds = ctx.store.listUsers().filter((u) => u.deptId === task.deptId).map((u) => u.id);
    await ctx.push.notifyUsers(
      memberIds,
      pushBody(task, { title: 'งานค้างรอรับงาน', body: `${task.title} — ค้างเกิน ${hours} ชม.` }),
      { category: 'stale' },
    );
    stale += 1;
  }

  // เตือนล่วงหน้า 24 ชั่วโมง หรือเมื่อเลยกำหนดแล้ว (ครั้งเดียว)
  const dueThreshold = new Date(nowDate.getTime() + 24 * 3600 * 1000).toISOString();
  for (const task of ctx.store.listDueTasks(dueThreshold)) {
    ctx.store.updateTask(task.id, { dueReminded: 1 });
    const overdue = task.dueAt < nowIso;
    await ctx.push.notifyUsers(
      [task.ownerId],
      pushBody(task, {
        title: overdue ? 'งานเลยกำหนดแล้ว' : 'งานใกล้ครบกำหนด',
        body: task.title,
        tag: `due-${task.id}`,
      }),
      { category: 'due' },
    );
    due += 1;
  }

  return { stale, due };
}

// ---------- รายงานสรุปง่าย ๆ ----------
export function summaryReport(store, user) {
  const nowIso = new Date().toISOString();
  const weekAgo = new Date(Date.now() - 7 * 86400 * 1000).toISOString();
  const tasks = store.listTasks().filter((task) => canSeeTask(user, task));
  const byStatus = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  const byDept = {};
  let overdue = 0;
  let completedLast7 = 0;

  for (const task of tasks) {
    byStatus[task.status] += 1;
    const dept = (byDept[task.deptName] ||= { total: 0, done: 0, open: 0 });
    dept.total += 1;
    if (task.status === 'done') dept.done += 1;
    else dept.open += 1;
    if (task.dueAt && task.dueAt < nowIso && task.status !== 'done') overdue += 1;
    if (task.completedAt && task.completedAt >= weekAgo) completedLast7 += 1;
  }
  return { total: tasks.length, byStatus, byDept, overdue, completedLast7 };
}
