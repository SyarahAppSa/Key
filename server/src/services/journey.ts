import { j, tx } from '../db.js';
import { newId, shortRef, hashOf } from '../util/ids.js';
import { foldArabic, sameCompanyName, cleanText } from '../util/arabic.js';
import { FIELD_KEYS, type FieldKey, type ExtractionResult } from '../extraction/rules.js';
import { addressRules, isValidCR, isValidVAT, normalizeDigits, normalizeEmail, normalizeSaudiMobile } from '../domain/validators.js';
import type { RegisterCompanyResult } from '../integrations/ports.js';
import { AppError, type Ctx } from './context.js';
import { track } from './metrics.js';

export type FieldStatus = 'ok' | 'needs_review' | 'missing' | 'conflict' | 'invalid';
export type Field = {
  value: string | null; source: 'document' | 'customer' | 'verified' | null; status: FieldStatus;
  docId?: string; docName?: string; page?: number; confidence?: number; note?: string;
  candidates?: { value: string; docId: string; docName: string; page: number }[];
};
export type Fields = Record<FieldKey, Field>;
export type Extras = {
  overrides: Partial<Record<FieldKey, string>>;
  registry?: { cr: string; found: boolean; status?: string; nameMatches?: boolean; repIsManager?: boolean; checkedAt: number };
  docManagers: string[];
  docCrStatus?: string;
  authLetters: { docId: string; repName?: string; crNumber?: string }[];
  flags: string[];
};
export type DraftRow = {
  id: string; ref: string; session_id: string; status: string; fields: Fields; extras: Extras;
  confirmed_hash: string | null; verified_phone: string | null; verified_email: string | null;
  account: (RegisterCompanyResult & { at: number }) | null; first_vehicle: any; created_at: number; updated_at: number;
};

export const LABELS: Record<FieldKey, string> = {
  companyName: 'اسم المنشأة', crNumber: 'رقم السجل التجاري', vatNumber: 'الرقم الضريبي',
  addrShortCode: 'العنوان المختصر', addrBuildingNo: 'رقم المبنى', addrStreet: 'الشارع', addrDistrict: 'الحي', addrCity: 'المدينة',
  addrPostalCode: 'الرمز البريدي', addrAdditionalNo: 'الرقم الإضافي', email: 'البريد الإلكتروني', phone: 'رقم الجوال', repName: 'اسم ممثل المنشأة',
};
const CUSTOMER_ONLY: FieldKey[] = ['email', 'phone'];
const OPTIONAL: FieldKey[] = ['addrStreet', 'addrAdditionalNo', 'addrShortCode'];

/** تحقق وتوحيد قيمة حقل وفق قواعد التسجيل */
export function normalizeField(key: FieldKey, raw: string, vatRequired = true): { value: string | null; error?: string } {
  const v = cleanText(String(raw ?? '')).replace(/[\u0000-\u001f<>]/g, '');
  if (!v) return { value: null };
  switch (key) {
    case 'crNumber': { const d = normalizeDigits(v); return isValidCR(d) ? { value: d } : { value: d, error: 'رقم السجل التجاري ١٠ أرقام ويبدأ برقم من ١ إلى ٧' }; }
    case 'vatNumber': { const d = normalizeDigits(v); return isValidVAT(d) ? { value: d } : { value: d, error: 'الرقم الضريبي ١٥ رقمًا يبدأ وينتهي بالرقم ٣' }; }
    case 'addrShortCode': { const d = normalizeDigits(v).toUpperCase(); return addressRules.shortCode(d) ? { value: d } : { value: d, error: 'العنوان المختصر ٤ أحرف لاتينية و٤ أرقام' }; }
    case 'addrBuildingNo': { const d = normalizeDigits(v); return addressRules.buildingNo(d) ? { value: d } : { value: d, error: 'رقم المبنى ٤ أرقام' }; }
    case 'addrPostalCode': { const d = normalizeDigits(v); return addressRules.postalCode(d) ? { value: d } : { value: d, error: 'الرمز البريدي ٥ أرقام' }; }
    case 'addrAdditionalNo': { const d = normalizeDigits(v); return addressRules.additionalNo(d) ? { value: d } : { value: d, error: 'الرقم الإضافي ٤ أرقام' }; }
    case 'email': { const e = normalizeEmail(v); return e ? { value: e } : { value: v, error: 'صيغة البريد غير صحيحة' }; }
    case 'phone': { const p = normalizeSaudiMobile(v); return p ? { value: p } : { value: v, error: 'رقم جوال سعودي يبدأ بـ05' }; }
    default: return v.length >= 2 && v.length <= 120 ? { value: v } : { value: v, error: 'القيمة قصيرة أو طويلة جدًا' };
  }
}

export class JourneyService {
  constructor(private ctx: Ctx) {}

  create(sessionId: string) {
    const id = newId('d_'), ref = shortRef('MFT'), now = Date.now();
    const fields = Object.fromEntries(FIELD_KEYS.map((k) => [k, { value: null, source: null, status: 'missing' }])) as Fields;
    const extras: Extras = { overrides: {}, docManagers: [], authLetters: [], flags: [] };
    this.ctx.db.prepare('INSERT INTO drafts(id,ref,session_id,status,fields,extras,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, ref, sessionId, 'collecting', j.str(fields), j.str(extras), now, now);
    return this.load(id)!;
  }
  load(id: string): DraftRow | null {
    const r = this.ctx.db.prepare('SELECT * FROM drafts WHERE id=?').get(id) as any;
    if (!r) return null;
    return { ...r, fields: j.parse(r.fields), extras: j.parse(r.extras), account: j.parse(r.account), first_vehicle: j.parse(r.first_vehicle) };
  }
  /** التحقق من ملكية المسودة في كل قراءة وكتابة — نفس الرد للمفقودة وغير المملوكة */
  owned(sessionId: string, id: string): DraftRow {
    const d = this.load(id);
    if (!d || d.session_id !== sessionId) throw new AppError(404, 'draft_not_found', 'لم نجد المسودة');
    return d;
  }
  latestForSession(sessionId: string) {
    const r = this.ctx.db.prepare('SELECT id FROM drafts WHERE session_id=? ORDER BY updated_at DESC LIMIT 1').get(sessionId) as any;
    return r ? this.load(r.id) : null;
  }
  save(d: DraftRow, patch: Partial<Pick<DraftRow, 'status' | 'fields' | 'extras' | 'confirmed_hash' | 'verified_phone' | 'verified_email' | 'account' | 'first_vehicle' | 'session_id'>>) {
    const cols = Object.keys(patch);
    const vals = cols.map((c) => { const v = (patch as any)[c]; return ['fields', 'extras', 'account', 'first_vehicle'].includes(c) ? j.str(v) : v; });
    this.ctx.db.prepare(`UPDATE drafts SET ${cols.map((c) => c + '=?').join(',')}, updated_at=? WHERE id=?`).run(...vals, Date.now(), d.id);
    return this.load(d.id)!;
  }

  /** إعادة بناء الحقول من كل المستندات الفعالة ثم تطبيق تصحيحات العميل */
  async recompute(d: DraftRow): Promise<DraftRow> {
    const docs = this.ctx.db.prepare("SELECT id, display_name, kind, status, extraction FROM documents WHERE draft_id=? AND replaced_by IS NULL AND status IN ('read','needs_review') ORDER BY created_at").all(d.id) as any[];
    const minConf = this.ctx.cfg.ocr.minConfidence;
    const fields = Object.fromEntries(FIELD_KEYS.map((k) => [k, { value: null, source: null, status: 'missing' } as Field])) as Fields;
    const extras: Extras = { ...d.extras, docManagers: [], authLetters: [], flags: [], docCrStatus: undefined };
    // اسم المنشأة في السجل: لمعرفة إن كانت شهادة ضريبة لمكلف آخر تُدرج المنشأة فرعًا تحته
    const crName = docs.map((x) => j.parse<ExtractionResult>(x.extraction)).find((x) => x?.kind === 'cr')?.fields.find((f) => f.key === 'companyName')?.value;
    let vatBranchOf: string | undefined;
    for (const doc of docs) {
      const ex0 = j.parse<ExtractionResult & { ocr?: boolean }>(doc.extraction);
      if (!ex0) continue;
      let ex = ex0;
      if (ex.kind === 'vat' && crName) {
        const taxpayer = ex.fields.find((f) => f.key === 'companyName')?.value;
        if (taxpayer && !sameCompanyName(taxpayer, crName) && ex.branches?.some((b) => sameCompanyName(b.name, crName))) {
          // المنشأة فرع مسجل تحت مكلف آخر: الرقم الضريبي يُعتمد، واسم المكلف ورقم سجله لا يُقارنان بالسجل
          vatBranchOf = taxpayer;
          ex = { ...ex, fields: ex.fields.filter((f) => f.key !== 'companyName' && f.key !== 'crNumber') };
        }
      }
      extras.docManagers.push(...ex.managers);
      extras.flags.push(...ex.flags);
      if (ex.kind === 'authorization') {
        extras.authLetters.push({ docId: doc.id, repName: ex.fields.find((f) => f.key === 'repName')?.value, crNumber: ex.fields.find((f) => f.key === 'crNumber')?.value });
      }
      for (const f of ex.fields) {
        if (f.key === 'crStatus') { extras.docCrStatus = f.value; continue; }
        if (f.key === 'repName' && ex.kind === 'authorization') continue; // اسم المفوض يُطابق ولا يملأ الحقل تلقائيًا
        const key = f.key as FieldKey;
        if (!FIELD_KEYS.includes(key) || CUSTOMER_ONLY.includes(key)) continue;
        const norm = normalizeField(key, f.value, this.ctx.cfg.registration.vatRequired);
        if (!norm.value) continue;
        const cur = fields[key];
        const cand = { value: norm.value, docId: doc.id, docName: doc.display_name, page: f.page };
        if (cur.value === null && cur.status !== 'conflict') {
          const lowConf = (f.confidence !== undefined && f.confidence < minConf) || !!(f as any).guessed;
          fields[key] = {
            value: norm.value, source: 'document', docId: doc.id, docName: doc.display_name, page: f.page, confidence: f.confidence,
            status: norm.error ? 'invalid' : lowConf ? 'needs_review' : 'ok',
            note: norm.error ?? ((f as any).guessed ? 'قرأنا الاسم من السجل بدون عنوان واضح، تأكد منه' : lowConf ? 'قراءة غير مؤكدة من صورة، راجع القيمة' : undefined), candidates: [cand],
          };
        } else {
          const prev = cur.value ?? cur.candidates?.[0]?.value ?? '';
          // الرقم الوطني الموحد (7…) ورقم السجل القديم لنفس المنشأة ليسا تعارضًا؛ رقم شهادة السجل هو المعتمد
          const unifiedPair = key === 'crNumber' && !!prev && (prev[0] === '7') !== (norm.value[0] === '7');
          if (unifiedPair && cur.status !== 'conflict') {
            if (ex.kind === 'cr') fields[key] = { ...cur, value: norm.value, docId: doc.id, docName: doc.display_name, page: f.page, candidates: [cand, ...(cur.candidates ?? [])] };
            else cur.candidates = [...(cur.candidates ?? []), cand];
            continue;
          }
          const same = key === 'companyName' ? sameCompanyName(prev, norm.value) : prev === norm.value;
          if (!same) {
            fields[key] = { value: null, source: null, status: 'conflict', note: 'قيمتان مختلفتان في المستندات، اختر الصحيحة أو أدخلها', candidates: [...(cur.candidates ?? []), cand] };
          } else cur.candidates = [...(cur.candidates ?? []), cand];
        }
      }
    }
    // تصحيحات العميل تتقدم على المستخرج
    for (const [k, raw] of Object.entries(d.extras.overrides ?? {})) {
      const key = k as FieldKey;
      const norm = normalizeField(key, raw ?? '');
      fields[key] = { value: norm.value, source: norm.value ? 'customer' : null, status: !norm.value ? 'missing' : norm.error ? 'invalid' : 'ok', note: norm.error, candidates: fields[key].candidates };
    }
    if (!this.ctx.cfg.registration.vatRequired && fields.vatNumber.status === 'missing') fields.vatNumber.status = 'ok';
    for (const k of OPTIONAL) if (fields[k].status === 'missing') fields[k].status = 'ok';
    // التحقق عبر المصدر المعتمد للسجل التجاري
    const cr = fields.crNumber.status === 'ok' ? fields.crNumber.value : null;
    if (cr) {
      let reg = d.extras.registry;
      if (!reg || reg.cr !== cr) {
        const r = await this.ctx.int.registration.lookupCompany(cr);
        reg = { cr, found: r.found, status: r.status, checkedAt: Date.now(), nameMatches: undefined, repIsManager: undefined };
        (reg as any)._name = r.name; (reg as any)._managers = r.managers ?? [];
      }
      const regName: string | undefined = (reg as any)._name;
      const regManagers: string[] = (reg as any)._managers ?? [];
      reg.nameMatches = regName && fields.companyName.value ? sameCompanyName(regName, fields.companyName.value) : undefined;
      const rep = fields.repName.value;
      const managers = reg.found ? regManagers : extras.docManagers;
      reg.repIsManager = rep ? managers.some((m) => foldArabic(m) === foldArabic(rep)) : undefined;
      extras.registry = reg;
      if (reg.found && reg.status === 'active') {
        fields.crNumber = { ...fields.crNumber, source: 'verified', note: 'تحقق من السجل عبر المصدر المعتمد' };
        if (reg.nameMatches && fields.companyName.status === 'ok') fields.companyName = { ...fields.companyName, source: 'verified' };
        else if (reg.nameMatches === false && fields.companyName.status === 'ok' && fields.companyName.source !== 'customer')
          fields.companyName = { ...fields.companyName, status: 'needs_review', note: 'الاسم يختلف عن المسجّل في المصدر المعتمد' };
      } else if (reg.found) fields.crNumber = { ...fields.crNumber, note: 'السجل غير نشط حسب المصدر المعتمد؛ سيُحال الطلب للمراجعة' };
      else fields.crNumber = { ...fields.crNumber, note: 'تعذر التحقق الآلي من السجل؛ سيُحال الطلب للمراجعة' };
    } else extras.registry = undefined;
    // حفظ الحقول المخفية بعيدًا عن العميل
    if (vatBranchOf && fields.vatNumber.value && !fields.vatNumber.note) fields.vatNumber = { ...fields.vatNumber, note: `الرقم الضريبي للمكلف «${vatBranchOf}»، ومنشأتك مسجلة فرعًا تحته` };
    return this.save(d, { fields, extras });
  }

  authorization(d: DraftRow) {
    if (this.ctx.cfg.registration.authorizationPolicy === 'none') return { basis: 'not_required' as const, satisfied: true, requirement: null };
    const rep = d.fields.repName.value;
    const requirement = 'أن يكون ممثل المنشأة مديرًا مسجّلًا في السجل التجاري، أو إرفاق خطاب تفويض موقّع باسمه ورقم السجل (يُراجع الطلب حينها من فريق التحقق).';
    if (!rep) return { basis: null, satisfied: false, requirement };
    if (d.extras.registry?.repIsManager) return { basis: 'cr_manager' as const, satisfied: true, requirement };
    const cr = d.fields.crNumber.value;
    const letter = d.extras.authLetters.find((l) => l.repName && foldArabic(l.repName) === foldArabic(rep) && (!l.crNumber || l.crNumber === cr));
    if (letter) return { basis: 'authorization_letter' as const, satisfied: true, requirement, docId: letter.docId };
    return { basis: null, satisfied: false, requirement };
  }

  reviewHash(d: DraftRow) {
    return hashOf({ f: Object.fromEntries(FIELD_KEYS.map((k) => [k, d.fields[k].value])), a: this.authorization(d).basis });
  }

  /** حالة الرحلة كما يعرضها الخادم: الخطوة التالية تُحسب هنا فقط */
  view(d: DraftRow) {
    const docs = (this.ctx.db.prepare('SELECT id, kind, display_name, mime, size, pages, status, error, extraction, replaced_by, created_at, parent_id, page_from, page_to FROM documents WHERE draft_id=? ORDER BY created_at, page_from').all(d.id) as any[])
      .map((x) => {
        const ex = j.parse<any>(x.extraction);
        return { id: x.id, kind: x.kind, name: x.display_name, mime: x.mime, size: x.size, pages: x.pages, status: x.status, error: x.error, replaced: !!x.replaced_by, flags: ex?.flags ?? [], fieldsRead: (ex?.fields ?? []).map((f: any) => f.key), parentId: x.parent_id ?? null, pageFrom: x.page_from ?? null, pageTo: x.page_to ?? null };
      });
    const active = docs.filter((x) => !x.replaced);
    const auth = this.authorization(d);
    const hash = this.reviewHash(d);
    const phone = d.fields.phone.value, email = d.fields.email.value;
    const phoneVerified = !!phone && d.fields.phone.status === 'ok' && d.verified_phone === phone;
    const emailVerified = !!email && d.verified_email === email;
    const blocking = FIELD_KEYS.filter((k) => d.fields[k].status !== 'ok').map((k) => ({ key: k, label: LABELS[k], status: d.fields[k].status, note: d.fields[k].note }));
    const confirmed = d.confirmed_hash === hash;
    let next: string;
    if (d.account) {
      const a = d.account;
      next = a.outcome === 'existing_account' || a.outcome === 'pending_request_exists' ? 'existing_account'
        : a.accountStatus === 'pending_review' ? 'pending_review' : d.first_vehicle?.saved ? 'done' : 'first_vehicle';
    } else if (d.status === 'submitting') next = 'submitting';
    // المستند المحفوظ بانتظار القراءة (توقف القراءة) يُعامل كقيد القراءة: لا نطلب من العميل إعادة رفعه
    else if (!active.some((x) => ['read', 'needs_review'].includes(x.status))) next = active.some((x) => ['uploaded', 'processing', 'pending_read'].includes(x.status)) ? 'processing' : 'upload';
    else if (active.some((x) => ['uploaded', 'processing', 'pending_read'].includes(x.status))) next = 'processing';
    else if (blocking.length || !auth.satisfied || !confirmed) next = 'review';
    else if (!phoneVerified) next = 'verify_phone';
    else if (this.ctx.cfg.registration.emailVerificationRequired && !emailVerified) next = 'verify_email';
    else next = 'submit';
    const stage = d.account ? (next === 'done' ? 4 : 3) : ['verify_phone', 'verify_email', 'submit', 'submitting'].includes(next) ? 2 : 1;
    const fields = Object.fromEntries(FIELD_KEYS.map((k) => {
      const f = d.fields[k];
      return [k, { label: LABELS[k], value: f.value, source: f.source, status: f.status, note: f.note, docName: f.docName, page: f.page, candidates: f.candidates?.map((c) => ({ value: c.value, docName: c.docName, page: c.page })) }];
    }));
    return {
      id: d.id, ref: d.ref, status: d.status, next, stage,
      progress: ['أوراق الشركة', 'التحقق', 'تفعيل الحساب', 'أول مركبة'],
      documents: docs, fields, blocking,
      review: { hash, confirmed, requiresEmailVerification: this.ctx.cfg.registration.emailVerificationRequired },
      authorization: { basis: auth.basis, satisfied: auth.satisfied, requirement: auth.requirement },
      registry: d.extras.registry ? { found: d.extras.registry.found, status: d.extras.registry.status } : null,
      flags: [...new Set(d.extras.flags)],
      verification: { phone: phoneVerified ? 'verified' : 'unverified', email: emailVerified ? 'verified' : 'unverified' },
      account: d.account ? publicAccount(d.account) : null,
      firstVehicle: d.first_vehicle ?? null,
    };
  }

  async updateFields(d: DraftRow, patch: Record<string, unknown>) {
    if (d.account) throw new AppError(409, 'locked', 'تم إرسال الطلب ولا يمكن تعديل بياناته من هنا');
    const overrides = { ...d.extras.overrides };
    for (const [k, v] of Object.entries(patch)) {
      if (!FIELD_KEYS.includes(k as FieldKey)) throw new AppError(400, 'bad_field', 'حقل غير معروف');
      if (v !== null && typeof v !== 'string') throw new AppError(400, 'bad_value', 'قيمة غير صالحة');
      if (d.fields[k as FieldKey].source === 'document' && d.fields[k as FieldKey].value !== v) track(this.ctx, d.id, 'field_corrected', { key: k });
      overrides[k as FieldKey] = (v ?? '') as string;
    }
    const saved = this.save(d, { extras: { ...d.extras, overrides } });
    const r = await this.recompute(saved);
    if (r.fields.email.status === 'ok' && r.fields.phone.status === 'ok' && !(d.fields.email.status === 'ok' && d.fields.phone.status === 'ok')) track(this.ctx, d.id, 'contact_completed');
    return r;
  }

  confirm(d: DraftRow, hash: string) {
    const v = this.view(d);
    if (v.blocking.length) throw new AppError(422, 'incomplete', 'أكمل الحقول المطلوبة قبل التأكيد', { blocking: v.blocking });
    if (!v.authorization.satisfied) throw new AppError(422, 'authorization_required', v.authorization.requirement ?? 'إثبات التفويض مطلوب');
    if (hash !== v.review.hash) throw new AppError(409, 'stale_review', 'تغيّرت البيانات منذ عرضها، راجعها وأكّد من جديد');
    track(this.ctx, d.id, 'review_confirmed');
    return this.save(d, { confirmed_hash: hash });
  }
}

export function publicAccount(a: RegisterCompanyResult & { at: number }) {
  if (a.outcome === 'created') return { outcome: a.outcome, accountId: a.accountId, accountStatus: a.accountStatus, requestRef: a.requestRef, nextStep: a.nextStep ?? null };
  return { outcome: a.outcome, requestRef: a.requestRef }; // لا تفاصيل عن الحساب القائم قبل التحقق من الصلاحية
}
export { tx };
