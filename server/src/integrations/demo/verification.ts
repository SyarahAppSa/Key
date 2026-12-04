/**
 * خدمة تحقق تجريبية تحاكي خدمة الرموز المعتمدة:
 * مدة صلاحية، حد للمحاولات، حد للإرسال، فترة انتظار لإعادة الإرسال، استخدام واحد، وربط بالجلسة والرقم والغرض.
 * الرمز يُخزّن مجزّأً (HMAC) ولا يعود في أي استجابة. يصل إلى «صندوق الرسائل التجريبي» فقط في وضع العرض.
 */
import crypto from 'node:crypto';
import type { DB } from '../../db.js';
import type { Config } from '../../config.js';
import { hmac, newId, safeEqual } from '../../util/ids.js';
import type { VerificationPort, VerifyCheck } from '../ports.js';

export type InboxMessage = { id: string; channel: 'sms' | 'email'; to: string; body: string; at: number };

export class DemoVerification implements VerificationPort {
  inbox: InboxMessage[] = [];
  constructor(private db: DB, private cfg: Config) {}

  async start(i: { channel: 'sms' | 'email'; target: string; purpose: string; sessionId: string; draftId: string }) {
    const now = Date.now();
    const o = this.cfg.otp;
    const last = this.db.prepare('SELECT created_at FROM otp_challenges WHERE target=? AND purpose=? AND draft_id=? ORDER BY created_at DESC LIMIT 1').get(i.target, i.purpose, i.draftId) as any;
    if (last && now - last.created_at < o.resendCooldownSeconds * 1000)
      return { ok: false as const, reason: 'cooldown' as const, retryAfter: Math.ceil((o.resendCooldownSeconds * 1000 - (now - last.created_at)) / 1000) };
    const sent = this.db.prepare('SELECT COUNT(*) c, MIN(created_at) first FROM otp_challenges WHERE target=? AND created_at>?').get(i.target, now - 3600_000) as any;
    if (sent.c >= o.maxSendsPerHour) return { ok: false as const, reason: 'rate_limited' as const, retryAfter: Math.ceil((sent.first + 3600_000 - now) / 1000) };
    const code = String(crypto.randomInt(0, 10 ** o.length)).padStart(o.length, '0');
    const id = newId('otp_');
    this.db.prepare('UPDATE otp_challenges SET superseded=1 WHERE draft_id=? AND purpose=? AND consumed_at IS NULL').run(i.draftId, i.purpose);
    this.db.prepare('INSERT INTO otp_challenges(id,session_id,draft_id,purpose,channel,target,code_hash,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, i.sessionId, i.draftId, i.purpose, i.channel, i.target, hmac(this.cfg.secret, id + ':' + code), now + o.ttlSeconds * 1000, now);
    this.deliver(i.channel, i.target, `رمز التحقق لمفتاح من سيارة آب: ${code}\nلا تشاركه مع أحد. صالح ${Math.round(o.ttlSeconds / 60)} دقائق.`);
    return { ok: true as const, challengeId: id, expiresIn: o.ttlSeconds, resendAfter: o.resendCooldownSeconds };
  }

  async check(i: { challengeId: string; code: string; sessionId: string; draftId: string; purpose: string; target: string }): Promise<VerifyCheck> {
    const c = this.db.prepare('SELECT * FROM otp_challenges WHERE id=?').get(i.challengeId) as any;
    // الربط: نفس الجلسة والمسودة والغرض والرقم
    if (!c || c.session_id !== i.sessionId || c.draft_id !== i.draftId || c.purpose !== i.purpose || c.target !== i.target) return 'invalid';
    if (c.consumed_at) return 'used';
    if (c.superseded) return 'superseded';
    if (Date.now() > c.expires_at) return 'expired';
    if (c.attempts >= this.cfg.otp.maxAttempts) return 'max_attempts';
    this.db.prepare('UPDATE otp_challenges SET attempts=attempts+1 WHERE id=?').run(c.id);
    const ok = /^\d+$/.test(i.code) && safeEqual(hmac(this.cfg.secret, c.id + ':' + i.code), c.code_hash);
    if (!ok) return c.attempts + 1 >= this.cfg.otp.maxAttempts ? 'max_attempts' : 'invalid';
    const r = this.db.prepare('UPDATE otp_challenges SET consumed_at=? WHERE id=? AND consumed_at IS NULL').run(Date.now(), c.id);
    return r.changes === 1 ? 'approved' : 'used';
  }

  private deliver(channel: 'sms' | 'email', to: string, body: string) {
    this.inbox.unshift({ id: newId(), channel, to, body, at: Date.now() });
    this.inbox.length = Math.min(this.inbox.length, 50);
  }
  /** للاختبارات فقط */
  expireAll() { this.db.prepare('UPDATE otp_challenges SET expires_at=0').run(); }
  lastCode(to: string) { const m = this.inbox.find((x) => x.to === to); return m?.body.match(/(\d{6})/)?.[1] ?? null; }
}
