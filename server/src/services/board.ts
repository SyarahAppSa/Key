/**
 * لوحة الطوارئ: تجمع صحة الخدمات، مسار العملاء والطلبات المتوقفة، الذكاء الاصطناعي، الإرسال، والأمان.
 * لا تعرض رموز تحقق أو أسرارًا أو محتوى مستندات أو بيانات تواصل: أرقام ومراجع طلبات وأسباب فقط.
 */
import type { Ctx } from './context.js';
import type { Controls, Health, Incidents, Signal, Feature } from './ops.js';
import { FEATURES, SERVICES } from './ops.js';
import type { CasesService } from './cases.js';
import type { DocumentService } from './documents.js';
import type { ReportsService } from './reports.js';
import type { AssistService } from './assist.js';
import { providerKind } from '../ai/router.js';

const FUNNEL: [string, string][] = [
  ['بدأ التسجيل', 'journey_started'], ['قُرئت المستندات', 'document_read'], ['أكّد المراجعة', 'review_confirmed'],
  ['تحقق من الجوال', 'phone_verified'], ['فُتح الحساب', 'account_opened'], ['حُفظت أول مركبة', 'first_vehicle_saved'],
];

export type ImpactAction = { kind: 'feature'; feature: Feature; on: boolean } | { kind: 'maintenance'; on: boolean } | { kind: 'ai'; preference: string } | { kind: 'resume_reading' } | { kind: 'simulate'; service: string; down: boolean };

export class Board {
  constructor(private ctx: Ctx, private deps: { controls: Controls; health: Health; incidents: Incidents; cases: CasesService; docs: DocumentService; reports: ReportsService; assist: AssistService; staffName: (id: string) => string | null }) {}

  /** الإشارات التي تتحول إلى حوادث (مشكلة واحدة = حادثة واحدة مهما تكررت) */
  signals(now = Date.now()): Signal[] {
    const { health, cases, docs, reports, assist } = this.deps;
    const a = this.ctx.cfg.admin;
    const out: Signal[] = [];
    for (const c of health.snapshot(now)) if (c.state === 'down') out.push({ key: `svc:${c.key}`, service: c.key, title: `${c.label}: متوقفة`, severity: 'critical', detail: c.detail });
    const otpFails = (this.ctx.db.prepare("SELECT COUNT(*) c FROM journey_events WHERE event='otp_failed' AND at > ?").get(now - 15 * 60_000) as any).c;
    if (otpFails >= a.otpFailAlertCount) out.push({ key: 'otp_failures', service: 'verification', title: `ارتفاع فشل رموز التحقق (${otpFails} خلال ١٥ دقيقة)`, severity: 'warning' });
    const stuck = cases.openRows(now).filter((r) => r.stuck).length;
    if (stuck >= a.stuckAlertCount) out.push({ key: 'stuck_registrations', title: `تراكم طلبات تسجيل متوقفة (${stuck})`, severity: 'warning' });
    const st = assist.status();
    if (st.dailyCostCapUsd > 0 && st.spentTodayUsd >= st.dailyCostCapUsd * a.aiCostAlertRatio)
      out.push({ key: 'ai_cost_cap', service: 'openai', title: `تكلفة الذكاء الاصطناعي اليوم ${Math.round((st.spentTodayUsd / st.dailyCostCapUsd) * 100)}٪ من السقف`, severity: st.spentTodayUsd >= st.dailyCostCapUsd ? 'critical' : 'warning' });
    const backlog = docs.pendingReads().length;
    if (backlog) out.push({ key: 'reading_backlog', service: 'reading', title: `${backlog} مستند محفوظ بانتظار القراءة`, severity: 'warning' });
    const stalled = reports.deliveryCounts().stalled;
    if (stalled) out.push({ key: 'reports_stalled', service: 'whatsapp', title: `${stalled} تقرير متعثر الإرسال`, severity: 'warning' });
    return out;
  }
  evaluate(now = Date.now()) { this.deps.incidents.apply(this.signals(now), now); }

  funnel(days = 7) {
    const since = Date.now() - days * 86_400_000;
    const steps = FUNNEL.map(([label, ev]) => ({ label, count: (this.ctx.db.prepare('SELECT COUNT(DISTINCT draft_id) c FROM journey_events WHERE event=? AND at > ?').get(ev, since) as any).c as number }));
    return { days, steps };
  }

  ai() {
    const { assist, controls, health } = this.deps;
    const dayStart = Date.now() - 86_400_000;
    const m = new Date(); const monthStart = Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), 1);
    const per = (since: number) => this.ctx.db.prepare(`SELECT provider, model, COUNT(*) n, SUM(outcome='ok') ok, SUM(outcome NOT IN ('ok','skipped_open_circuit','aborted')) err, SUM(fallback) fb,
      AVG(ttft_ms) ttft, SUM(cost_usd) cost FROM ai_calls WHERE at > ? GROUP BY provider, model`).all(since) as any[];
    const month = new Map(per(monthStart).map((r) => [`${r.provider}:${r.model}`, r.cost ?? 0]));
    const breakers = assist.router.breakerState() as Record<string, string>;
    const providers = assist.router.providers.map((p) => {
      const kind = providerKind(p);
      const r = per(dayStart).find((x) => x.provider === p.name && x.model === p.model);
      const key = p.name === 'demo' ? p.model : p.name;
      return {
        kind, label: kind === 'openai' ? 'OpenAI' : 'Claude', model: p.model, simulated: p.name === 'demo',
        breaker: breakers[key] ?? 'closed', down: health.isDown(kind),
        requestsToday: r?.n ?? 0, errorRate: r?.n ? Math.round(((r.err ?? 0) / r.n) * 1000) / 10 : null, fallbacksToday: r?.fb ?? 0,
        avgFirstTokenMs: r?.ttft ? Math.round(r.ttft) : null,
        costTodayUsd: Number((r?.cost ?? 0).toFixed(4)), costMonthUsd: Number((month.get(`${p.name}:${p.model}`) ?? 0).toFixed(4)),
      };
    });
    const reqs = this.ctx.db.prepare("SELECT COUNT(*) n, SUM(used_ai=0) direct, SUM(fallback) fb FROM assist_requests WHERE at > ? AND outcome != 'aborted'").get(dayStart) as any;
    const st = assist.status();
    return {
      preference: controls.aiPreference(), order: assist.router.ordered().map((p) => providerKind(p)), providers,
      today: { requests: reqs.n ?? 0, directRate: reqs.n ? Math.round(((reqs.direct ?? 0) / reqs.n) * 1000) / 10 : null, fallbacks: reqs.fb ?? 0 },
      spentTodayUsd: st.spentTodayUsd, dailyCostCapUsd: st.dailyCostCapUsd,
      monthUsd: Number([...month.values()].reduce((a, b) => a + b, 0).toFixed(4)),
    };
  }

  security(hours = 24) {
    const since = Date.now() - hours * 3_600_000;
    const counts = Object.fromEntries((this.ctx.db.prepare('SELECT kind, COUNT(*) c FROM security_events WHERE at > ? GROUP BY kind').all(since) as any[]).map((r) => [r.kind, r.c]));
    // محاولات الدخول المتكررة: حسب الحساب المستهدف (المعرّف فقط)
    const repeated = (this.ctx.db.prepare("SELECT actor, COUNT(*) c, MAX(at) last FROM security_events WHERE kind='login_failed' AND at > ? GROUP BY actor HAVING c >= 3 ORDER BY c DESC LIMIT 10").all(since) as any[])
      .map((r) => ({ actor: r.actor ?? 'غير معروف', count: r.c, lastAt: r.last }));
    const denied = (this.ctx.db.prepare("SELECT actor, detail, at FROM security_events WHERE kind='access_denied' AND at > ? ORDER BY at DESC LIMIT 10").all(since) as any[])
      .map((r) => ({ staff: this.deps.staffName(r.actor) ?? r.actor, detail: r.detail, at: r.at }));
    const changes = (this.ctx.db.prepare("SELECT at, staff_id, role, action, target, reason FROM admin_audit WHERE action IN ('feature.pause','feature.resume','maintenance.on','maintenance.off','ai.route','staff.update','simulate.outage','simulate.recover','reading.resume') ORDER BY at DESC LIMIT 15").all() as any[])
      .map((r) => ({ at: r.at, staff: this.deps.staffName(r.staff_id) ?? r.staff_id, role: r.role, action: r.action, target: r.target, reason: r.reason }));
    return { loginFailed: counts.login_failed ?? 0, accessDenied: counts.access_denied ?? 0, logins: counts.login ?? 0, repeated, denied, changes };
  }

  snapshot() {
    const { controls, health, incidents, cases, docs, reports } = this.deps;
    const open = cases.openRows();
    const stuck = open.filter((r) => r.stuck);
    return {
      at: Date.now(), healthIntervalMs: health.intervalMs,
      services: health.snapshot(),
      controls: {
        features: (Object.keys(FEATURES) as Feature[]).map((f) => ({ key: f, label: FEATURES[f], on: controls.feature(f) })),
        maintenance: controls.maintenance(), aiPreference: controls.aiPreference(),
      },
      incidents: incidents.list(30).map((i) => ({ id: i.id, key: i.key, service: i.service, title: i.title, severity: i.severity, status: i.status, count: i.count, firstAt: i.first_at, lastAt: i.last_at, ackedBy: i.acked_by ? this.deps.staffName(i.acked_by) ?? i.acked_by : null, resolvedAt: i.resolved_at })),
      journeys: {
        funnel: this.funnel(), inProgress: open.length, stuckCount: stuck.length,
        stuck: stuck.slice(0, 25).map((r) => ({ ref: r.ref, step: r.step, stoppedMinutes: r.stoppedMinutes, reason: r.reason, action: r.action, actionLabel: r.actionLabel, assignee: r.assignee?.name ?? null, handoffRef: r.handoffRef })),
      },
      reading: { pending: docs.pendingReads().length, affected: this.affectedByReading() },
      ai: this.ai(),
      reports: { ...reports.deliveryCounts() },
      security: this.security(),
    };
  }

  /** الطلبات المتأثرة بتوقف القراءة: مرجع الطلب وعدد مستنداته المحفوظة ومنذ متى */
  affectedByReading() {
    const by = new Map<string, { ref: string; documents: number; since: number }>();
    for (const r of this.deps.docs.pendingReads()) {
      const x = by.get(r.ref) ?? { ref: r.ref, documents: 0, since: r.created_at };
      x.documents++; x.since = Math.min(x.since, r.created_at); by.set(r.ref, x);
    }
    return [...by.values()].sort((a, b) => a.since - b.since);
  }

  /** أثر الأمر قبل تنفيذه: عدد الطلبات الجارية وما الذي يتوقف وما الذي يستمر */
  impact(a: ImpactAction) {
    const now = Date.now();
    const open = this.deps.cases.openRows(now);
    const recent = open.filter((r) => now - r.lastActivityAt < 2 * 3_600_000);
    const at = (steps: string[]) => recent.filter((r) => steps.includes(r.next)).length;
    const pendingDeliveries = this.deps.reports.deliveryCounts().pending;
    const schedules = (this.ctx.db.prepare("SELECT COUNT(*) c FROM report_schedules WHERE status='active'").get() as any).c as number;
    const aiLastHour = (this.ctx.db.prepare('SELECT COUNT(*) c FROM assist_requests WHERE at > ?').get(now - 3_600_000) as any).c as number;
    const base = { inProgress: recent.length, openTotal: open.length };
    if (a.kind === 'feature') {
      const f = a.feature;
      const m: Record<Feature, { affected: number; stops: string; continues: string; onResume: string }> = {
        registration: { affected: 0, stops: 'بدء طلبات تسجيل جديدة', continues: 'الطلبات الجارية تكمل كالمعتاد، وبقية الخدمات تعمل', onResume: 'يعود زر «ابدأ التسجيل»' },
        uploads: { affected: at(['upload', 'processing']), stops: 'رفع مستندات جديدة', continues: 'المستندات المرفوعة محفوظة، والمراجعة والتحقق وفتح الحساب تعمل', onResume: 'يرفع العميل من نفس الخطوة' },
        reading: { affected: at(['upload', 'processing']) + this.deps.docs.pendingReads().length, stops: 'قراءة المستندات آليًا (تُحفظ وتنتظر)', continues: 'الرفع مستمر والملفات محفوظة؛ لا يعيد العميل الرفع', onResume: 'أعد تشغيل القراءة للمستندات المحفوظة من اللوحة' },
        reports_send: { affected: pendingDeliveries, stops: 'إرسال التقارير بالواتساب والإيميل', continues: `تُجهز التقارير في موعدها (${schedules} جدول فعّال) وتبقى بانتظار الإرسال`, onResume: 'تُرسل المعلقة مرة واحدة لكل مستلم' },
        assist_ai: { affected: aiLastHour, stops: 'ردود النماذج (OpenAI وClaude)', continues: 'الإجابات المباشرة من الأنظمة والقواعد والبطاقات', onResume: 'تعود ردود النماذج' },
      };
      const x = m[f];
      return a.on ? { ...base, action: `استئناف ${FEATURES[f]}`, affected: x.affected, stops: null, continues: x.onResume } : { ...base, action: `إيقاف ${FEATURES[f]}`, affected: x.affected, stops: x.stops, continues: x.continues };
    }
    if (a.kind === 'maintenance') return a.on
      ? { ...base, action: 'تفعيل وضع الصيانة', affected: recent.length, stops: 'أي تعديل من العملاء (رفع، تأكيد، تحقق، إرسال)', continues: 'الطلبات محفوظة في خطوتها، ويظهر للعميل نص الصيانة، ولوحة الإدارة تعمل', pendingDeliveries }
      : { ...base, action: 'إنهاء وضع الصيانة', affected: recent.length, stops: null, continues: 'يكمل العملاء من نفس الخطوة' };
    if (a.kind === 'ai') {
      const ai = this.ai();
      return { ...base, action: a.preference === 'auto' ? 'العودة للترتيب الأساسي' : `تحويل الردود إلى ${a.preference === 'openai' ? 'OpenAI' : 'Claude'}`, affected: aiLastHour, stops: null, continues: 'الطلبات الجارية تكمل، والتحويل يسري على الطلبات الجديدة', currentOrder: ai.order, providers: ai.providers.map((p) => ({ kind: p.kind, down: p.down, breaker: p.breaker })) };
    }
    if (a.kind === 'resume_reading') return { ...base, action: 'إعادة تشغيل القراءة للمستندات المحفوظة', affected: this.deps.docs.pendingReads().length, stops: null, continues: 'المستندات المقروءة سابقًا لا تُمس، ولا يعيد أحد الرفع', requests: this.affectedByReading().length };
    return { ...base, action: a.down ? `محاكاة تعطل ${SERVICES[a.service as keyof typeof SERVICES] ?? a.service}` : 'إنهاء المحاكاة', affected: recent.length, stops: a.down ? 'الخدمة المحددة (بيئة تجريبية فقط)' : null, continues: 'بقية الخدمات' };
  }
}
