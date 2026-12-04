/**
 * «ادعُ شركة واكسب»: لكل حساب عميل رابط دعوة ثابت. الشركة التي تصل من الرابط وتكمل تسجيلها
 * (فتح حساب جديد في سيارة آب + حفظ أول مركبة) تمنح الحساب الداعي خصمًا بنسبة REFERRAL_PERCENT
 * على شهر اشتراك واحد. الخصومات لا تتراكم على نفس الفاتورة: كل شركة مكتملة = شهر مخفّض.
 *
 * الخصوصية: لا نخزن عن الزائر إلا بصمة جلسته، ولا نعرض للداعي اسم الشركة المدعوة ولا بياناتها؛ فقط حالة كل دعوة.
 * الحماية: لا تُحتسب دعوة الحساب لنفسه، ولا الشركة التي لها حساب قائم، ولا تُمنح مكافأة مرتين لنفس الطلب.
 */
import crypto from 'node:crypto';
import { AppError, type Ctx } from './context.js';
import { hmac, newId } from '../util/ids.js';
import { audit } from './audit.js';
import type { DraftRow } from './journey.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[A-Z2-9]{8}$/;
export type ReferralStatus = 'started' | 'signed_up' | 'qualified' | 'not_eligible';

export class ReferralService {
  constructor(private ctx: Ctx, private loadDraft: (id: string) => DraftRow | null) {}

  get enabled() { return this.ctx.cfg.referral.enabled; }
  get percent() { return this.ctx.cfg.referral.percent; }

  /** رمز الحساب (يُنشأ مرة واحدة ويبقى ثابتًا) */
  codeFor(accountId: string, userId: string) {
    const db = this.ctx.db;
    const row = db.prepare('SELECT code FROM referral_codes WHERE account_id=?').get(accountId) as any;
    if (row) return row.code as string;
    for (let i = 0; i < 5; i++) {
      const code = Array.from(crypto.randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');
      try {
        db.prepare('INSERT INTO referral_codes(account_id,code,created_by,created_at) VALUES(?,?,?,?)').run(accountId, code, userId, Date.now());
        return code;
      } catch { /* تصادم نادر في الرمز: نعيد التوليد */ }
    }
    throw new AppError(500, 'referral_code', 'تعذر إنشاء رابط الدعوة، حاول مجددًا');
  }

  private ownerOf(code: string) {
    if (!CODE_RE.test(code)) return null;
    return (this.ctx.db.prepare('SELECT account_id FROM referral_codes WHERE code=?').get(code) as any)?.account_id as string | undefined ?? null;
  }

  /** زيارة رابط الدعوة: تُحسب مرة لكل جلسة، وتحفظ الرمز في الجلسة لنسبة التسجيل لاحقًا */
  visit(code: string, session: { id: string; account_id: string | null }) {
    const c = code.trim().toUpperCase();
    const owner = this.enabled ? this.ownerOf(c) : null;
    if (!owner) return { valid: false };
    // الحساب لا يدعو نفسه
    if (session.account_id === owner) return { valid: true, self: true };
    const now = Date.now();
    this.ctx.db.prepare('INSERT OR IGNORE INTO referral_visits(code,visitor_hash,at) VALUES(?,?,?)').run(c, hmac(this.ctx.cfg.secret, 'ref:' + session.id), now);
    this.ctx.db.prepare('UPDATE sessions SET ref_code=?, ref_at=? WHERE id=?').run(c, now, session.id);
    return { valid: true, percent: this.percent };
  }

  /** عند إنشاء مسودة تسجيل: إن وصلت الجلسة من رابط دعوة خلال المدة المسموحة تُنسب للداعي */
  attribute(draftId: string, sessionId: string) {
    if (!this.enabled) return;
    const s = this.ctx.db.prepare('SELECT ref_code, ref_at, account_id FROM sessions WHERE id=?').get(sessionId) as any;
    if (!s?.ref_code || !s.ref_at || Date.now() - s.ref_at > this.ctx.cfg.referral.attributionDays * 86_400_000) return;
    const owner = this.ownerOf(s.ref_code);
    if (!owner || owner === s.account_id) return;
    this.ctx.db.prepare('INSERT OR IGNORE INTO referral_attributions(draft_id,code,referrer_account_id,status,created_at) VALUES(?,?,?,?,?)')
      .run(draftId, s.ref_code, owner, 'started', Date.now());
  }

  /**
   * يحدّث حالة الدعوات من حالة طلبات التسجيل نفسها (متساوي الأثر):
   * حساب جديد فُتح → «سجّلت»، أول مركبة حُفظت → «مكتملة» وتُمنح المكافأة مرة واحدة.
   */
  sync(filter?: { draftId?: string; referrer?: string }) {
    const db = this.ctx.db;
    const rows = (filter?.draftId
      ? db.prepare("SELECT * FROM referral_attributions WHERE draft_id=? AND status IN ('started','signed_up')").all(filter.draftId)
      : filter?.referrer
        ? db.prepare("SELECT * FROM referral_attributions WHERE referrer_account_id=? AND status IN ('started','signed_up')").all(filter.referrer)
        : db.prepare("SELECT * FROM referral_attributions WHERE status IN ('started','signed_up')").all()) as any[];
    for (const r of rows) {
      const d = this.loadDraft(r.draft_id);
      if (!d?.account) continue;
      const now = Date.now();
      const acc = d.account as { outcome: string; accountId?: string };
      // شركة لها حساب قائم، أو الحساب الناتج هو الحساب الداعي نفسه: لا تُحتسب
      if (acc.outcome !== 'created' || !acc.accountId || acc.accountId === r.referrer_account_id) {
        db.prepare("UPDATE referral_attributions SET status='not_eligible', referred_account_id=? WHERE draft_id=?").run(acc.accountId ?? null, r.draft_id);
        continue;
      }
      if (r.status === 'started') {
        db.prepare("UPDATE referral_attributions SET status='signed_up', referred_account_id=?, signed_up_at=? WHERE draft_id=?").run(acc.accountId, now, r.draft_id);
      }
      if (d.first_vehicle?.saved) {
        db.prepare("UPDATE referral_attributions SET status='qualified', qualified_at=? WHERE draft_id=?").run(now, r.draft_id);
        const ins = db.prepare('INSERT OR IGNORE INTO referral_rewards(id,referrer_account_id,draft_id,percent,status,created_at) VALUES(?,?,?,?,?,?)')
          .run(newId('rw_'), r.referrer_account_id, r.draft_id, this.percent, 'available', now);
        if (ins.changes) audit(this.ctx, { actor: 'system', accountId: r.referrer_account_id, action: 'referral.reward', status: 'ok', summary: { percent: this.percent } });
      }
    }
  }

  /** ملخص الداعي: الرابط والأرقام والخصم الحالي — بلا أسماء أو بيانات للشركات المدعوة */
  summary(accountId: string, userId: string) {
    this.sync({ referrer: accountId });
    const db = this.ctx.db;
    const code = this.codeFor(accountId, userId);
    const visits = (db.prepare('SELECT COUNT(*) c FROM referral_visits WHERE code=?').get(code) as any).c as number;
    const by = Object.fromEntries((db.prepare('SELECT status, COUNT(*) c FROM referral_attributions WHERE referrer_account_id=? GROUP BY status').all(accountId) as any[]).map((r) => [r.status, r.c]));
    const rw = Object.fromEntries((db.prepare('SELECT status, COUNT(*) c FROM referral_rewards WHERE referrer_account_id=? GROUP BY status').all(accountId) as any[]).map((r) => [r.status, r.c]));
    const invites = (db.prepare('SELECT status, created_at, signed_up_at, qualified_at FROM referral_attributions WHERE referrer_account_id=? ORDER BY created_at DESC LIMIT 20').all(accountId) as any[])
      .map((r, i, a) => ({ n: a.length - i, status: r.status as ReferralStatus, at: r.qualified_at ?? r.signed_up_at ?? r.created_at }));
    const available = rw.available ?? 0;
    return {
      enabled: this.enabled, percent: this.percent, code, url: `${this.ctx.cfg.reports.publicUrl}/i/${code}`,
      visits,
      started: (by.started ?? 0) + (by.signed_up ?? 0) + (by.qualified ?? 0) + (by.not_eligible ?? 0),
      signedUp: (by.signed_up ?? 0) + (by.qualified ?? 0),
      qualified: by.qualified ?? 0,
      rewards: { available, applied: rw.applied ?? 0 },
      currentDiscount: available > 0 ? this.percent : 0,
      invites,
    };
  }

  /**
   * نقطة الربط مع فوترة سيارة آب: عند إصدار فاتورة الاشتراك الشهرية تُستهلك مكافأة واحدة متاحة (الأقدم أولًا).
   * متساوية الأثر على رقم الفاتورة: إعادة الاستدعاء لنفس الفاتورة تعيد نفس النتيجة ولا تستهلك مكافأة أخرى.
   */
  applyToInvoice(accountId: string, invoiceId: string) {
    const db = this.ctx.db;
    const prev = db.prepare('SELECT percent FROM referral_rewards WHERE referrer_account_id=? AND applied_invoice=?').get(accountId, invoiceId) as any;
    if (prev) return { percent: prev.percent as number, duplicate: true };
    const r = db.prepare("SELECT id, percent FROM referral_rewards WHERE referrer_account_id=? AND status='available' ORDER BY created_at LIMIT 1").get(accountId) as any;
    if (!r) return { percent: 0 };
    db.prepare("UPDATE referral_rewards SET status='applied', applied_at=?, applied_invoice=? WHERE id=? AND status='available'").run(Date.now(), invoiceId, r.id);
    return { percent: r.percent as number };
  }
}
