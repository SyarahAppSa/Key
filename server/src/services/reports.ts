/**
 * تقارير مفتاح: الأرقام تُحسب من عمليات التعبئة المسجلة في سيارة آب (ReportingPort)،
 * ومفتاح يفهم الطلب ويشرح النتيجة فقط. الإرسال عبر قوالب واتساب معتمدة أو البريد،
 * بعد تحقق المستلم وموافقته، وبمفتاح منع تكرار لكل مستلم وفترة.
 */
import crypto from 'node:crypto';
import { AmbiguousOutcomeError, BusinessRuleError, type Branch, type PortalUser, type ReportTx } from '../integrations/ports.js';
import { j, tx } from '../db.js';
import { newId, sha256, hmac, safeEqual } from '../util/ids.js';
import { AppError, type Ctx } from './context.js';
import { can, visibleBranchIds } from './authz.js';
import { audit } from './audit.js';

export type Frequency = 'daily' | 'weekly' | 'monthly';
export type Channel = 'whatsapp' | 'email';
export type Scope = { type: 'account' } | { type: 'branches'; branchIds: string[] };

const DAY = 86_400_000;
/** توقيت الرياض ثابت (UTC+3، بلا توقيت صيفي) */
const TZ = 3 * 3600_000;
const WEEK_START = 0; // الأحد
export const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
export const FREQ_LABEL: Record<string, string> = { daily: 'اليومي', weekly: 'الأسبوعي', monthly: 'الشهري', now: '' };

const nf0 = new Intl.NumberFormat('ar-SA', { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat('ar-SA', { maximumFractionDigits: 2 });
const dfDay = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-arab', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'long' });
const dfMonth = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-arab', { timeZone: 'Asia/Riyadh', month: 'long', year: 'numeric' });
export const fmtSar = (n: number) => `${nf0.format(Math.round(n))} ريال`;
export const fmtL = (n: number) => `${nf0.format(Math.round(n))} لتر`;
export const fmtN = (n: number) => nf0.format(n);

/** أجزاء التاريخ بتوقيت الرياض */
export function riyadh(ts: number) {
  const d = new Date(ts + TZ);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}
export const riyadhMidnight = (y: number, m: number, d: number) => Date.UTC(y, m, d) - TZ;

/** الفترة التي يغطيها تشغيل مجدول: اليوم السابق، الأسبوع المنتهي (أحد–سبت)، أو الشهر السابق */
export function periodFor(freq: Frequency, runAt: number) {
  const r = riyadh(runAt);
  const today = riyadhMidnight(r.y, r.m, r.d);
  if (freq === 'daily') return { from: today - DAY, to: today };
  if (freq === 'weekly') { const end = today - ((r.wd - WEEK_START + 7) % 7) * DAY; return { from: end - 7 * DAY, to: end }; }
  return { from: riyadhMidnight(r.y, r.m - 1, 1), to: riyadhMidnight(r.y, r.m, 1) };
}
export function previousPeriod(freq: Frequency | 'custom', p: { from: number; to: number }) {
  if (freq === 'monthly') { const r = riyadh(p.from); return { from: riyadhMidnight(r.y, r.m - 1, 1), to: p.from }; }
  return { from: p.from - (p.to - p.from), to: p.from };
}
export function periodLabel(freq: Frequency | 'custom', p: { from: number; to: number }) {
  if (freq === 'monthly') return dfMonth.format(p.from);
  if (p.to - p.from <= DAY) return dfDay.format(p.from);
  return `${dfDay.format(p.from)} – ${dfDay.format(p.to - 1)}`;
}

/** موعد التشغيل التالي بعد لحظة معينة */
export function nextRun(s: { frequency: Frequency; weekday?: number | null; monthday?: number | null; time_hm: string }, after: number) {
  const [h, mi] = s.time_hm.split(':').map(Number);
  const r = riyadh(after);
  for (let i = 0; i < 70; i++) {
    const day = riyadhMidnight(r.y, r.m, r.d + i);
    const dd = riyadh(day + 12 * 3600_000);
    const at = day + (h * 60 + mi) * 60_000;
    if (at <= after) continue;
    if (s.frequency === 'daily') return at;
    if (s.frequency === 'weekly' && dd.wd === (s.weekday ?? 0)) return at;
    if (s.frequency === 'monthly' && dd.d === (s.monthday ?? 1)) return at;
  }
  throw new Error('no next run');
}

export type ReportData = {
  accountName: string; scopeLabel: string; frequency: Frequency | 'custom'; period: { from: number; to: number; label: string };
  totals: { amountSar: number; liters: number; transactions: number; vehicles: number };
  byBranch: { branchId: string; name: string; amountSar: number; liters: number; transactions: number; vehicles: number }[];
  topVehicles: { vehicleId: string; plate: string; branchName: string; amountSar: number; liters: number; transactions: number }[];
  topBranch: { name: string; amountSar: number; liters: number } | null;
  topVehicle: { plate: string; branchName: string; amountSar: number; liters: number } | null;
  comparison: null | { prevLabel: string; prevAmountSar: number; changePct: number | null; biggestIncrease: { name: string; deltaSar: number; changePct: number | null } | null };
  settlements: { count: number; amountSar: number };
  excluded: { pending: number; declined: number; reversed: number };
  reconciliation: { matches: boolean; official: { amountSar: number; liters: number; transactions: number; vehicles: number } };
  definition: string; dataFrom: number | null; generatedAt: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const pct = (now: number, prev: number) => (prev > 0 ? Math.round(((now - prev) / prev) * 1000) / 10 : null);

export class ReportsService {
  private timer: NodeJS.Timeout | null = null;
  constructor(private ctx: Ctx) {}

  // ---------------- الحساب ----------------
  private async branchesOf(accountId: string) { return this.ctx.int.fleet.listBranches(accountId); }

  /** يحوّل النطاق المطلوب إلى فروع يراها المستخدم؛ null = كل فروع الحساب */
  async resolveScope(u: PortalUser, scope: Scope) {
    const all = await this.branchesOf(u.accountId);
    if (scope.type === 'account') {
      if (u.branchIds === 'all') return { branchIds: null as string[] | null, label: 'كل الفروع', branches: all };
      const ids = visibleBranchIds(u, all);
      return { branchIds: ids, label: all.filter((b) => ids.includes(b.id)).map((b) => b.name).join('، '), branches: all };
    }
    const ids = [...new Set(scope.branchIds)];
    if (!ids.length) throw new AppError(422, 'scope_empty', 'اختر فرعًا واحدًا على الأقل');
    for (const id of ids) {
      if (!all.some((b) => b.id === id) || !can(u, 'fleet.view', id)) throw new AppError(403, 'forbidden', 'لا تملك صلاحية الاطلاع على أحد الفروع المختارة');
    }
    return { branchIds: ids, label: all.filter((b) => ids.includes(b.id)).map((b) => b.name).join('، '), branches: all };
  }

  /** يحسب التقرير لفترة ونطاق: المكتملة والتسويات المكتملة فقط (تعريف قابل للضبط) */
  async compute(accountId: string, freq: Frequency | 'custom', p: { from: number; to: number }, branchIds: string[] | null, scopeLabel: string, branches?: Branch[]): Promise<ReportData> {
    const rep = this.ctx.int.reporting;
    const include = this.ctx.cfg.reports.includeStatuses;
    const brs = branches ?? (await this.branchesOf(accountId));
    const bname = (id: string) => brs.find((b) => b.id === id)?.name ?? '—';
    const inScope = (t: ReportTx) => !branchIds || branchIds.includes(t.branchId);
    const agg = (txs: ReportTx[]) => {
      const totals = { amountSar: 0, liters: 0, transactions: 0, vehicles: 0 };
      const byB = new Map<string, any>(), byV = new Map<string, any>(), veh = new Set<string>();
      const excluded = { pending: 0, declined: 0, reversed: 0 };
      const settlements = { count: 0, amountSar: 0 };
      for (const t of txs) {
        if (!inScope(t)) continue;
        if (!include.includes(t.status)) { if (t.status in excluded) (excluded as any)[t.status]++; continue; }
        totals.amountSar += t.amountSar; totals.liters += t.liters;
        if (t.kind === 'settlement') { settlements.count++; settlements.amountSar += t.amountSar; }
        const b = byB.get(t.branchId) ?? { branchId: t.branchId, name: bname(t.branchId), amountSar: 0, liters: 0, transactions: 0, vehicles: new Set<string>() };
        const v = byV.get(t.vehicleId) ?? { vehicleId: t.vehicleId, plate: t.plateDisplay, branchName: bname(t.branchId), amountSar: 0, liters: 0, transactions: 0 };
        b.amountSar += t.amountSar; b.liters += t.liters; v.amountSar += t.amountSar; v.liters += t.liters;
        if (t.kind === 'purchase') { totals.transactions++; b.transactions++; v.transactions++; veh.add(t.vehicleId); b.vehicles.add(t.vehicleId); }
        byB.set(t.branchId, b); byV.set(t.vehicleId, v);
      }
      totals.vehicles = veh.size;
      const byBranch = [...byB.values()].map((b) => ({ ...b, amountSar: round2(b.amountSar), liters: round2(b.liters), vehicles: b.vehicles.size })).sort((a, b) => b.amountSar - a.amountSar);
      const byVehicle = [...byV.values()].map((v) => ({ ...v, amountSar: round2(v.amountSar), liters: round2(v.liters) })).sort((a, b) => b.amountSar - a.amountSar);
      return { totals: { ...totals, amountSar: round2(totals.amountSar), liters: round2(totals.liters) }, byBranch, byVehicle, excluded, settlements: { count: settlements.count, amountSar: round2(settlements.amountSar) } };
    };
    const range = await rep.dataRange(accountId);
    const cur = agg(await rep.listTransactions(accountId, p.from, p.to));
    const prevP = previousPeriod(freq, p);
    let comparison: ReportData['comparison'] = null;
    if (range.from !== null && range.from <= prevP.from) {
      const prev = agg(await rep.listTransactions(accountId, prevP.from, prevP.to));
      let best: { name: string; deltaSar: number; changePct: number | null } | null = null;
      for (const b of cur.byBranch) {
        const pb = prev.byBranch.find((x) => x.branchId === b.branchId);
        const delta = round2(b.amountSar - (pb?.amountSar ?? 0));
        if (delta > 0 && (!best || delta > best.deltaSar)) best = { name: b.name, deltaSar: delta, changePct: pct(b.amountSar, pb?.amountSar ?? 0) };
      }
      comparison = { prevLabel: periodLabel(freq, prevP), prevAmountSar: prev.totals.amountSar, changePct: pct(cur.totals.amountSar, prev.totals.amountSar), biggestIncrease: best };
    }
    const official = await rep.officialSummary(accountId, p.from, p.to, branchIds);
    const matches = Math.abs(official.amountSar - cur.totals.amountSar) < 0.01 && Math.abs(official.liters - cur.totals.liters) < 0.01
      && official.transactions === cur.totals.transactions && official.vehicles === cur.totals.vehicles;
    const acc = (await this.ctx.int.identity.getAccount(accountId))?.name ?? '';
    const tb = cur.byBranch[0], tv = cur.byVehicle[0];
    return {
      accountName: acc, scopeLabel, frequency: freq, period: { ...p, label: periodLabel(freq, p) },
      totals: cur.totals, byBranch: cur.byBranch, topVehicles: cur.byVehicle.slice(0, 10),
      topBranch: tb ? { name: tb.name, amountSar: tb.amountSar, liters: tb.liters } : null,
      topVehicle: tv ? { plate: tv.plate, branchName: tv.branchName, amountSar: tv.amountSar, liters: tv.liters } : null,
      comparison, settlements: cur.settlements, excluded: cur.excluded,
      reconciliation: { matches, official },
      definition: 'العمليات المكتملة والتسويات المكتملة خلال الفترة؛ المعلّقة والمرفوضة والملغاة لا تُحتسب',
      dataFrom: range.from, generatedAt: Date.now(),
    };
  }

  /** ملخص مختصر يُشرح من الأرقام المحسوبة (بلا نموذج) */
  summaryLines(r: ReportData) {
    const lines = [`المصروف ${fmtSar(r.totals.amountSar)} · ${fmtL(r.totals.liters)} · ${fmtN(r.totals.transactions)} عملية · ${fmtN(r.totals.vehicles)} مركبة عبّت`];
    if (!r.totals.transactions) lines[0] = 'ما فيه عمليات تعبئة مكتملة في هذي الفترة';
    if (r.topBranch && r.byBranch.length > 1) lines.push(`أعلى فرع: ${r.topBranch.name} (${fmtSar(r.topBranch.amountSar)}، ${fmtL(r.topBranch.liters)})`);
    if (r.topVehicle) lines.push(`أعلى مركبة: ${r.topVehicle.plate} (${fmtSar(r.topVehicle.amountSar)}، ${fmtL(r.topVehicle.liters)})`);
    const c = r.comparison;
    const unit = r.frequency === 'daily' ? 'اليوم السابق' : r.frequency === 'monthly' ? 'الشهر السابق' : r.frequency === 'weekly' ? 'الأسبوع السابق' : 'الفترة السابقة';
    if (!r.totals.transactions) { /* لا مقارنة لفترة بلا عمليات */ }
    else if (c && c.changePct !== null) {
      const dir = c.changePct > 0 ? `ارتفع الصرف ${fmtN(Math.abs(Math.round(c.changePct)))}٪` : c.changePct < 0 ? `انخفض الصرف ${fmtN(Math.abs(Math.round(c.changePct)))}٪` : 'الصرف ثابت';
      lines.push(`${dir} عن ${unit}` + (c.biggestIncrease && c.changePct > 0 && r.byBranch.length > 1 ? `، و${c.biggestIncrease.name} سجّل أكبر زيادة` : ''));
    } else lines.push(`ما فيه بيانات كافية للمقارنة مع ${unit}`);
    return lines;
  }

  private saveSnapshot(accountId: string, by: string | null, scheduleId: string | null, freq: string, scope: Scope, data: ReportData) {
    const id = 'RPT-' + crypto.randomBytes(9).toString('base64url');
    this.ctx.db.prepare('INSERT INTO report_snapshots(id,account_id,schedule_id,created_by,frequency,scope,period_from,period_to,data,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(id, accountId, scheduleId, by, freq, j.str(scope), data.period.from, data.period.to, j.str(data), Date.now());
    return id;
  }

  /** حدود السجل المتاح للحساب حسب السياسة */
  private async historyBounds(accountId: string) {
    const st = await this.accountInfo(accountId);
    const until = st?.status === 'suspended' && st.suspendedAt ? st.suspendedAt : Date.now();
    const earliest = until - this.ctx.cfg.reports.historyMonths * 30 * DAY;
    return { earliest, until, suspended: st?.status === 'suspended', suspendedAt: st?.suspendedAt ?? null };
  }
  private async accountInfo(accountId: string) { return this.ctx.int.identity.getAccount(accountId); }

  /** تقرير الآن داخل الحساب (فترة جاهزة أو مخصصة ضمن السجل المتاح) */
  async reportNow(u: PortalUser, input: { period: 'today' | 'yesterday' | 'last_week' | 'this_week' | 'last_month' | 'this_month' | 'custom'; from?: number; to?: number; scope: Scope }) {
    if ((await this.accountInfo(u.accountId))?.status === 'suspended') throw new AppError(403, 'account_suspended', 'الحساب متوقف. اطلب تقرير فترة الاستخدام بعد التحقق');
    const sc = await this.resolveScope(u, input.scope);
    const now = Date.now();
    const r = riyadh(now), today = riyadhMidnight(r.y, r.m, r.d);
    let freq: Frequency | 'custom' = 'custom';
    let p: { from: number; to: number };
    switch (input.period) {
      case 'today': p = { from: today, to: now }; break;
      case 'yesterday': p = periodFor('daily', now); freq = 'daily'; break;
      case 'last_week': p = periodFor('weekly', now); freq = 'weekly'; break;
      case 'this_week': { const s = today - ((r.wd - WEEK_START + 7) % 7) * DAY; p = { from: s, to: now }; break; }
      case 'last_month': p = periodFor('monthly', now); freq = 'monthly'; break;
      case 'this_month': p = { from: riyadhMidnight(r.y, r.m, 1), to: now }; break;
      default: {
        const from = Number(input.from), to = Number(input.to);
        if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new AppError(422, 'bad_period', 'حدد فترة صحيحة');
        p = { from, to: Math.min(to, now) };
      }
    }
    const hb = await this.historyBounds(u.accountId);
    if (p.from < hb.earliest) throw new AppError(422, 'out_of_history', `السجل المتاح آخر ${fmtN(this.ctx.cfg.reports.historyMonths)} شهرًا`);
    const data = await this.compute(u.accountId, freq, p, sc.branchIds, sc.label, sc.branches);
    const id = this.saveSnapshot(u.accountId, u.id, null, freq, input.scope, data);
    audit(this.ctx, { opRef: id, actor: u.id, accountId: u.accountId, action: 'report.now', status: 'ok' });
    return { id, data, summary: this.summaryLines(data) };
  }

  /** عرض تقرير محفوظ: نفس الحساب + صلاحية اطلاع على كل فروع نطاقه، وإلا 404 */
  async getSnapshot(u: PortalUser, id: string) {
    const row = this.ctx.db.prepare('SELECT * FROM report_snapshots WHERE id=?').get(String(id)) as any;
    if (!row || row.account_id !== u.accountId) throw new AppError(404, 'not_found', 'التقرير غير موجود');
    const scope = j.parse<Scope>(row.scope);
    const ok = scope.type === 'account' ? (row.created_by === u.id || u.branchIds === 'all') : scope.branchIds.every((b) => can(u, 'fleet.view', b));
    if (!ok) throw new AppError(404, 'not_found', 'التقرير غير موجود');
    const data = j.parse<ReportData>(row.data);
    return { id: row.id, frequency: row.frequency, data, summary: this.summaryLines(data) };
  }

  // ---------------- الجداول والمستلمون ----------------
  /** من يجوز أن يستلم تقرير هذا النطاق: مستخدمو الحساب ذوو صلاحية الاطلاع على كل فروعه */
  private recipientAllowed(r: PortalUser, branchIds: string[] | null) {
    return branchIds === null ? r.branchIds === 'all' : branchIds.every((b) => can(r, 'fleet.view', b));
  }
  private async accountUsers(accountId: string) {
    return this.ctx.int.identity.listAccountUsers(accountId);
  }
  private mask(ch: Channel, u: PortalUser) {
    if (ch === 'whatsapp') return u.phone ? '•••• ' + u.phone.slice(-4) : null;
    if (!u.email) return null;
    const [a, d] = u.email.split('@'); return `${a.slice(0, 2)}•••@${d}`;
  }

  async recipientOptions(u: PortalUser, scope: Scope) {
    const sc = await this.resolveScope(u, scope);
    const users = await this.accountUsers(u.accountId);
    return users.filter((x) => this.recipientAllowed(x, sc.branchIds)).filter((x) => u.role !== 'viewer' || x.id === u.id)
      .map((x) => ({ userId: x.id, name: x.name, self: x.id === u.id, whatsapp: this.mask('whatsapp', x), email: this.mask('email', x) }));
  }

  /** ينشئ جدولًا بعد التأكيد، ويرسل للمستلمين طلب تحقق وموافقة قبل أي تقرير */
  async createSchedule(u: PortalUser, input: { frequency: Frequency; weekday?: number; monthday?: number; time: string; scope: Scope; recipients: { userId: string; channel: Channel }[] }) {
    if ((await this.accountInfo(u.accountId))?.status === 'suspended') throw new AppError(403, 'account_suspended', 'الحساب متوقف، لا يمكن جدولة تقارير');
    const s = this.validateSchedule(input);
    const sc = await this.resolveScope(u, input.scope);
    const recips = await this.checkRecipients(u, sc.branchIds, input.recipients);
    const id = 'SCH-' + newId().slice(0, 8).toUpperCase();
    const now = Date.now();
    const next = nextRun({ ...s, time_hm: s.time }, now);
    const tokens: { rid: string; token: string; user: PortalUser; channel: Channel }[] = [];
    tx(this.ctx.db, () => {
      this.ctx.db.prepare('INSERT INTO report_schedules(id,account_id,created_by,frequency,weekday,monthday,time_hm,scope,status,next_run_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, u.accountId, u.id, s.frequency, s.weekday, s.monthday, s.time, j.str(input.scope), 'active', next, now, now);
      for (const r of recips) tokens.push({ ...this.insertRecipient(id, u.accountId, r.user, r.channel), user: r.user, channel: r.channel });
    });
    for (const t of tokens) await this.sendConfirmation(u, id, t.rid, t.user, t.channel, t.token);
    audit(this.ctx, { opRef: id, actor: u.id, accountId: u.accountId, action: 'report.schedule.create', status: 'ok', summary: { frequency: s.frequency, recipients: tokens.length } });
    return this.describe(id, u);
  }

  private validateSchedule(i: { frequency: string; weekday?: number; monthday?: number; time: string }) {
    if (!['daily', 'weekly', 'monthly'].includes(i.frequency)) throw new AppError(422, 'bad_frequency', 'اختر يومي أو أسبوعي أو شهري');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(i.time))) throw new AppError(422, 'bad_time', 'الوقت غير صحيح');
    const weekday = i.frequency === 'weekly' ? Number(i.weekday ?? 0) : null;
    const monthday = i.frequency === 'monthly' ? Number(i.monthday ?? 1) : null;
    if (weekday !== null && !(weekday >= 0 && weekday <= 6)) throw new AppError(422, 'bad_weekday', 'اليوم غير صحيح');
    if (monthday !== null && !(monthday >= 1 && monthday <= 28)) throw new AppError(422, 'bad_monthday', 'اختر يومًا من ١ إلى ٢٨');
    return { frequency: i.frequency as Frequency, weekday, monthday, time: String(i.time) };
  }

  private async checkRecipients(u: PortalUser, branchIds: string[] | null, list: { userId: string; channel: Channel }[]) {
    if (!Array.isArray(list) || !list.length) throw new AppError(422, 'no_recipients', 'اختر مستلمًا واحدًا على الأقل');
    const users = await this.accountUsers(u.accountId);
    const out: { user: PortalUser; channel: Channel }[] = [];
    const seen = new Set<string>();
    for (const r of list) {
      const target = users.find((x) => x.id === r.userId);
      if (!target) throw new AppError(422, 'recipient_not_found', 'المستلم لازم يكون مستخدمًا في حسابك');
      if (u.role === 'viewer' && target.id !== u.id) throw new AppError(403, 'forbidden', 'صلاحية الاطلاع تسمح بإرسال التقرير لك فقط');
      if (!this.recipientAllowed(target, branchIds)) throw new AppError(403, 'recipient_not_authorized', `${target.name.split(' (')[0]} ما عنده صلاحية اطلاع على نطاق هذا التقرير`);
      if (!['whatsapp', 'email'].includes(r.channel)) throw new AppError(422, 'bad_channel', 'القناة واتساب أو إيميل');
      if (r.channel === 'whatsapp' && !target.phone) throw new AppError(422, 'no_phone', 'لا يوجد جوال مسجّل لهذا المستلم');
      if (r.channel === 'email' && !target.email) throw new AppError(422, 'no_email', 'لا يوجد بريد مسجّل لهذا المستلم');
      const k = target.id + r.channel;
      if (!seen.has(k)) { seen.add(k); out.push({ user: target, channel: r.channel }); }
    }
    return out;
  }

  private insertRecipient(scheduleId: string, accountId: string, user: PortalUser, channel: Channel) {
    const rid = 'RCP-' + newId().slice(0, 8).toUpperCase();
    const token = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    this.ctx.db.prepare('INSERT INTO report_recipients(id,schedule_id,account_id,user_id,channel,status,token_hash,token_expires,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(rid, scheduleId, accountId, user.id, channel, 'pending', sha256(token), now + this.ctx.cfg.reports.recipientTokenHours * 3600_000, now, now);
    return { rid, token };
  }

  /** رسالة تحقق وموافقة: قالب واتساب معتمد أو بريد. لا تقرير قبل الموافقة */
  private async sendConfirmation(by: PortalUser, scheduleId: string, rid: string, user: PortalUser, channel: Channel, token: string) {
    const url = `${this.ctx.cfg.reports.publicUrl}/r/confirm/${token}`;
    const s = this.ctx.db.prepare('SELECT * FROM report_schedules WHERE id=?').get(scheduleId) as any;
    const what = `تقرير الوقود ${FREQ_LABEL[s.frequency]}`;
    const key = `confirm:${rid}`;
    try {
      if (channel === 'whatsapp') await this.ctx.int.messaging.sendWhatsAppTemplate({ to: user.phone!, template: 'miftah_report_consent_v1', language: 'ar', params: [by.name.split(' (')[0], what], buttonUrl: url }, key);
      else await this.ctx.int.messaging.sendEmail({ to: user.email!, subject: 'تأكيد استلام تقارير مفتاح', text: `${by.name.split(' (')[0]} أضافك لاستلام ${what} من سيارة آب. أكّد بريدك ووافق على الاستلام من الرابط.`, buttonUrl: url, buttonLabel: 'تأكيد الاستلام' }, key);
    } catch (e) {
      this.ctx.log.warn({ rid, err: (e as Error).message }, 'confirmation send failed');
      this.ctx.db.prepare("UPDATE report_recipients SET status='confirmation_failed', updated_at=? WHERE id=?").run(Date.now(), rid);
    }
  }

  /** صفحة التأكيد العامة: تعرض الطلب دون بيانات الحساب */
  peekConfirmation(token: string) {
    const r = this.ctx.db.prepare('SELECT r.*, s.frequency FROM report_recipients r JOIN report_schedules s ON s.id=r.schedule_id WHERE token_hash=?').get(sha256(String(token))) as any;
    if (!r || r.token_expires < Date.now() || r.status !== 'pending') throw new AppError(404, 'invalid_link', 'الرابط غير صالح أو منتهي');
    return { channel: r.channel as Channel, frequency: r.frequency as Frequency };
  }
  confirmRecipient(token: string, accept: boolean) {
    const r = this.ctx.db.prepare('SELECT * FROM report_recipients WHERE token_hash=?').get(sha256(String(token))) as any;
    if (!r || r.token_expires < Date.now() || r.status !== 'pending') throw new AppError(404, 'invalid_link', 'الرابط غير صالح أو منتهي');
    const now = Date.now();
    this.ctx.db.prepare('UPDATE report_recipients SET status=?, consent_at=?, consent_template=?, token_hash=NULL, updated_at=? WHERE id=?')
      .run(accept ? 'confirmed' : 'declined', accept ? now : null, r.channel === 'whatsapp' ? 'miftah_report_consent_v1' : 'email_link_v1', now, r.id);
    audit(this.ctx, { opRef: r.id, actor: r.user_id, accountId: r.account_id, action: accept ? 'report.recipient.confirm' : 'report.recipient.decline', status: 'ok' });
    // إن صدر تقرير للجدول خلال آخر ٢٤ ساعة قبل الموافقة، يصل للمستلم الآن بدل انتظار الموعد التالي
    if (accept) {
      const run = this.ctx.db.prepare('SELECT * FROM report_runs WHERE schedule_id=? AND created_at > ? ORDER BY created_at DESC LIMIT 1').get(r.schedule_id, now - DAY) as any;
      if (run) this.ctx.db.prepare('INSERT OR IGNORE INTO report_deliveries(key,schedule_id,recipient_id,snapshot_id,channel,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(`rpt:${r.schedule_id}:${run.period_from}:${r.id}`, r.schedule_id, r.id, run.snapshot_id, r.channel, 'pending', now, now);
    }
    return { ok: true, status: accept ? 'confirmed' : 'declined' };
  }
  stopToken(rid: string) { return `${rid}.${hmac(this.ctx.cfg.secret, 'stop:' + rid).slice(0, 32)}`; }
  /** إيقاف الاستلام من رابط الرسالة نفسها */
  stopRecipient(token: string) {
    const [rid, sig] = String(token).split('.');
    if (!rid || !sig || !safeEqual(sig, hmac(this.ctx.cfg.secret, 'stop:' + rid).slice(0, 32))) throw new AppError(404, 'invalid_link', 'الرابط غير صالح');
    const r = this.ctx.db.prepare('SELECT * FROM report_recipients WHERE id=?').get(rid) as any;
    if (!r) throw new AppError(404, 'invalid_link', 'الرابط غير صالح');
    this.ctx.db.prepare("UPDATE report_recipients SET status='revoked', updated_at=? WHERE id=?").run(Date.now(), rid);
    this.ctx.db.prepare("UPDATE report_deliveries SET status='cancelled', updated_at=? WHERE recipient_id=? AND status IN ('pending','retry')").run(Date.now(), rid);
    audit(this.ctx, { opRef: rid, actor: r.user_id, accountId: r.account_id, action: 'report.recipient.stop', status: 'ok' });
    return { ok: true };
  }

  private canManage(u: PortalUser, s: any) { return s.account_id === u.accountId && (s.created_by === u.id || u.role === 'owner' || u.role === 'admin'); }
  private canSee(u: PortalUser, s: any) {
    if (s.account_id !== u.accountId) return false;
    if (this.canManage(u, s)) return true;
    return !!this.ctx.db.prepare("SELECT 1 FROM report_recipients WHERE schedule_id=? AND user_id=? AND status!='revoked'").get(s.id, u.id);
  }

  async describe(id: string, u: PortalUser) {
    const s = this.ctx.db.prepare('SELECT * FROM report_schedules WHERE id=?').get(id) as any;
    if (!s || !this.canSee(u, s)) throw new AppError(404, 'not_found', 'الجدول غير موجود');
    const users = await this.accountUsers(u.accountId);
    const all = await this.branchesOf(u.accountId);
    const scope = j.parse<Scope>(s.scope);
    const recips = (this.ctx.db.prepare("SELECT * FROM report_recipients WHERE schedule_id=? AND status!='removed' ORDER BY created_at").all(id) as any[]).map((r) => {
      const ru = users.find((x) => x.id === r.user_id);
      return { id: r.id, userId: r.user_id, name: ru?.name ?? '—', channel: r.channel, address: ru ? this.mask(r.channel, ru) : null, status: r.status };
    });
    const last = this.ctx.db.prepare('SELECT status, COUNT(*) c FROM report_deliveries WHERE schedule_id=? GROUP BY status').all(id) as any[];
    return {
      id, frequency: s.frequency, weekday: s.weekday, monthday: s.monthday, time: s.time_hm, status: s.status,
      scope, scopeLabel: scope.type === 'account' ? 'كل الفروع' : all.filter((b) => scope.branchIds.includes(b.id)).map((b) => b.name).join('، '),
      nextRunAt: s.status === 'active' ? s.next_run_at : null, lastRunAt: s.last_run_at, recipients: recips,
      deliveries: Object.fromEntries(last.map((x) => [x.status, x.c])), canManage: this.canManage(u, s),
      describe: this.describeText(s),
    };
  }
  describeText(s: { frequency: string; weekday: number | null; monthday: number | null; time_hm: string }) {
    const [h, m] = s.time_hm.split(':').map(Number);
    const t = `${fmtN(h % 12 || 12)}${m ? ':' + String(m).padStart(2, '0').replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]) : ''} ${h < 12 ? 'صباحًا' : 'مساءً'}`;
    if (s.frequency === 'daily') return `كل يوم الساعة ${t} بتوقيت الرياض — تقرير اليوم السابق`;
    if (s.frequency === 'weekly') return `كل ${WEEKDAYS[s.weekday ?? 0]} الساعة ${t} بتوقيت الرياض — تقرير الأسبوع اللي راح`;
    return `يوم ${fmtN(s.monthday ?? 1)} من كل شهر الساعة ${t} بتوقيت الرياض — تقرير الشهر السابق`;
  }

  async list(u: PortalUser) {
    const rows = this.ctx.db.prepare("SELECT id FROM report_schedules WHERE account_id=? AND status!='cancelled' ORDER BY created_at DESC").all(u.accountId) as any[];
    const out = [];
    for (const r of rows) { const s = this.ctx.db.prepare('SELECT * FROM report_schedules WHERE id=?').get(r.id); if (this.canSee(u, s)) out.push(await this.describe(r.id, u)); }
    return out;
  }

  /** تعديل الوقت أو الدورية أو المستلمين أو الإيقاف/الاستئناف/الإلغاء */
  async update(u: PortalUser, id: string, patch: { status?: 'active' | 'paused' | 'cancelled'; frequency?: Frequency; weekday?: number; monthday?: number; time?: string; addRecipients?: { userId: string; channel: Channel }[]; removeRecipientIds?: string[] }) {
    const s = this.ctx.db.prepare('SELECT * FROM report_schedules WHERE id=?').get(String(id)) as any;
    if (!s || !this.canSee(u, s)) throw new AppError(404, 'not_found', 'الجدول غير موجود');
    if (!this.canManage(u, s)) throw new AppError(403, 'forbidden', 'تعديل الجدول لمن أنشأه أو مالك الحساب');
    if (s.status === 'cancelled') throw new AppError(409, 'cancelled', 'الجدول ملغى');
    const now = Date.now();
    const timing = patch.frequency || patch.time || patch.weekday !== undefined || patch.monthday !== undefined;
    const merged = this.validateSchedule({ frequency: patch.frequency ?? s.frequency, weekday: patch.weekday ?? s.weekday ?? undefined, monthday: patch.monthday ?? s.monthday ?? undefined, time: patch.time ?? s.time_hm });
    const status = patch.status ?? s.status;
    if (!['active', 'paused', 'cancelled'].includes(status)) throw new AppError(422, 'bad_status', 'حالة غير صحيحة');
    const sc = await this.resolveScope(u, j.parse<Scope>(s.scope));
    const add = patch.addRecipients?.length ? await this.checkRecipients(u, sc.branchIds, patch.addRecipients) : [];
    const tokens: { rid: string; token: string; user: PortalUser; channel: Channel }[] = [];
    tx(this.ctx.db, () => {
      const next = status === 'active' && (timing || s.status !== 'active') ? nextRun({ ...merged, time_hm: merged.time }, now) : s.next_run_at;
      this.ctx.db.prepare('UPDATE report_schedules SET frequency=?, weekday=?, monthday=?, time_hm=?, status=?, next_run_at=?, updated_at=? WHERE id=?')
        .run(merged.frequency, merged.weekday, merged.monthday, merged.time, status, next, now, id);
      if (status !== 'active') this.ctx.db.prepare("UPDATE report_deliveries SET status='cancelled', updated_at=? WHERE schedule_id=? AND status IN ('pending','retry')").run(now, id);
      for (const rid of patch.removeRecipientIds ?? []) {
        this.ctx.db.prepare("UPDATE report_recipients SET status='removed', token_hash=NULL, updated_at=? WHERE id=? AND schedule_id=?").run(now, rid, id);
        this.ctx.db.prepare("UPDATE report_deliveries SET status='cancelled', updated_at=? WHERE recipient_id=? AND status IN ('pending','retry')").run(now, rid);
      }
      for (const r of add) {
        const ex = this.ctx.db.prepare("SELECT id FROM report_recipients WHERE schedule_id=? AND user_id=? AND channel=? AND status IN ('pending','confirmed')").get(id, r.user.id, r.channel);
        if (!ex) tokens.push({ ...this.insertRecipient(id, s.account_id, r.user, r.channel), user: r.user, channel: r.channel });
      }
    });
    for (const t of tokens) await this.sendConfirmation(u, id, t.rid, t.user, t.channel, t.token);
    audit(this.ctx, { opRef: id, actor: u.id, accountId: u.accountId, action: 'report.schedule.update', status: 'ok', summary: { status, timing: !!timing, added: tokens.length, removed: patch.removeRecipientIds?.length ?? 0 } });
    return this.describe(id, u);
  }

  // ---------------- التشغيل والإرسال ----------------
  /** بوابة إرسال التقارير (لوحة الطوارئ) */
  sendGate: () => boolean = () => true;
  start() {
    const ms = this.ctx.cfg.reports.schedulerIntervalMs;
    if (!ms || this.timer) return;
    // ما بقي «قيد الإرسال» بعد توقف مفاجئ يعاد بأمان: الإرسال متساوي الأثر بالمفتاح
    this.ctx.db.prepare("UPDATE report_deliveries SET status='retry' WHERE status='sending'").run();
    this.timer = setInterval(() => { this.tick().catch((e) => this.ctx.log.error({ err: e.message }, 'report scheduler')); }, ms);
    this.timer.unref();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  async tick(now = Date.now()) { const runs = await this.runDue(now); const d = await this.processDeliveries(now); return { runs, ...d }; }

  /** يشغّل الجداول المستحقة: يحجز التشغيل ذريًا، يحفظ لقطة واحدة للفترة، وينشئ تسليمًا لكل مستلم مؤكد */
  async runDue(now = Date.now()) {
    const due = this.ctx.db.prepare("SELECT * FROM report_schedules WHERE status='active' AND next_run_at <= ?").all(now) as any[];
    let n = 0;
    for (const s of due) {
      const scheduledAt = s.next_run_at as number;
      const next = nextRun(s, Math.max(now, scheduledAt));
      const claimed = this.ctx.db.prepare("UPDATE report_schedules SET next_run_at=?, last_run_at=?, updated_at=? WHERE id=? AND next_run_at=? AND status='active'").run(next, now, now, s.id, scheduledAt);
      if (!claimed.changes) continue;
      const p = periodFor(s.frequency, scheduledAt);
      const creator = await this.ctx.int.identity.getUser(s.created_by);
      const scope = j.parse<Scope>(s.scope);
      let sc: Awaited<ReturnType<ReportsService['resolveScope']>>;
      try {
        if (!creator || creator.accountId !== s.account_id) throw new Error('creator gone');
        sc = await this.resolveScope(creator, scope);
      } catch {
        this.ctx.db.prepare("UPDATE report_schedules SET status='paused', updated_at=? WHERE id=?").run(now, s.id);
        audit(this.ctx, { opRef: s.id, accountId: s.account_id, action: 'report.schedule.auto_pause', status: 'creator_lost_access' });
        continue;
      }
      let run = this.ctx.db.prepare('SELECT snapshot_id FROM report_runs WHERE schedule_id=? AND period_from=?').get(s.id, p.from) as any;
      if (!run) {
        const data = await this.compute(s.account_id, s.frequency, p, sc.branchIds, sc.label, sc.branches);
        const sid = this.saveSnapshot(s.account_id, s.created_by, s.id, s.frequency, scope, data);
        this.ctx.db.prepare('INSERT OR IGNORE INTO report_runs(schedule_id,period_from,snapshot_id,created_at) VALUES(?,?,?,?)').run(s.id, p.from, sid, now);
        run = this.ctx.db.prepare('SELECT snapshot_id FROM report_runs WHERE schedule_id=? AND period_from=?').get(s.id, p.from);
      }
      const recips = this.ctx.db.prepare("SELECT * FROM report_recipients WHERE schedule_id=? AND status='confirmed'").all(s.id) as any[];
      for (const r of recips) {
        const key = `rpt:${s.id}:${p.from}:${r.id}`;
        this.ctx.db.prepare('INSERT OR IGNORE INTO report_deliveries(key,schedule_id,recipient_id,snapshot_id,channel,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
          .run(key, s.id, r.id, run.snapshot_id, r.channel, 'pending', now, now);
      }
      n++;
    }
    return n;
  }

  /** يرسل التسليمات المعلقة. عند غموض النتيجة يُستعلم عن الرسالة بمفتاحها قبل أي إعادة، فلا تتكرر */
  async processDeliveries(now = Date.now(), onlyKey?: string) {
    // إرسال التقارير موقوف من لوحة الطوارئ: تبقى التسليمات معلقة وتُرسل عند الاستئناف
    if (!this.sendGate()) return { sent: 0, failed: 0, skipped: 0, paused: true };
    const rows = (onlyKey
      ? this.ctx.db.prepare("SELECT * FROM report_deliveries WHERE key=? AND status IN ('pending','retry')").all(onlyKey)
      : this.ctx.db.prepare("SELECT * FROM report_deliveries WHERE status IN ('pending','retry') AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY created_at").all(now)) as any[];
    let sent = 0, failed = 0, skipped = 0;
    for (const d of rows) {
      const claim = this.ctx.db.prepare("UPDATE report_deliveries SET status='sending', attempts=attempts+1, updated_at=? WHERE key=? AND status IN ('pending','retry')").run(now, d.key);
      if (!claim.changes) continue;
      const set = (status: string, extra: { messageId?: string; error?: string; next?: number | null } = {}) =>
        this.ctx.db.prepare('UPDATE report_deliveries SET status=?, message_id=COALESCE(?,message_id), error=?, next_attempt_at=?, updated_at=? WHERE key=?')
          .run(status, extra.messageId ?? null, extra.error ?? null, extra.next ?? null, Date.now(), d.key);
      const s = d.schedule_id ? (this.ctx.db.prepare('SELECT * FROM report_schedules WHERE id=?').get(d.schedule_id) as any) : null;
      if (s && s.status !== 'active') { set('cancelled', { error: 'schedule_' + s.status }); skipped++; continue; }
      const r = this.ctx.db.prepare('SELECT * FROM report_recipients WHERE id=?').get(d.recipient_id) as any;
      const user = r ? await this.ctx.int.identity.getUser(r.user_id) : null;
      const snap = this.ctx.db.prepare('SELECT * FROM report_snapshots WHERE id=?').get(d.snapshot_id) as any;
      const scope = j.parse<Scope>(snap.scope);
      const branchIds = scope.type === 'account' ? null : scope.branchIds;
      if (!r || r.status !== 'confirmed') { set('cancelled', { error: 'recipient_' + (r?.status ?? 'missing') }); skipped++; continue; }
      if (!user || user.accountId !== snap.account_id || !this.recipientAllowed(user, branchIds)) { set('skipped', { error: 'recipient_not_authorized' }); skipped++; continue; }
      const data = j.parse<ReportData>(snap.data);
      const lines = this.summaryLines(data);
      const title = `تقرير مفتاح ${FREQ_LABEL[snap.frequency] || ''}`.trim() + ` — ${data.scopeLabel}`;
      const url = `${this.ctx.cfg.reports.publicUrl}/reports/${snap.id}`;
      const stop = `${this.ctx.cfg.reports.publicUrl}/r/stop/${this.stopToken(r.id)}`;
      try {
        const res = r.channel === 'whatsapp'
          ? await this.ctx.int.messaging.sendWhatsAppTemplate({ to: user.phone!, template: 'miftah_fuel_report_v1', language: 'ar', params: [title, data.period.label, ...lines.slice(0, 4)], buttonUrl: url }, d.key)
          : await this.ctx.int.messaging.sendEmail({ to: user.email!, subject: `${title} (${data.period.label})`, text: `${lines.join('\n')}\n\nلإيقاف استلام هذا التقرير: ${stop}`, buttonUrl: url, buttonLabel: 'عرض التقرير الكامل' }, d.key);
        set('sent', { messageId: res.messageId }); sent++;
      } catch (e) {
        if (e instanceof AmbiguousOutcomeError) {
          const m = await this.ctx.int.messaging.getMessage(d.key).catch(() => null);
          if (m) { set('sent', { messageId: m.messageId }); sent++; continue; }
        }
        if (e instanceof BusinessRuleError || d.attempts + 1 >= this.ctx.cfg.reports.maxDeliveryAttempts) { set('failed', { error: (e as Error).message.slice(0, 120) }); failed++; continue; }
        set('retry', { error: (e as Error).message.slice(0, 120), next: Date.now() + Math.min(3600_000, 30_000 * 2 ** d.attempts) });
      }
    }
    return { sent, failed, skipped };
  }

  // ---------------- إدارة الإرسال (لوحة الطوارئ) ----------------
  /** التسليمات للوحة الإدارة: بلا أرقام جوال أو إيميلات، والمستلم باسمه فقط */
  async adminDeliveries(filter: 'all' | 'stalled' = 'all', limit = 100) {
    const where = filter === 'stalled' ? "WHERE d.status IN ('retry','failed') OR (d.status='pending' AND d.created_at < ?)" : 'WHERE d.created_at > ?';
    const arg = filter === 'stalled' ? Date.now() - 15 * 60_000 : 0;
    const rows = this.ctx.db.prepare(`SELECT d.key, d.schedule_id, d.channel, d.status, d.attempts, d.error, d.next_attempt_at, d.created_at, d.updated_at, d.message_id, r.user_id, s.account_id, s.frequency
      FROM report_deliveries d LEFT JOIN report_recipients r ON r.id=d.recipient_id LEFT JOIN report_schedules s ON s.id=d.schedule_id ${where} ORDER BY d.updated_at DESC LIMIT ?`).all(arg, limit) as any[];
    const out = [];
    for (const r of rows) {
      const u = r.user_id ? await this.ctx.int.identity.getUser(r.user_id).catch(() => null) : null;
      out.push({ key: r.key, scheduleId: r.schedule_id, accountId: r.account_id, frequency: r.frequency, channel: r.channel, status: r.status, attempts: r.attempts, reason: r.error, nextAttemptAt: r.next_attempt_at, createdAt: r.created_at, updatedAt: r.updated_at, delivered: !!r.message_id, recipient: u?.name ?? '—' });
    }
    return out;
  }
  deliveryCounts(since = Date.now() - 86_400_000) {
    const rows = this.ctx.db.prepare('SELECT status, COUNT(*) c FROM report_deliveries WHERE updated_at > ? GROUP BY status').all(since) as any[];
    const c = Object.fromEntries(rows.map((r) => [r.status, r.c])) as Record<string, number>;
    const stalled = (this.ctx.db.prepare("SELECT COUNT(*) c FROM report_deliveries WHERE status IN ('retry','failed') OR (status='pending' AND created_at < ?)").get(Date.now() - 15 * 60_000) as any).c;
    return { sent: c.sent ?? 0, pending: (c.pending ?? 0) + (c.retry ?? 0) + (c.sending ?? 0), failed: c.failed ?? 0, skipped: (c.skipped ?? 0) + (c.cancelled ?? 0), stalled };
  }
  /**
   * إعادة إرسال تسليم متعثر بلا تكرار: نسأل مزوّد الرسائل بالمفتاح أولًا؛ إن كانت الرسالة وصلت نسجلها «مرسلة» ولا نعيد.
   * وإلا نعيد ضبط المحاولات ونرسل بالمفتاح نفسه (متساوي الأثر).
   */
  async adminRetry(key: string) {
    const d = this.ctx.db.prepare('SELECT * FROM report_deliveries WHERE key=?').get(key) as any;
    if (!d) throw new AppError(404, 'not_found', 'التسليم غير موجود');
    if (d.status === 'sent') return { key, status: 'sent', duplicatePrevented: true };
    if (!['retry', 'failed', 'pending'].includes(d.status)) throw new AppError(409, 'not_retryable', 'هذا التسليم لا يُعاد (ملغى أو المستلم غير مخوّل)');
    const m = await this.ctx.int.messaging.getMessage(key).catch(() => null);
    if (m) {
      this.ctx.db.prepare("UPDATE report_deliveries SET status='sent', message_id=?, error=NULL, updated_at=? WHERE key=?").run(m.messageId, Date.now(), key);
      return { key, status: 'sent', duplicatePrevented: true };
    }
    this.ctx.db.prepare("UPDATE report_deliveries SET status='retry', attempts=0, next_attempt_at=NULL, error=NULL, updated_at=? WHERE key=?").run(Date.now(), key);
    const r = await this.processDeliveries(Date.now(), key);
    const after = this.ctx.db.prepare('SELECT status, error FROM report_deliveries WHERE key=?').get(key) as any;
    return { key, status: after.status, reason: after.error, paused: (r as any).paused ?? false, duplicatePrevented: false };
  }

  // ---------------- الحسابات المتوقفة ----------------
  /** يبدأ تحقق الهوية لطلب تقرير فترة الاستخدام: مالك أو مدير الحساب فقط، برمز على الجوال المسجّل */
  async suspendedStart(u: PortalUser, sessionId: string) {
    const info = await this.accountInfo(u.accountId);
    if (info?.status !== 'suspended') throw new AppError(409, 'not_suspended', 'الحساب فعّال، استخدم تقارير مفتاح من حسابك');
    if (!(u.role === 'owner' || u.role === 'admin')) throw new AppError(403, 'forbidden', 'طلب تقرير الحساب المتوقف لمالك الحساب أو مديره فقط');
    if (Date.now() - (info.suspendedAt ?? 0) > this.ctx.cfg.reports.suspendedAccessMonths * 30 * DAY) throw new AppError(403, 'access_expired', 'انتهت مدة إتاحة التقارير للحساب المتوقف. تواصل مع الدعم');
    if (!u.phone) throw new AppError(422, 'no_phone', 'لا يوجد جوال مسجّل. تواصل مع الدعم');
    const r = await this.ctx.int.verification.start({ channel: 'sms', target: u.phone, purpose: 'suspended_report', sessionId, draftId: 'acct:' + u.accountId });
    if (!r.ok) throw new AppError(429, r.reason, 'انتظر قليلًا قبل طلب رمز جديد', { retryAfter: r.retryAfter });
    const range = await this.ctx.int.reporting.dataRange(u.accountId);
    return { challengeId: r.challengeId, expiresIn: r.expiresIn, phoneMasked: '•••• ' + u.phone.slice(-4), usage: { from: range.from, to: Math.min(range.to ?? info.suspendedAt!, info.suspendedAt!) } };
  }
  async suspendedVerify(u: PortalUser, sessionId: string, input: { challengeId: string; code: string; from?: number; to?: number }) {
    const info = await this.accountInfo(u.accountId);
    if (info?.status !== 'suspended' || !(u.role === 'owner' || u.role === 'admin') || !u.phone) throw new AppError(403, 'forbidden', 'غير مسموح');
    const res = await this.ctx.int.verification.check({ challengeId: String(input.challengeId), code: String(input.code ?? ''), sessionId, draftId: 'acct:' + u.accountId, purpose: 'suspended_report', target: u.phone });
    if (res !== 'approved') throw new AppError(422, 'otp_' + res, res === 'expired' ? 'انتهت صلاحية الرمز' : res === 'max_attempts' ? 'تجاوزت عدد المحاولات' : 'الرمز غير صحيح');
    const range = await this.ctx.int.reporting.dataRange(u.accountId);
    const susp = info.suspendedAt ?? Date.now();
    const earliest = Math.max(range.from ?? susp, susp - this.ctx.cfg.reports.historyMonths * 30 * DAY);
    const p = { from: Math.max(earliest, Number(input.from) || earliest), to: Math.min(susp + DAY, Number(input.to) || susp + DAY) };
    const sc = await this.resolveScope(u, { type: 'account' });
    const data = await this.compute(u.accountId, 'custom', p, sc.branchIds, sc.label, sc.branches);
    data.comparison = null;
    const id = this.saveSnapshot(u.accountId, u.id, null, 'custom', { type: 'account' }, data);
    audit(this.ctx, { opRef: id, actor: u.id, accountId: u.accountId, action: 'report.suspended_usage', status: 'ok' });
    return { id, data, summary: this.summaryLines(data) };
  }
}
