/**
 * روابط محدودة الغرض:
 * - «اطلب الورقة من صاحبها»: رابط لرفع مستند واحد من نوع محدد لمسودة محددة. لا يكشف شيئًا من المسودة.
 * - «صوّرها بجوالك»: رمز QR يربط جوالًا بالمسودة بعد أن يؤكد صاحب الجلسة على الكمبيوتر رمزًا قصيرًا يظهر على الجوال.
 * - «أكمل مع موظف»: ملخص حالة بلا محتوى مستندات أو رموز، ولا يُحفظ إلا بموافقة صريحة.
 * الرموز عشوائية (256 بت)، تُحفظ كبصمة HMAC فقط، ولا تظهر في السجلات (تُرسل في ترويسة، والرابط يحملها بعد # فلا تصل الخادم في العنوان).
 */
import crypto from 'node:crypto';
import { hmac, newId, shortRef, hashOf, safeEqual } from '../util/ids.js';
import { j } from '../db.js';
import { AppError, type Ctx } from './context.js';
import type { DraftRow, JourneyService } from './journey.js';
import type { DocumentService } from './documents.js';
import { KIND_LABEL } from './documents.js';
import { audit } from './audit.js';

export const REQUESTABLE = ['cr', 'vat', 'address', 'authorization'] as const;
export type ReqKind = (typeof REQUESTABLE)[number];
const SHORT_LABEL: Record<string, string> = { cr: 'السجل التجاري', vat: 'شهادة الضريبة', address: 'العنوان الوطني', authorization: 'خطاب التفويض' };

const token = () => crypto.randomBytes(32).toString('base64url');
const HOUR = 3_600_000, MIN = 60_000;

/** حد معدل بسيط في الذاكرة (نافذة منزلقة) — يكفي لخادم واحد؛ في التوزيع يُستبدل بمخزن مشترك */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private limit: number, private windowMs: number) {}
  take(key: string) {
    const now = Date.now();
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.limit) { this.hits.set(key, arr); throw new AppError(429, 'rate_limited', 'محاولات كثيرة، انتظر قليلًا ثم حاول'); }
    arr.push(now); this.hits.set(key, arr);
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (!v.some((t) => now - t < this.windowMs)) this.hits.delete(k);
  }
}

export class LinkService {
  readonly requestTtlMs: number;
  readonly linkTtlMs = 10 * MIN;
  readonly phoneSessionMs = 30 * MIN;
  constructor(private ctx: Ctx, private journey: JourneyService, private documents: DocumentService) {
    this.requestTtlMs = Number(process.env.DOC_REQUEST_TTL_HOURS ?? 72) * HOUR;
  }
  private h(t: string) { return hmac(this.ctx.cfg.secret, 'link:' + t); }
  private unlocked(d: DraftRow) { if (d.account) throw new AppError(409, 'locked', 'تم إرسال الطلب، لا يمكن إضافة مستندات له'); }

  /* ---------------- اطلب الورقة من صاحبها ---------------- */
  createRequest(d: DraftRow, kind: string) {
    this.unlocked(d);
    if (!REQUESTABLE.includes(kind as ReqKind)) throw new AppError(400, 'bad_kind', 'نوع المستند غير معروف');
    const db = this.ctx.db, now = Date.now();
    const active = db.prepare("SELECT COUNT(*) c FROM doc_requests WHERE draft_id=? AND status='pending' AND expires_at>?").get(d.id, now) as any;
    if (active.c >= 5) throw new AppError(429, 'too_many_requests', 'عندك روابط طلب مفتوحة كثيرة. ألغِ واحدًا أولًا');
    // رابط واحد فعّال لكل نوع: الجديد يلغي القديم
    db.prepare("UPDATE doc_requests SET status='revoked', revoked_at=? WHERE draft_id=? AND kind=? AND status='pending'").run(now, d.id, kind);
    const t = token(), id = newId('rq_');
    db.prepare('INSERT INTO doc_requests(id,draft_id,kind,token_hash,status,expires_at,created_at) VALUES(?,?,?,?,?,?,?)').run(id, d.id, kind, this.h(t), 'pending', now + this.requestTtlMs, now);
    audit(this.ctx, { action: 'doc_request.create', status: 'ok', summary: { kind } });
    return { id, kind, kindLabel: SHORT_LABEL[kind], token: t, expiresAt: now + this.requestTtlMs };
  }
  /** قائمة طلبات المسودة لصاحبها. notify=true مرة واحدة لكل ورقة وصلت، حتى لو كان العميل غائبًا وقت وصولها */
  listRequests(d: DraftRow, markNotified = false) {
    const now = Date.now();
    const rows = this.ctx.db.prepare('SELECT id, kind, status, expires_at, used_at, doc_id, created_at, notified_at FROM doc_requests WHERE draft_id=? ORDER BY created_at DESC LIMIT 20').all(d.id) as any[];
    if (markNotified) this.ctx.db.prepare("UPDATE doc_requests SET notified_at=? WHERE draft_id=? AND status='fulfilled' AND notified_at IS NULL").run(now, d.id);
    return rows.map((r) => ({ id: r.id, kind: r.kind, kindLabel: SHORT_LABEL[r.kind], status: r.status === 'pending' && r.expires_at <= now ? 'expired' : r.status, expiresAt: r.expires_at, usedAt: r.used_at, docId: r.doc_id, notify: markNotified && r.status === 'fulfilled' && !r.notified_at }));
  }
  revokeRequest(d: DraftRow, id: string) {
    const r = this.ctx.db.prepare("UPDATE doc_requests SET status='revoked', revoked_at=? WHERE id=? AND draft_id=? AND status='pending'").run(Date.now(), id, d.id);
    if (!r.changes) throw new AppError(404, 'not_found', 'غير موجود');
    audit(this.ctx, { action: 'doc_request.revoke', status: 'ok' });
    return this.listRequests(d);
  }
  /** نفس الرد لرابط غير موجود أو منتهٍ أو ملغى أو مستخدم: لا نكشف أي شيء عن المسودة */
  private request(t: string) {
    if (!t || t.length > 100) throw new AppError(404, 'link_invalid', 'الرابط غير صالح أو انتهت صلاحيته');
    const r = this.ctx.db.prepare('SELECT * FROM doc_requests WHERE token_hash=?').get(this.h(t)) as any;
    if (!r || r.status !== 'pending' || r.expires_at <= Date.now()) throw new AppError(404, 'link_invalid', 'الرابط غير صالح أو انتهت صلاحيته');
    return r;
  }
  publicRequest(t: string) {
    const r = this.request(t);
    return { kind: r.kind, kindLabel: SHORT_LABEL[r.kind], expiresAt: r.expires_at, attemptsLeft: Math.max(0, 5 - r.attempts) };
  }
  async fulfil(t: string, file: { filename: string; buffer: Buffer; truncated: boolean }) {
    const r = this.request(t);
    const db = this.ctx.db;
    if (r.attempts >= 5) throw new AppError(404, 'link_invalid', 'الرابط غير صالح أو انتهت صلاحيته');
    db.prepare('UPDATE doc_requests SET attempts=attempts+1 WHERE id=?').run(r.id);
    const d = this.journey.load(r.draft_id);
    if (!d || d.account) throw new AppError(404, 'link_invalid', 'الرابط غير صالح أو انتهت صلاحيته');
    // المستند الجديد يحل محل مستند النوع نفسه إن وُجد
    const existing = db.prepare("SELECT id FROM documents WHERE draft_id=? AND kind=? AND replaced_by IS NULL AND status <> 'split' ORDER BY created_at DESC LIMIT 1").get(d.id, r.kind) as any;
    const doc: any = await this.documents.upload(d, file, existing?.id);
    const kinds = [doc.kind, ...(doc.parts ?? []).map((p: any) => p.kind)];
    if (doc.status === 'rejected' || !kinds.includes(r.kind)) {
      // ليس المستند المطلوب: لا يبقى في المسودة، ويقدر صاحب الرابط يحاول مرة أخرى
      if (doc.status !== 'rejected') await this.documents.remove(this.journey.load(d.id)!, doc.id);
      if (existing) db.prepare("UPDATE documents SET replaced_by=NULL WHERE id=? AND replaced_by=?").run(existing.id, doc.id);
      if (existing) await this.journey.recompute(this.journey.load(d.id)!);
      const left = Math.max(0, 5 - (r.attempts + 1));
      return { ok: false, message: doc.status === 'rejected' ? doc.error : `الملف لا يبدو ${SHORT_LABEL[r.kind]}. تأكد من الورقة وارفعها مرة ثانية.`, attemptsLeft: left };
    }
    db.prepare("UPDATE doc_requests SET status='fulfilled', used_at=?, doc_id=? WHERE id=?").run(Date.now(), doc.id, r.id);
    audit(this.ctx, { action: 'doc_request.fulfil', status: 'ok', summary: { kind: r.kind, read: doc.status } });
    return { ok: true, kindLabel: SHORT_LABEL[r.kind], message: `وصلت ${SHORT_LABEL[r.kind]}. شكرًا لك، تقدر تقفل الصفحة.` };
  }

  /* ---------------- صوّرها بجوالك وكمّل على الكمبيوتر ---------------- */
  createDeviceLink(d: DraftRow, sessionId: string) {
    this.unlocked(d);
    const db = this.ctx.db, now = Date.now();
    db.prepare("UPDATE device_links SET status='revoked' WHERE draft_id=? AND status IN ('pending','claimed')").run(d.id);
    const t = token(), id = newId('dl_');
    db.prepare('INSERT INTO device_links(id,draft_id,session_id,token_hash,status,expires_at,created_at) VALUES(?,?,?,?,?,?,?)').run(id, d.id, sessionId, this.h(t), 'pending', now + this.linkTtlMs, now);
    audit(this.ctx, { action: 'device_link.create', status: 'ok' });
    return { id, token: t, expiresAt: now + this.linkTtlMs };
  }
  private link(d: DraftRow, sessionId: string, id: string) {
    const l = this.ctx.db.prepare('SELECT * FROM device_links WHERE id=? AND draft_id=? AND session_id=?').get(id, d.id, sessionId) as any;
    if (!l) throw new AppError(404, 'not_found', 'غير موجود');
    return l;
  }
  private linkStatus(l: any) {
    const now = Date.now();
    if (['pending', 'claimed', 'confirmed'].includes(l.status) && l.expires_at <= now) return 'expired';
    return l.status as string;
  }
  deviceLinkState(d: DraftRow, sessionId: string, id: string) {
    const l = this.link(d, sessionId, id);
    return { id: l.id, status: this.linkStatus(l), attemptsLeft: Math.max(0, 5 - l.attempts), uploads: l.uploads, expiresAt: l.expires_at };
  }
  confirmDeviceLink(d: DraftRow, sessionId: string, id: string, code: string) {
    const l = this.link(d, sessionId, id);
    if (this.linkStatus(l) !== 'claimed') throw new AppError(409, 'link_state', 'الرابط غير جاهز للتأكيد');
    const ok = !!l.code_hash && safeEqual(l.code_hash, this.h('code:' + l.id + ':' + String(code).replace(/\D/g, '')));
    if (!ok) {
      const attempts = l.attempts + 1;
      this.ctx.db.prepare('UPDATE device_links SET attempts=?, status=? WHERE id=?').run(attempts, attempts >= 5 ? 'revoked' : l.status, l.id);
      audit(this.ctx, { action: 'device_link.confirm', status: 'failed' });
      return { ok: false, message: attempts >= 5 ? 'تجاوزت عدد المحاولات. أنشئ رمز QR جديد.' : 'الرمز غير مطابق للرمز الظاهر على الجوال.', attemptsLeft: Math.max(0, 5 - attempts) };
    }
    const now = Date.now();
    this.ctx.db.prepare("UPDATE device_links SET status='confirmed', confirmed_at=?, expires_at=? WHERE id=?").run(now, now + this.phoneSessionMs, l.id);
    audit(this.ctx, { action: 'device_link.confirm', status: 'ok' });
    return { ok: true };
  }
  revokeDeviceLink(d: DraftRow, sessionId: string, id: string) {
    const l = this.link(d, sessionId, id);
    this.ctx.db.prepare("UPDATE device_links SET status='revoked' WHERE id=?").run(l.id);
    return { ok: true };
  }
  /** الجوال يمسح الرمز: يُستهلك رمز QR مرة واحدة، ويحصل الجوال على مفتاح خاص به ورمز قصير يعرضه */
  claim(t: string) {
    if (!t || t.length > 100) throw new AppError(404, 'link_invalid', 'الرمز غير صالح أو انتهت صلاحيته');
    const l = this.ctx.db.prepare('SELECT * FROM device_links WHERE token_hash=?').get(this.h(t)) as any;
    if (!l || l.status !== 'pending' || l.expires_at <= Date.now()) throw new AppError(404, 'link_invalid', 'الرمز غير صالح أو انتهت صلاحيته. اطلب رمز QR جديد من الكمبيوتر');
    const key = token();
    const code = String(crypto.randomInt(0, 10000)).padStart(4, '0');
    this.ctx.db.prepare("UPDATE device_links SET status='claimed', claimed_at=?, phone_key_hash=?, code_hash=? WHERE id=? AND status='pending'").run(Date.now(), this.h('phone:' + key), this.h('code:' + l.id + ':' + code), l.id);
    audit(this.ctx, { action: 'device_link.claim', status: 'ok' });
    return { phoneKey: key, code };
  }
  private phone(key: string) {
    if (!key || key.length > 100) throw new AppError(404, 'link_invalid', 'انتهت صلاحية الربط. امسح رمز QR جديد');
    const l = this.ctx.db.prepare('SELECT * FROM device_links WHERE phone_key_hash=?').get(this.h('phone:' + key)) as any;
    if (!l || !['claimed', 'confirmed'].includes(this.linkStatus(l))) throw new AppError(404, 'link_invalid', 'انتهت صلاحية الربط. امسح رمز QR جديد');
    return l;
  }
  phoneState(key: string) {
    const l = this.phone(key);
    const docs = l.status === 'confirmed'
      ? (this.ctx.db.prepare("SELECT kind, status FROM documents WHERE draft_id=? AND replaced_by IS NULL AND status <> 'split' AND created_at>=? ORDER BY created_at").all(l.draft_id, l.confirmed_at) as any[])
        .map((x) => ({ kindLabel: SHORT_LABEL[x.kind] ?? KIND_LABEL[x.kind], status: x.status }))
      : [];
    // الجوال لا يرى بيانات المسودة: الحالة وأنواع ما رفعه بعد الربط فقط
    return { status: l.status as string, uploads: docs };
  }
  async phoneUpload(key: string, file: { filename: string; buffer: Buffer; truncated: boolean }, replaceId?: string) {
    const l = this.phone(key);
    if (l.status !== 'confirmed') throw new AppError(409, 'not_confirmed', 'أكّد الرمز على الكمبيوتر أولًا');
    if (l.uploads >= 12) throw new AppError(429, 'too_many', 'وصلت للحد الأعلى من الصفحات لهذا الربط');
    const d = this.journey.load(l.draft_id);
    if (!d || d.account) throw new AppError(404, 'link_invalid', 'انتهت صلاحية الربط');
    // إعادة التصوير تستبدل فقط صفحة رفعها هذا الجوال بعد الربط
    if (replaceId) {
      const own = this.ctx.db.prepare('SELECT id FROM documents WHERE id=? AND draft_id=? AND created_at>=? AND replaced_by IS NULL').get(replaceId, d.id, l.confirmed_at);
      if (!own) throw new AppError(404, 'doc_not_found', 'لم نجد الصفحة');
    }
    this.ctx.db.prepare('UPDATE device_links SET uploads=uploads+1 WHERE id=?').run(l.id);
    const doc: any = await this.documents.upload(d, file, replaceId);
    audit(this.ctx, { action: 'device_link.upload', status: doc.status });
    const parts = doc.parts ?? [doc];
    return { id: doc.id, status: doc.status, kind: doc.kind, kindLabel: SHORT_LABEL[doc.kind] ?? KIND_LABEL[doc.kind], error: doc.status === 'rejected' || doc.status === 'needs_review' ? doc.error : null, parts: parts.map((p: any) => ({ kind: p.kind, kindLabel: SHORT_LABEL[p.kind] ?? KIND_LABEL[p.kind], status: p.status })) };
  }

  /* ---------------- أكمل مع موظف ---------------- */
  handoffSummary(d: DraftRow, reason?: string) {
    const v = this.journey.view(d);
    const STEP: Record<string, string> = { upload: 'رفع المستندات', processing: 'قراءة المستندات', review: 'مراجعة البيانات', verify_phone: 'التحقق من الجوال', verify_email: 'التحقق من البريد', submit: 'فتح الحساب', submitting: 'فتح الحساب', first_vehicle: 'إضافة أول مركبة', pending_review: 'قيد المراجعة', existing_account: 'حساب قائم', done: 'مكتمل' };
    const REASON: Record<string, string> = { doc_unclear: 'المستند غير واضح أو ما انقرأ', data_mismatch: 'البيانات المقروءة غير صحيحة', no_document: 'ما عندي أحد المستندات', other: 'أحتاج مساعدة في خطوة' };
    const active = v.documents.filter((x: any) => !x.replaced && x.status !== 'split');
    const have = new Set(active.filter((x: any) => ['read', 'needs_review'].includes(x.status)).map((x: any) => x.kind));
    const missingDocs = ['cr', 'vat', 'address'].filter((k) => !have.has(k) && (k !== 'vat' || this.ctx.cfg.registration.vatRequired)).map((k) => SHORT_LABEL[k]);
    const stuck: string[] = [];
    if (active.some((x: any) => x.status === 'rejected')) stuck.push('مستند مرفوض');
    if (active.some((x: any) => x.status === 'needs_review')) stuck.push('مستند يحتاج إعادة رفع أو مراجعة');
    if (v.blocking.some((b: any) => b.status === 'conflict')) stuck.push('قيم متعارضة بين المستندات');
    if (v.blocking.some((b: any) => b.status === 'invalid')) stuck.push('قيمة بصيغة غير صحيحة');
    if (!v.authorization.satisfied && v.next === 'review') stuck.push('إثبات التفويض ناقص');
    if (v.next === 'verify_phone') stuck.push('لم يكتمل التحقق من الجوال');
    // الملخص لا يحوي قيم الحقول ولا أسماء الملفات ولا محتوى المستندات ولا رموز التحقق
    const summary = {
      caseRef: d.ref, step: STEP[v.next] ?? v.next, stage: v.stage,
      reason: reason && REASON[reason] ? REASON[reason] : null,
      stuck, missingFields: v.blocking.map((b: any) => ({ label: b.label, status: b.status })), missingDocuments: missingDocs,
      documents: active.map((x: any) => ({ kind: SHORT_LABEL[x.kind] ?? KIND_LABEL[x.kind] ?? 'مستند', status: x.status })),
    };
    return { summary, hash: hashOf(summary) };
  }
  createHandoff(d: DraftRow, consent: unknown, hash: string, reason?: string) {
    if (consent !== true) throw new AppError(422, 'consent_required', 'ما نشارك شي بدون موافقتك');
    const { summary, hash: h } = this.handoffSummary(d, reason);
    if (hash !== h) throw new AppError(409, 'stale_summary', 'تغيّر ملخص طلبك، راجعه ووافق من جديد');
    const existing = this.ctx.db.prepare("SELECT ref FROM handoffs WHERE draft_id=? AND status='open'").get(d.id) as any;
    const now = Date.now();
    if (existing) {
      this.ctx.db.prepare("UPDATE handoffs SET summary=?, consent_at=? WHERE ref=?").run(j.str(summary), now, existing.ref);
      return { ref: existing.ref, updated: true };
    }
    const ref = shortRef('HO');
    this.ctx.db.prepare('INSERT INTO handoffs(id,ref,draft_id,summary,status,consent_at,created_at) VALUES(?,?,?,?,?,?,?)').run(newId('ho_'), ref, d.id, j.str(summary), 'open', now, now);
    audit(this.ctx, { action: 'handoff.create', status: 'ok', summary: { ref } });
    return { ref, updated: false };
  }
  listHandoffs() {
    return (this.ctx.db.prepare('SELECT ref, summary, status, consent_at, created_at FROM handoffs ORDER BY created_at DESC LIMIT 100').all() as any[])
      .map((h) => ({ ref: h.ref, status: h.status, createdAt: h.created_at, consentAt: h.consent_at, summary: j.parse(h.summary) }));
  }
}
