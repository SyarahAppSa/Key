import { foldArabic } from '../util/arabic.js';
import { hashOf, newId } from '../util/ids.js';
import { normalizeSaudiMobile } from '../domain/validators.js';
import { maskPhone } from '../util/redact.js';
import type { RegisterCompanyRequest, RegisterCompanyResult } from '../integrations/ports.js';
import { AppError, type Ctx } from './context.js';
import { publicAccount, type DraftRow, type JourneyService } from './journey.js';
import { once } from './idempotency.js';
import { audit } from './audit.js';
import { track } from './metrics.js';
import type { SessionService } from './sessions.js';

const CHECK_MSG: Record<string, string> = {
  invalid: 'الرمز غير صحيح', expired: 'انتهت صلاحية الرمز، اطلب رمزًا جديدًا', used: 'هذا الرمز استُخدم من قبل، اطلب رمزًا جديدًا',
  max_attempts: 'تجاوزت عدد المحاولات، اطلب رمزًا جديدًا', superseded: 'أُرسل رمز أحدث، استخدم آخر رمز وصلك',
};

export class RegistrationService {
  constructor(private ctx: Ctx, private journey: JourneyService, private sessions: SessionService) {}

  private purposeTarget(d: DraftRow, channel: 'sms' | 'email') {
    const f = channel === 'sms' ? d.fields.phone : d.fields.email;
    if (f.status !== 'ok' || !f.value) throw new AppError(422, 'contact_missing', channel === 'sms' ? 'أدخل رقم جوال صحيح أولًا' : 'أدخل بريدًا صحيحًا أولًا');
    return { purpose: channel === 'sms' ? 'registration_phone' : 'registration_email', target: f.value };
  }

  async sendCode(sessionId: string, d: DraftRow, channel: 'sms' | 'email') {
    const v = this.journey.view(d);
    if (!v.review.confirmed) throw new AppError(409, 'review_required', 'أكّد بيانات المراجعة أولًا');
    const { purpose, target } = this.purposeTarget(d, channel);
    const r = await this.ctx.int.verification.start({ channel, target, purpose, sessionId, draftId: d.id });
    if (!r.ok) throw new AppError(429, r.reason, r.reason === 'cooldown' ? `انتظر ${r.retryAfter} ثانية قبل إعادة الإرسال` : 'تجاوزت حد الإرسال، حاول لاحقًا', { retryAfter: r.retryAfter });
    track(this.ctx, d.id, 'otp_sent', { channel });
    this.ctx.log.info({ draft: d.ref, channel, to: maskPhone(target) }, 'otp sent');
    return { challengeId: r.challengeId, expiresIn: r.expiresIn, resendAfter: r.resendAfter, sentTo: channel === 'sms' ? maskPhone(target) : target.replace(/^(.).*@/, '$1***@') };
  }

  /** يصل إلى هنا الرمز من خانة التحقق فقط — يعود للمساعد حالة التحقق دون الرمز */
  async checkCode(sessionId: string, d: DraftRow, channel: 'sms' | 'email', challengeId: string, code: string) {
    const { purpose, target } = this.purposeTarget(d, channel);
    const r = await this.ctx.int.verification.check({ challengeId, code: String(code ?? '').trim(), sessionId, draftId: d.id, purpose, target });
    if (r !== 'approved') { track(this.ctx, d.id, 'otp_failed', { reason: r }); return { verified: false, reason: r, message: CHECK_MSG[r] }; }
    // التحقق مرتبط بالرقم: تغيير الرقم لاحقًا يلغي أثره تلقائيًا
    this.journey.save(d, channel === 'sms' ? { verified_phone: target } : { verified_email: target });
    if (channel === 'sms') track(this.ctx, d.id, 'phone_verified');
    return { verified: true };
  }

  async submit(sessionId: string, d: DraftRow) {
    if (d.account) return { account: publicAccount(d.account), replay: true };
    const v = this.journey.view(d);
    if (v.next !== 'submit' && !(v.next === 'submitting' && d.confirmed_hash)) throw new AppError(409, 'not_ready', 'الطلب غير جاهز للإرسال', { next: v.next });
    const auth = this.journey.authorization(d);
    const f = d.fields;
    const req: RegisterCompanyRequest = {
      companyName: f.companyName.value!, crNumber: f.crNumber.value!, vatNumber: f.vatNumber.value,
      address: { shortCode: f.addrShortCode.value ?? undefined, buildingNo: f.addrBuildingNo.value ?? undefined, street: f.addrStreet.value ?? undefined, district: f.addrDistrict.value ?? undefined, city: f.addrCity.value ?? undefined, postalCode: f.addrPostalCode.value ?? undefined, additionalNo: f.addrAdditionalNo.value ?? undefined },
      email: f.email.value!, phone: f.phone.value!, phoneVerified: true, emailVerified: v.verification.email === 'verified',
      representative: { name: f.repName.value!, basis: auth.basis ?? 'not_required' }, draftRef: d.ref,
    };
    // المفتاح مرتبط بالنسخة المعتمدة: نقرتان أو طلبان متزامنان = عملية واحدة
    const key = `register:${d.id}:${d.confirmed_hash}`;
    this.journey.save(d, { status: 'submitting' });
    track(this.ctx, d.id, 'account_submitted');
    const t0 = Date.now();
    let res: RegisterCompanyResult;
    try {
      res = await once(this.ctx, key, 'register', hashOf(req), () => this.ctx.int.registration.registerCompany(req, key), () => this.ctx.int.registration.getRegistration(key));
    } catch (e: any) {
      this.journey.save(this.journey.load(d.id)!, { status: 'collecting' });
      audit(this.ctx, { action: 'account.register', status: 'error', durationMs: Date.now() - t0, summary: { draft: d.ref, error: e?.code ?? e?.name } });
      throw e instanceof AppError ? e : new AppError(503, 'registration_unavailable', 'خدمة التسجيل غير متاحة الآن، بياناتك محفوظة وحاول بعد قليل');
    }
    const cur = this.journey.load(d.id)!;
    if (!cur.account) {
      const status = res.outcome === 'created' ? (res.accountStatus === 'active' ? 'account_active' : 'account_pending_review') : 'existing_account';
      this.journey.save(cur, { account: { ...res, at: Date.now() }, status });
      if (res.outcome === 'created') {
        this.sessions.bindUser(sessionId, res.userId, res.accountId);
        track(this.ctx, d.id, 'account_opened', { status: res.accountStatus });
        if (res.accountStatus === 'pending_review') track(this.ctx, d.id, 'account_pending_review');
      } else track(this.ctx, d.id, 'redirect_existing');
      audit(this.ctx, { action: 'account.register', status: res.outcome, actor: res.outcome === 'created' ? res.userId : null, accountId: res.outcome === 'created' ? res.accountId : null, durationMs: Date.now() - t0, summary: { draft: d.ref, requestRef: res.requestRef } });
    }
    return { account: publicAccount(this.journey.load(d.id)!.account!), replay: false };
  }

  // ------------ الاستئناف من جهاز آخر ------------
  async resumeStart(sessionId: string, ref: string, phoneRaw: string) {
    const phone = normalizeSaudiMobile(phoneRaw);
    const r = this.ctx.db.prepare('SELECT id FROM drafts WHERE ref=?').get(String(ref ?? '').trim().toUpperCase()) as any;
    const d = r ? this.journey.load(r.id) : null;
    // رد موحّد سواء وُجدت المسودة أم لا لمنع كشف المراجع والأرقام
    const generic = { challengeId: newId('otp_'), expiresIn: this.ctx.cfg.otp.ttlSeconds, message: 'إذا كانت البيانات صحيحة فسيصلك رمز على الجوال المسجّل في الطلب' };
    if (!d || !phone || d.fields.phone.value !== phone) return generic;
    const s = await this.ctx.int.verification.start({ channel: 'sms', target: phone, purpose: 'resume', sessionId, draftId: d.id });
    if (!s.ok) return generic;
    return { ...generic, challengeId: s.challengeId };
  }
  async resumeVerify(sessionId: string, ref: string, phoneRaw: string, challengeId: string, code: string) {
    const phone = normalizeSaudiMobile(phoneRaw);
    const r = this.ctx.db.prepare('SELECT id FROM drafts WHERE ref=?').get(String(ref ?? '').trim().toUpperCase()) as any;
    const d = r ? this.journey.load(r.id) : null;
    if (!d || !phone) return { ok: false, message: 'الرمز غير صحيح' };
    const res = await this.ctx.int.verification.check({ challengeId, code, sessionId, draftId: d.id, purpose: 'resume', target: phone });
    if (res !== 'approved') return { ok: false, message: CHECK_MSG[res] ?? 'الرمز غير صحيح' };
    const saved = this.journey.save(d, { session_id: sessionId });
    if (saved.account?.outcome === 'created') this.sessions.bindUser(sessionId, saved.account.userId, saved.account.accountId);
    track(this.ctx, d.id, 'resumed');
    return { ok: true, draftId: d.id };
  }
}
export { foldArabic };
