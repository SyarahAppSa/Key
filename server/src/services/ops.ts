/**
 * تشغيل مفتاح: أوامر التشغيل (إيقاف ميزة، صيانة، المزوّد المفضّل)، فحص صحة الخدمات، والحوادث.
 * الحالة «متوقفة» تختلف عن «لم يصل تحديث»: الأولى نتيجة فحص فاشل، والثانية فحص قديم لم يتجدد.
 */
import { newId } from '../util/ids.js';
import { j } from '../db.js';
import { AppError, type Ctx } from './context.js';
import { adminAudit, type Staff } from './staff.js';

// ---------------- أوامر التشغيل ----------------
export const FEATURES = {
  registration: 'التسجيل الجديد',
  uploads: 'رفع المستندات',
  reading: 'قراءة المستندات',
  reports_send: 'إرسال التقارير',
  assist_ai: 'ردود الذكاء الاصطناعي',
} as const;
export type Feature = keyof typeof FEATURES;
export type AiPreference = 'auto' | 'openai' | 'claude';
export const DEFAULT_MAINTENANCE_MESSAGE = 'مفتاح في صيانة قصيرة. طلبك محفوظ، وتقدر تكمل من نفس الخطوة أول ما نرجع.';

export class Controls {
  private cache = new Map<string, any>();
  constructor(private ctx: Ctx) {
    for (const r of ctx.db.prepare('SELECT key, value FROM controls').all() as any[]) this.cache.set(r.key, j.parse(r.value));
  }
  private get<T>(key: string, dflt: T): T { return this.cache.has(key) ? (this.cache.get(key) as T) : dflt; }
  private set(key: string, value: unknown, staff: Staff | null, reason: string) {
    this.ctx.db.prepare('INSERT INTO controls(key,value,reason,updated_by,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, reason=excluded.reason, updated_by=excluded.updated_by, updated_at=excluded.updated_at')
      .run(key, JSON.stringify(value), reason, staff?.id ?? null, Date.now());
    this.cache.set(key, value);
  }
  feature(f: Feature) { return this.get<boolean>(`feature.${f}`, true); }
  maintenance() { return this.get<{ on: boolean; message: string; since?: number }>('maintenance', { on: false, message: DEFAULT_MAINTENANCE_MESSAGE }); }
  aiPreference() { return this.get<AiPreference>('ai.preferred', 'auto'); }

  setFeature(staff: Staff, f: Feature, on: boolean, reason: string, impact: unknown) {
    if (!(f in FEATURES)) throw new AppError(404, 'unknown_feature', 'ميزة غير معروفة');
    const before = this.feature(f);
    this.set(`feature.${f}`, on, staff, reason);
    adminAudit(this.ctx, staff, on ? 'feature.resume' : 'feature.pause', { target: f, reason, impact: { before, after: on, ...(impact as object) }, result: 'ok' });
  }
  setMaintenance(staff: Staff, on: boolean, message: string | undefined, reason: string, impact: unknown) {
    const m = { on, message: (message?.trim() || DEFAULT_MAINTENANCE_MESSAGE).slice(0, 240), since: on ? Date.now() : undefined };
    this.set('maintenance', m, staff, reason);
    adminAudit(this.ctx, staff, on ? 'maintenance.on' : 'maintenance.off', { reason, impact, result: 'ok' });
  }
  setAiPreference(staff: Staff, p: AiPreference, reason: string, impact: unknown) {
    if (!['auto', 'openai', 'claude'].includes(p)) throw new AppError(422, 'bad_provider', 'مزوّد غير معروف');
    const before = this.aiPreference();
    this.set('ai.preferred', p, staff, reason);
    adminAudit(this.ctx, staff, 'ai.route', { target: p, reason, impact: { before, after: p, ...(impact as object) }, result: 'ok' });
  }
  history() {
    return this.ctx.db.prepare('SELECT key, value, reason, updated_by, updated_at FROM controls ORDER BY updated_at DESC').all();
  }
}

// ---------------- صحة الخدمات ----------------
export const SERVICES = {
  login: 'تسجيل الدخول',
  reading: 'قراءة المستندات',
  verification: 'رموز التحقق',
  syarah: 'ربط سيارة آب',
  openai: 'OpenAI',
  claude: 'Claude',
  whatsapp: 'واتساب',
  email: 'الإيميل',
} as const;
export type ServiceKey = keyof typeof SERVICES;
export type ServiceState = 'ok' | 'degraded' | 'down' | 'not_configured';
export type Check = { key: ServiceKey; label: string; state: ServiceState; detail: string; checkedAt: number; lastOkAt: number | null; simulated?: boolean };
export type Probe = () => Promise<{ state: ServiceState; detail: string }>;

export class Health {
  private checks = new Map<ServiceKey, Check>();
  /** أعطال محاكاة (البيئة التجريبية): تبقى حتى تُرفع */
  readonly outages = new Set<ServiceKey>();
  private timer: NodeJS.Timeout | null = null;
  constructor(private ctx: Ctx, private probes: Record<ServiceKey, Probe>, private onChecked?: (c: Check[]) => void) {}

  isDown(k: ServiceKey) { return this.outages.has(k) || this.checks.get(k)?.state === 'down'; }
  get intervalMs() { return this.ctx.cfg.admin.healthIntervalMs; }

  async checkAll(now = Date.now()) {
    const out: Check[] = [];
    for (const key of Object.keys(SERVICES) as ServiceKey[]) {
      let r: { state: ServiceState; detail: string };
      if (this.outages.has(key)) r = { state: 'down', detail: 'عطل محاكى من لوحة الطوارئ (بيئة تجريبية)' };
      else {
        try { r = await withTimeout(this.probes[key](), 5000); }
        catch (e) { r = { state: 'down', detail: `فشل الفحص: ${String((e as Error)?.message ?? e).slice(0, 80)}` }; }
      }
      const prev = this.checks.get(key);
      const c: Check = { key, label: SERVICES[key], ...r, checkedAt: now, lastOkAt: r.state === 'ok' ? now : prev?.lastOkAt ?? null, simulated: this.outages.has(key) || undefined };
      this.checks.set(key, c);
      out.push(c);
    }
    this.onChecked?.(out);
    return out;
  }
  /** الحالة المعروضة: الفحص الأقدم من ضعفي دورة الفحص = «لم يصل تحديث» */
  snapshot(now = Date.now()) {
    const staleAfter = Math.max(60_000, this.intervalMs * 2);
    return (Object.keys(SERVICES) as ServiceKey[]).map((key) => {
      const c = this.checks.get(key);
      if (!c) return { key, label: SERVICES[key], state: 'stale' as const, detail: 'لم يصل فحص بعد', checkedAt: null, lastOkAt: null };
      return { ...c, state: now - c.checkedAt > staleAfter ? ('stale' as const) : c.state };
    });
  }
  /** للاختبار: جعل فحص خدمة قديمًا */
  age(key: ServiceKey, ms: number) { const c = this.checks.get(key); if (c) c.checkedAt -= ms; }
  simulate(key: ServiceKey, down: boolean) { if (down) this.outages.add(key); else this.outages.delete(key); }
  start() {
    if (this.intervalMs > 0 && !this.timer) {
      this.timer = setInterval(() => void this.checkAll().catch((e) => this.ctx.log.warn({ err: String(e) }, 'health check failed')), this.intervalMs);
      this.timer.unref?.();
      void this.checkAll().catch(() => {});
    }
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('انتهت المهلة')), ms); p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); }); });
}

// ---------------- الحوادث ----------------
export type Signal = { key: string; service?: string; title: string; severity: 'critical' | 'warning'; detail?: string };

export class Incidents {
  constructor(private ctx: Ctx, private notify?: (inc: { id: string; title: string; severity: string }) => Promise<void> | void) {}
  /**
   * يطبّق إشارات الدورة الحالية: إشارة لمشكلة مفتوحة تزيد عدّادها بدل حادثة جديدة،
   * والمشكلة التي لم تعد تظهر تُغلق تلقائيًا. التنبيه يُرسل مرة واحدة عند فتح الحادثة.
   */
  apply(signals: Signal[], now = Date.now()) {
    const db = this.ctx.db;
    const open = db.prepare("SELECT * FROM incidents WHERE status IN ('open','acked')").all() as any[];
    const firing = new Set(signals.map((s) => s.key));
    for (const s of signals) {
      const cur = open.find((o) => o.key === s.key);
      if (cur) db.prepare('UPDATE incidents SET count=count+1, last_at=?, detail=?, title=? WHERE id=?').run(now, s.detail ?? null, s.title, cur.id);
      else {
        const id = newId('inc_');
        db.prepare('INSERT INTO incidents(id,key,service,title,severity,status,count,first_at,last_at,detail) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id, s.key, s.service ?? null, s.title, s.severity, 'open', 1, now, now, s.detail ?? null);
        void Promise.resolve(this.notify?.({ id, title: s.title, severity: s.severity })).catch(() => {});
      }
    }
    for (const o of open) if (!firing.has(o.key)) db.prepare("UPDATE incidents SET status='resolved', resolved_at=? WHERE id=?").run(now, o.id);
  }
  list(limit = 50) {
    return (this.ctx.db.prepare("SELECT * FROM incidents ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'acked' THEN 1 ELSE 2 END, last_at DESC LIMIT ?").all(limit) as any[]);
  }
  ack(staff: Staff, id: string, note: string) {
    const r = this.ctx.db.prepare("UPDATE incidents SET status='acked', acked_by=?, acked_at=? WHERE id=? AND status='open'").run(staff.id, Date.now(), id);
    if (!r.changes) throw new AppError(409, 'not_open', 'الحادثة ليست مفتوحة');
    adminAudit(this.ctx, staff, 'incident.ack', { target: id, reason: note, result: 'ok' });
  }
}
