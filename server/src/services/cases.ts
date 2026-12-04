/**
 * طلبات العملاء للموظفين: قائمة الطلبات المتوقفة وسببها والإجراء المتاح، واستلام الطلب وإكماله من آخر خطوة محفوظة.
 * الوصول حسب الدور والتكليف: الدعم يرى الطلبات غير المستلمة وطلباته فقط، وتفاصيل طلب لا يفتحها إلا المكلّف به
 * (أو الإدارة والتشغيل). كل إجراء يُسجَّل بلا قيم حقول أو محتوى مستندات أو رموز تحقق.
 */
import { AppError, type Ctx } from './context.js';
import { adminAudit, can, type Staff } from './staff.js';
import type { JourneyService, DraftRow } from './journey.js';
import { LABELS } from './journey.js';
import { FIELD_KEYS } from '../extraction/rules.js';
import type { DocumentService } from './documents.js';
import { track } from './metrics.js';
import { j } from '../db.js';

const STEP: Record<string, string> = { upload: 'رفع المستندات', processing: 'قراءة المستندات', review: 'مراجعة البيانات', verify_phone: 'التحقق من الجوال', verify_email: 'التحقق من البريد', submit: 'إرسال الطلب', submitting: 'فتح الحساب', first_vehicle: 'إضافة أول مركبة', pending_review: 'مراجعة سيارة آب', existing_account: 'حساب قائم', done: 'مكتمل' };
export const ACTION_LABEL: Record<string, string> = {
  retry_reading: 'إعادة قراءة المستندات المحفوظة', fix_fields: 'تصحيح البيانات من المستندات', notify_customer: 'تذكير العميل بالخطوة التالية', follow_up: 'متابعة مع سيارة آب', none: '—',
};
/** رسائل جاهزة للعميل (قالب واتساب معتمد) — لا نص حر */
export const NOTIFY_MESSAGES: Record<string, string> = {
  continue: 'طلبك جاهز تكمل من نفس الخطوة',
  reupload: 'نحتاج نسخة أوضح من أحد المستندات',
  verify: 'باقي التحقق من رقم جوالك',
  fixed: 'صححنا بيانات طلبك، راجعها وأكد',
};
/** حقول لا يغيّرها الموظف: بيانات التواصل تثبت بالتحقق من العميل نفسه */
const STAFF_LOCKED = new Set(['phone', 'email']);

type Assignment = { draft_id: string; staff_id: string; claimed_at: number; note: string | null; status: string; updated_at: number };

export class CasesService {
  constructor(private ctx: Ctx, private journey: JourneyService, private docs: DocumentService, private staffName: (id: string) => string | null) {}

  private assignment(draftId: string) { return this.ctx.db.prepare("SELECT * FROM case_assignments WHERE draft_id=? AND status='active'").get(draftId) as Assignment | undefined; }
  private lastActivity(d: { id: string; updated_at: number }) {
    const e = this.ctx.db.prepare('SELECT MAX(at) at FROM journey_events WHERE draft_id=?').get(d.id) as any;
    return Math.max(d.updated_at, e?.at ?? 0);
  }

  /** سبب التوقف والإجراء المتاح لكل طلب — من حالته المحفوظة فقط */
  diagnose(d: DraftRow) {
    const v = this.journey.view(d);
    const active = v.documents.filter((x: any) => !x.replaced && x.status !== 'split');
    const pendingRead = active.filter((x: any) => x.status === 'pending_read').length;
    let reason: string, action: string;
    if (pendingRead) { reason = `قراءة المستندات متوقفة (${pendingRead} مستند محفوظ بانتظار القراءة)`; action = 'retry_reading'; }
    else if (v.blocking.some((b: any) => b.status === 'conflict')) { reason = 'قيم متعارضة بين المستندات'; action = 'fix_fields'; }
    else if (active.some((x: any) => x.status === 'rejected' || x.status === 'needs_review') && v.next !== 'review') { reason = 'مستند يحتاج نسخة أوضح'; action = 'notify_customer'; }
    else if (v.next === 'review' && v.blocking.length) { reason = `بيانات ناقصة: ${v.blocking.slice(0, 3).map((b: any) => b.label).join('، ')}`; action = v.blocking.some((b: any) => !STAFF_LOCKED.has(b.key)) ? 'fix_fields' : 'notify_customer'; }
    else if (v.next === 'review') { reason = 'لم يؤكد العميل المراجعة'; action = 'notify_customer'; }
    else if (v.next === 'verify_phone' || v.next === 'verify_email') { reason = 'لم يكتمل التحقق'; action = 'notify_customer'; }
    else if (v.next === 'upload') { reason = active.length ? 'مستندات ناقصة' : 'لم يرفع مستندات'; action = 'notify_customer'; }
    else if (v.next === 'pending_review') { reason = 'الحساب قيد مراجعة سيارة آب'; action = 'follow_up'; }
    else if (v.next === 'first_vehicle') { reason = 'لم يضف أول مركبة'; action = 'notify_customer'; }
    else if (v.next === 'submit') { reason = 'لم يرسل الطلب بعد التحقق'; action = 'notify_customer'; }
    else { reason = STEP[v.next] ?? v.next; action = 'none'; }
    return { view: v, reason, action, pendingRead };
  }

  private row(d: DraftRow, now: number) {
    const dg = this.diagnose(d);
    const last = this.lastActivity(d);
    const a = this.assignment(d.id);
    const ho = this.ctx.db.prepare("SELECT ref FROM handoffs WHERE draft_id=? AND status='open'").get(d.id) as any;
    const stoppedMin = Math.floor((now - last) / 60_000);
    return {
      draftId: d.id, ref: d.ref, step: STEP[dg.view.next] ?? dg.view.next, next: dg.view.next, stage: dg.view.stage,
      lastActivityAt: last, stoppedMinutes: stoppedMin, stuck: dg.view.next !== 'done' && (stoppedMin >= this.ctx.cfg.admin.stuckAfterMinutes || dg.pendingRead > 0),
      reason: dg.reason, action: dg.action, actionLabel: ACTION_LABEL[dg.action], pendingRead: dg.pendingRead,
      handoffRef: ho?.ref ?? null,
      assignee: a ? { id: a.staff_id, name: this.staffName(a.staff_id) ?? a.staff_id, since: a.claimed_at } : null,
    };
  }

  /** كل الطلبات غير المكتملة (للوحة والتنبيهات) — بلا بيانات شخصية */
  openRows(now = Date.now(), days = 30) {
    const ds = this.ctx.db.prepare('SELECT id FROM drafts WHERE updated_at > ? ORDER BY updated_at DESC LIMIT 500').all(now - days * 86_400_000) as any[];
    return ds.map((x) => this.journey.load(x.id)!).filter(Boolean).map((d) => this.row(d, now)).filter((r) => r.next !== 'done');
  }

  list(staff: Staff, filter: { only?: 'stuck' | 'mine' | 'unassigned' | 'handoff' | 'all'; q?: string } = {}) {
    if (!can(staff, 'cases.view')) throw new AppError(403, 'forbidden', 'لا تملك صلاحية عرض الطلبات');
    let rows = this.openRows();
    const wide = staff.role === 'admin' || staff.role === 'ops';
    if (!wide) rows = rows.filter((r) => !r.assignee || r.assignee.id === staff.id);
    if (filter.only === 'stuck') rows = rows.filter((r) => r.stuck);
    if (filter.only === 'mine') rows = rows.filter((r) => r.assignee?.id === staff.id);
    if (filter.only === 'unassigned') rows = rows.filter((r) => !r.assignee);
    if (filter.only === 'handoff') rows = rows.filter((r) => r.handoffRef);
    if (filter.q) { const q = filter.q.trim().toUpperCase(); rows = rows.filter((r) => r.ref.includes(q) || r.handoffRef?.includes(q)); }
    rows.sort((a, b) => Number(!!b.handoffRef) - Number(!!a.handoffRef) || Number(b.stuck) - Number(a.stuck) || b.stoppedMinutes - a.stoppedMinutes);
    return rows;
  }

  private load(ref: string) {
    const r = this.ctx.db.prepare('SELECT id FROM drafts WHERE ref=?').get(String(ref).toUpperCase()) as any;
    const d = r ? this.journey.load(r.id) : null;
    if (!d) throw new AppError(404, 'not_found', 'الطلب غير موجود');
    return d;
  }
  /** التفاصيل والإجراءات: للمكلّف بالطلب، أو للإدارة والتشغيل */
  private mustWork(staff: Staff, d: DraftRow, perm: 'cases.work' | 'steps.retry' = 'cases.work') {
    if (!can(staff, perm)) throw new AppError(403, 'forbidden', 'لا تملك صلاحية هذا الإجراء');
    const a = this.assignment(d.id);
    if (staff.role === 'admin' || staff.role === 'ops') return a;
    if (!a || a.staff_id !== staff.id) throw new AppError(403, 'not_assigned', 'استلم الطلب أولًا؛ التفاصيل للموظف المكلّف به');
    return a;
  }

  detail(staff: Staff, ref: string, ip?: string) {
    const d = this.load(ref);
    this.mustWork(staff, d);
    const dg = this.diagnose(d);
    const v = dg.view;
    const events = (this.ctx.db.prepare('SELECT event, at FROM journey_events WHERE draft_id=? ORDER BY at DESC LIMIT 40').all(d.id) as any[]);
    const ho = this.ctx.db.prepare("SELECT ref, summary, status, created_at FROM handoffs WHERE draft_id=? ORDER BY created_at DESC LIMIT 1").get(d.id) as any;
    const history = this.ctx.db.prepare("SELECT at, staff_id, action, reason, result FROM admin_audit WHERE target=? AND action LIKE 'case.%' ORDER BY at DESC LIMIT 30").all(d.ref) as any[];
    adminAudit(this.ctx, staff, 'case.view', { target: d.ref, result: 'ok', ip });
    return {
      ...this.row(d, Date.now()),
      // قيم الحقول للمكلّف فقط؛ بيانات التواصل مقنّعة
      fields: FIELD_KEYS.map((k) => ({ key: k, label: LABELS[k], value: STAFF_LOCKED.has(k) ? mask(v.fields[k].value) : v.fields[k].value, status: v.fields[k].status, source: v.fields[k].source, note: v.fields[k].note, editable: !STAFF_LOCKED.has(k) && !d.account, candidates: (v.fields[k].candidates ?? []).map((c: any) => ({ value: c.value, docName: c.docName })) })),
      // المستندات: الاسم والحالة فقط، بلا محتوى أو تنزيل
      documents: v.documents.filter((x: any) => !x.replaced).map((x: any) => ({ id: x.id, kind: x.kind, status: x.status, pages: x.pages, error: x.error, retriable: ['pending_read', 'needs_review'].includes(x.status) && !x.parentId })),
      verification: v.verification, account: v.account ? { accountId: v.account.accountId, status: v.account.accountStatus, outcome: v.account.outcome } : null,
      timeline: events.map((e) => ({ event: e.event, at: e.at })),
      handoff: ho ? { ref: ho.ref, status: ho.status, at: ho.created_at, summary: j.parse(ho.summary) } : null,
      history: history.map((h) => ({ at: h.at, staff: this.staffName(h.staff_id) ?? h.staff_id, action: h.action, reason: h.reason, result: h.result })),
      notifyOptions: Object.entries(NOTIFY_MESSAGES).map(([code, label]) => ({ code, label })),
    };
  }

  claim(staff: Staff, ref: string, note?: string) {
    if (!can(staff, 'cases.claim')) throw new AppError(403, 'forbidden', 'لا تملك صلاحية استلام الطلبات');
    const d = this.load(ref);
    const a = this.assignment(d.id);
    if (a && a.staff_id === staff.id) return { ref: d.ref, assignee: staff.id, already: true };
    if (a) throw new AppError(409, 'taken', `الطلب مستلم من ${this.staffName(a.staff_id) ?? 'موظف آخر'}`);
    const now = Date.now();
    this.ctx.db.prepare("INSERT INTO case_assignments(draft_id,staff_id,claimed_at,note,status,updated_at) VALUES(?,?,?,?,'active',?) ON CONFLICT(draft_id) DO UPDATE SET staff_id=excluded.staff_id, claimed_at=excluded.claimed_at, note=excluded.note, status='active', updated_at=excluded.updated_at")
      .run(d.id, staff.id, now, note?.slice(0, 200) ?? null, now);
    track(this.ctx, d.id, 'staff_claimed');
    adminAudit(this.ctx, staff, 'case.claim', { target: d.ref, reason: note, result: 'ok' });
    return { ref: d.ref, assignee: staff.id, already: false };
  }
  assign(staff: Staff, ref: string, toId: string, reason: string, target: Staff | null) {
    if (!can(staff, 'cases.assign')) throw new AppError(403, 'forbidden', 'التكليف للإدارة والتشغيل');
    if (!target || !target.active || !can(target, 'cases.work')) throw new AppError(422, 'bad_assignee', 'الموظف لا يملك صلاحية العمل على الطلبات');
    const d = this.load(ref);
    const now = Date.now();
    const before = this.assignment(d.id)?.staff_id ?? null;
    this.ctx.db.prepare("INSERT INTO case_assignments(draft_id,staff_id,claimed_at,note,status,updated_at) VALUES(?,?,?,?,'active',?) ON CONFLICT(draft_id) DO UPDATE SET staff_id=excluded.staff_id, claimed_at=excluded.claimed_at, note=excluded.note, status='active', updated_at=excluded.updated_at")
      .run(d.id, toId, now, reason, now);
    adminAudit(this.ctx, staff, 'case.assign', { target: d.ref, reason, impact: { from: before, to: toId }, result: 'ok' });
    return { ref: d.ref, assignee: toId };
  }
  release(staff: Staff, ref: string, reason: string) {
    const d = this.load(ref);
    this.mustWork(staff, d);
    this.ctx.db.prepare("UPDATE case_assignments SET status='released', updated_at=? WHERE draft_id=? AND status='active'").run(Date.now(), d.id);
    adminAudit(this.ctx, staff, 'case.release', { target: d.ref, reason, result: 'ok' });
    return { ref: d.ref, assignee: null };
  }

  /** تصحيح حقل من المستندات (لا يشمل الجوال والإيميل). يعيد المراجعة للعميل ليؤكد بنفسه */
  async editField(staff: Staff, ref: string, key: string, value: string, reason: string) {
    const d = this.load(ref);
    this.mustWork(staff, d);
    if (!FIELD_KEYS.includes(key as any)) throw new AppError(400, 'bad_field', 'حقل غير معروف');
    if (STAFF_LOCKED.has(key)) throw new AppError(403, 'locked_field', 'الجوال والإيميل يغيّرهما العميل ويتحقق منهما بنفسه');
    const r = await this.journey.updateFields(d, { [key]: String(value ?? '').slice(0, 200) });
    // لا نسجل القيمة: اسم الحقل وحالته فقط
    adminAudit(this.ctx, staff, 'case.field_edit', { target: d.ref, reason, impact: { field: key, status: r.fields[key as keyof typeof r.fields].status }, result: 'ok' });
    return this.detail(staff, ref);
  }

  /** إعادة قراءة المستندات المحفوظة لهذا الطلب وحدها؛ المقروء سابقًا لا يُمس، والعميل لا يعيد الرفع */
  async retryReading(staff: Staff, ref: string, reason: string) {
    const d = this.load(ref);
    this.mustWork(staff, d, 'steps.retry');
    const docs = this.ctx.db.prepare("SELECT id FROM documents WHERE draft_id=? AND status='pending_read' AND replaced_by IS NULL AND parent_id IS NULL").all(d.id) as any[];
    const results: { id: string; status: string }[] = [];
    for (const x of docs) results.push({ id: x.id, status: ((await this.docs.reprocess(x.id)) as any)?.status ?? 'unknown' });
    adminAudit(this.ctx, staff, 'case.retry_reading', { target: d.ref, reason, impact: { documents: results.length, read: results.filter((r) => r.status === 'read').length }, result: 'ok' });
    return { ref: d.ref, results };
  }

  /** تذكير العميل برسالة معتمدة على واتساب — بمفتاح ثابت لكل رسالة، فلا تتكرر عند إعادة الضغط */
  async notify(staff: Staff, ref: string, code: string, reason: string) {
    const d = this.load(ref);
    this.mustWork(staff, d);
    const msg = NOTIFY_MESSAGES[code];
    if (!msg) throw new AppError(422, 'bad_message', 'اختر رسالة من القائمة');
    const phone = d.fields.phone.value;
    if (!phone) throw new AppError(409, 'no_phone', 'ما عندنا جوال للعميل في هذا الطلب؛ يكمل من رقم الطلب');
    const day = new Date().toISOString().slice(0, 10);
    const key = `case:${d.id}:${code}:${day}`;
    const prior = await this.ctx.int.messaging.getMessage(key).catch(() => null);
    if (prior) return { ref: d.ref, sent: false, duplicate: true };
    const url = `${this.ctx.cfg.reports.publicUrl}/miftah?resume=1`;
    await this.ctx.int.messaging.sendWhatsAppTemplate({ to: phone, template: 'miftah_case_update_v1', language: 'ar', params: [d.ref, msg], buttonUrl: url }, key);
    adminAudit(this.ctx, staff, 'case.notify', { target: d.ref, reason, impact: { message: code }, result: 'ok' });
    return { ref: d.ref, sent: true, duplicate: false };
  }

  resolve(staff: Staff, ref: string, reason: string) {
    const d = this.load(ref);
    this.mustWork(staff, d);
    const now = Date.now();
    this.ctx.db.prepare("UPDATE handoffs SET status='closed' WHERE draft_id=? AND status='open'").run(d.id);
    this.ctx.db.prepare("UPDATE case_assignments SET status='done', updated_at=? WHERE draft_id=? AND status='active'").run(now, d.id);
    track(this.ctx, d.id, 'staff_resolved');
    adminAudit(this.ctx, staff, 'case.resolve', { target: d.ref, reason, result: 'ok' });
    return { ref: d.ref, resolved: true };
  }

  /** ما يراه العميل عن طلبه: من يتابعه (الاسم الأول فقط) وحالة التحويل */
  customerStatus(d: DraftRow) {
    const a = this.assignment(d.id);
    const ho = this.ctx.db.prepare("SELECT ref, status FROM handoffs WHERE draft_id=? ORDER BY created_at DESC LIMIT 1").get(d.id) as any;
    const name = a ? (this.staffName(a.staff_id) ?? '').split(' ')[0] : null;
    return { handoff: ho ? { ref: ho.ref, status: ho.status } : null, staff: a ? { firstName: name || 'موظف الدعم', since: a.claimed_at } : null };
  }
}

function mask(v: string | null) {
  if (!v) return v;
  if (v.includes('@')) { const [u, d] = v.split('@'); return `${u.slice(0, 2)}•••@${d}`; }
  return `${v.slice(0, 4)}•••${v.slice(-2)}`;
}
