/**
 * مسارات بوابة الإدارة (/api/admin/*). كل مسار يتحقق من الصلاحية في الخادم.
 * أوامر الإيقاف والتحويل والاستعادة: أول طلب يعيد «الأثر» (عدد الطلبات الجارية وما يتوقف وما يستمر)،
 * ولا يُنفَّذ الأمر إلا بطلب ثانٍ فيه confirm=true وسبب مكتوب، ويُسجَّل من نفّذ ولماذا والأثر.
 */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError, type Ctx } from '../services/context.js';
import { adminAudit, can, permsOf, requireReason, ROLE_LABEL, securityEvent, type Perm, type Staff, type StaffService } from '../services/staff.js';
import { FEATURES, SERVICES, type Controls, type Feature, type Health, type Incidents, type ServiceKey } from '../services/ops.js';
import type { Board, ImpactAction } from '../services/board.js';
import type { CasesService } from '../services/cases.js';
import type { DocumentService } from '../services/documents.js';
import type { ReportsService } from '../services/reports.js';
import type { ManagedContent, ContentKind } from '../services/content.js';
import { assistReport } from '../services/assist.js';
import { journeyReport } from '../services/metrics.js';

const COOKIE = 'mft_staff';
const TTL = 8 * 3_600_000;

type Deps = { ctx: Ctx; staff: StaffService; controls: Controls; health: Health; incidents: Incidents; board: Board; cases: CasesService; docs: DocumentService; reports: ReportsService; content: ManagedContent };

export function registerAdminRoutes(app: FastifyInstance, d: Deps) {
  const { ctx } = d;
  const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? (req.body as Record<string, any>) : {});
  const tries = new Map<string, number[]>();

  /** رمز الموظف: المعرّف ووقت الإصدار، موقّع بسر الخادم ويُرفض بعد ٨ ساعات */
  const current = (req: FastifyRequest): Staff | null => {
    const raw = req.cookies[COOKIE];
    const un = raw ? req.unsignCookie(raw) : null;
    if (!un?.valid || !un.value) return null;
    const [id, ts] = un.value.split('|');
    if (!id || !(Date.now() - Number(ts) < TTL)) return null;
    const s = d.staff.get(id);
    return s && s.active ? s : null;
  };
  const requireStaff = (req: FastifyRequest, perm: Perm) => {
    const s = current(req);
    if (!s) throw new AppError(401, 'staff_login', 'سجّل دخولك لبوابة الإدارة');
    if (!can(s, perm)) {
      securityEvent(ctx, 'access_denied', s.id, `${req.method} ${req.url.split('?')[0]} (${perm})`, req.ip);
      throw new AppError(403, 'forbidden', 'لا تملك صلاحية هذا الإجراء');
    }
    return s;
  };
  /** أمر حساس: بدون confirm يعيد الأثر فقط */
  const guarded = async (req: FastifyRequest, reply: FastifyReply, perm: Perm, impact: ImpactAction, run: (s: Staff, reason: string, imp: any) => Promise<unknown> | unknown) => {
    const s = requireStaff(req, perm);
    const b = body(req);
    const imp = d.board.impact(impact);
    if (b.confirm !== true) return reply.status(200).send({ needsConfirm: true, impact: imp });
    const reason = requireReason(b.reason);
    const result = await run(s, reason, imp);
    return { done: true, impact: imp, result };
  };

  // ---------------- الدخول ----------------
  app.post('/api/admin/login', async (req, reply) => {
    const b = body(req);
    const ip = req.ip, now = Date.now();
    const arr = (tries.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
    if (arr.length >= 8) { securityEvent(ctx, 'login_failed', String(b.staffId ?? '').slice(0, 20) || null, 'rate_limited', ip); throw new AppError(429, 'rate_limited', 'محاولات كثيرة، حاول بعد ١٠ دقائق'); }
    const s = d.staff.get(String(b.staffId ?? ''));
    // البيئة التجريبية: اختيار موظف تجريبي بلا كلمة مرور. الإنتاج: مفتاح لكل موظف (بصمته فقط في الإعدادات) إلى أن يُربط الدخول الموحد
    let ok = !!s && s.active;
    if (ok && !ctx.cfg.demoMode) {
      const keys = parseKeys(process.env.MIFTAH_STAFF_KEYS);
      const want = keys[s!.id];
      const got = crypto.createHash('sha256').update(String(b.key ?? '')).digest('hex');
      ok = !!want && want.length === got.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got));
    }
    if (!ok) {
      arr.push(now); tries.set(ip, arr);
      securityEvent(ctx, 'login_failed', String(b.staffId ?? '').slice(0, 20) || null, 'bad_credentials', ip);
      throw new AppError(401, 'bad_login', 'بيانات الدخول غير صحيحة');
    }
    reply.setCookie(COOKIE, `${s!.id}|${now}`, { path: '/', httpOnly: true, sameSite: 'strict', secure: ctx.cfg.secureCookies, signed: true, maxAge: TTL / 1000 });
    securityEvent(ctx, 'login', s!.id, 'ok', ip);
    return { staff: view(s!) };
  });
  app.post('/api/admin/logout', async (_req, reply) => { reply.clearCookie(COOKIE, { path: '/' }); return { ok: true }; });
  app.get('/api/admin/me', async (req) => {
    const s = current(req);
    return { staff: s ? view(s) : null, demoMode: ctx.cfg.demoMode, demoStaff: ctx.cfg.demoMode ? d.staff.list().filter((x) => x.active).map(view) : [] };
  });

  // ---------------- لوحة الطوارئ ----------------
  app.get('/api/admin/board', async (req) => {
    const s = requireStaff(req, 'dashboard.view');
    const snap = d.board.snapshot();
    // المراقبة ترى الأرقام والحالة؛ الأمان والتكلفة لمن يملك صلاحيتها
    return { ...snap, security: can(s, 'audit.view') ? snap.security : null, ai: can(s, 'cost.view') ? snap.ai : { ...snap.ai, providers: snap.ai.providers.map((p) => ({ ...p, costTodayUsd: undefined, costMonthUsd: undefined })), spentTodayUsd: undefined, monthUsd: undefined } };
  });
  app.post('/api/admin/health/check', async (req) => { requireStaff(req, 'dashboard.view'); await d.health.checkAll(); d.board.evaluate(); return d.health.snapshot(); });
  app.post('/api/admin/impact', async (req) => { requireStaff(req, 'dashboard.view'); return d.board.impact(body(req) as ImpactAction); });

  app.post('/api/admin/controls/feature', async (req, reply) => {
    const b = body(req);
    const f = String(b.feature) as Feature;
    if (!(f in FEATURES)) throw new AppError(404, 'unknown_feature', 'ميزة غير معروفة');
    const on = b.on === true;
    return guarded(req, reply, 'controls.toggle', { kind: 'feature', feature: f, on }, async (s, reason, imp) => {
      d.controls.setFeature(s, f, on, reason, imp);
      // عند استئناف القراءة لا نعيد القراءة تلقائيًا: الموظف يختار «أعد تشغيل القراءة» بعد التأكد من التعافي
      if (on && f === 'reports_send') void d.reports.processDeliveries().catch(() => {});
      d.board.evaluate();
      return { feature: f, on };
    });
  });
  app.post('/api/admin/controls/maintenance', async (req, reply) => {
    const b = body(req);
    const on = b.on === true;
    return guarded(req, reply, 'maintenance', { kind: 'maintenance', on }, (s, reason, imp) => { d.controls.setMaintenance(s, on, b.message, reason, imp); return d.controls.maintenance(); });
  });
  app.post('/api/admin/controls/ai', async (req, reply) => {
    const p = String(body(req).preference ?? '');
    if (!['auto', 'openai', 'claude'].includes(p)) throw new AppError(422, 'bad_provider', 'مزوّد غير معروف');
    return guarded(req, reply, 'ai.route', { kind: 'ai', preference: p }, (s, reason, imp) => { d.controls.setAiPreference(s, p as any, reason, imp); return { preference: p }; });
  });
  app.get('/api/admin/reading/affected', async (req) => { requireStaff(req, 'journeys.view'); return { gate: d.docs.readingGate(), affected: d.board.affectedByReading() }; });
  /** إعادة تشغيل خطوة القراءة وحدها لكل المستندات المحفوظة — لا يمس ما نجح سابقًا */
  app.post('/api/admin/reading/resume', async (req, reply) => {
    return guarded(req, reply, 'controls.toggle', { kind: 'resume_reading' }, async (s, reason) => {
      const gate = d.docs.readingGate();
      if (gate) throw new AppError(409, 'reading_paused', `القراءة ما زالت متوقفة: ${gate}`);
      const pending = d.docs.pendingReads();
      let read = 0, other = 0;
      for (const p of pending) {
        const r: any = await d.docs.reprocess(p.id).catch(() => null);
        if (r?.status === 'read') read++; else other++;
      }
      adminAudit(ctx, s, 'reading.resume', { reason, impact: { documents: pending.length, read, needsReview: other }, result: 'ok' });
      d.board.evaluate();
      return { documents: pending.length, read, needsReview: other, requests: [...new Set(pending.map((p) => p.ref))] };
    });
  });
  app.post('/api/admin/incidents/:id/ack', async (req) => {
    const s = requireStaff(req, 'incidents.ack');
    d.incidents.ack(s, (req.params as any).id, requireReason(body(req).reason));
    return { ok: true };
  });
  /** محاكاة تعطل خدمة — البيئة التجريبية فقط */
  app.post('/api/admin/simulate', async (req, reply) => {
    if (!ctx.cfg.demoMode && process.env.MIFTAH_ALLOW_SIMULATE !== '1') throw new AppError(404, 'not_found', 'غير موجود');
    const b = body(req);
    const svc = String(b.service) as ServiceKey;
    if (!(svc in SERVICES)) throw new AppError(404, 'unknown_service', 'خدمة غير معروفة');
    const down = b.down === true;
    return guarded(req, reply, 'simulate', { kind: 'simulate', service: svc, down }, async (s, reason, imp) => {
      d.health.simulate(svc, down);
      adminAudit(ctx, s, down ? 'simulate.outage' : 'simulate.recover', { target: svc, reason, impact: imp, result: 'ok' });
      await d.health.checkAll();
      d.board.evaluate();
      return { service: svc, down };
    });
  });

  // ---------------- طلبات العملاء ----------------
  app.get('/api/admin/cases', async (req) => {
    const s = requireStaff(req, 'cases.view');
    const q = req.query as any;
    return { cases: d.cases.list(s, { only: q.only, q: q.q }), staff: d.staff.list().filter((x) => x.active && can(x, 'cases.work')).map(view) };
  });
  app.get('/api/admin/cases/:ref', async (req) => d.cases.detail(requireStaff(req, 'cases.view'), (req.params as any).ref, req.ip));
  app.post('/api/admin/cases/:ref/claim', async (req) => d.cases.claim(requireStaff(req, 'cases.claim'), (req.params as any).ref, String(body(req).note ?? '') || undefined));
  app.post('/api/admin/cases/:ref/assign', async (req) => {
    const s = requireStaff(req, 'cases.assign');
    const b = body(req);
    return d.cases.assign(s, (req.params as any).ref, String(b.staffId ?? ''), requireReason(b.reason), d.staff.get(String(b.staffId ?? '')));
  });
  app.post('/api/admin/cases/:ref/release', async (req) => d.cases.release(requireStaff(req, 'cases.work'), (req.params as any).ref, requireReason(body(req).reason)));
  app.post('/api/admin/cases/:ref/field', async (req) => {
    const b = body(req);
    return d.cases.editField(requireStaff(req, 'cases.work'), (req.params as any).ref, String(b.key ?? ''), String(b.value ?? ''), requireReason(b.reason));
  });
  app.post('/api/admin/cases/:ref/retry-reading', async (req) => d.cases.retryReading(requireStaff(req, 'steps.retry'), (req.params as any).ref, requireReason(body(req).reason)));
  app.post('/api/admin/cases/:ref/notify', async (req) => { const b = body(req); return d.cases.notify(requireStaff(req, 'cases.work'), (req.params as any).ref, String(b.code ?? ''), requireReason(b.reason)); });
  app.post('/api/admin/cases/:ref/resolve', async (req) => d.cases.resolve(requireStaff(req, 'cases.work'), (req.params as any).ref, requireReason(body(req).reason)));

  // ---------------- التقارير والإرسال ----------------
  app.get('/api/admin/deliveries', async (req) => {
    requireStaff(req, 'reports.view');
    const f = (req.query as any).filter === 'stalled' ? 'stalled' : 'all';
    const schedules = ctx.db.prepare("SELECT status, COUNT(*) c FROM report_schedules GROUP BY status").all() as any[];
    return { counts: d.reports.deliveryCounts(), schedules: Object.fromEntries(schedules.map((r) => [r.status, r.c])), sendingOn: d.controls.feature('reports_send'), deliveries: await d.reports.adminDeliveries(f) };
  });
  app.post('/api/admin/deliveries/retry', async (req) => {
    const s = requireStaff(req, 'reports.retry');
    const b = body(req);
    const reason = requireReason(b.reason);
    const r = await d.reports.adminRetry(String(b.key ?? ''));
    adminAudit(ctx, s, 'delivery.retry', { target: String(b.key), reason, impact: r, result: r.status });
    return r;
  });

  // ---------------- المحتوى ----------------
  app.get('/api/admin/content', async (req) => { requireStaff(req, 'dashboard.view'); return d.content.list((req.query as any).kind as ContentKind | undefined); });
  app.post('/api/admin/content', async (req) => {
    const s = requireStaff(req, 'content.edit');
    const b = body(req);
    return d.content.propose(s, { id: b.id ? String(b.id) : undefined, kind: b.kind, data: b.data ?? {}, note: requireReason(b.note) });
  });
  app.post('/api/admin/content/decide', async (req) => {
    const s = requireStaff(req, 'content.approve');
    const b = body(req);
    return d.content.decide(s, String(b.id ?? ''), Number(b.version), b.approve === true, String(b.note ?? ''));
  });

  // ---------------- التكلفة والأداء ----------------
  app.get('/api/admin/performance', async (req) => {
    requireStaff(req, 'cost.view');
    const a = assistReport(ctx);
    const jr = journeyReport(ctx);
    return {
      firstUsefulReply: a.firstUseful, complete: a.complete, directResolution: a.withoutAi, byResolution: a.byResolution,
      fallback: a.fallback, providers: a.providers, conversations: a.conversations, ai: d.board.ai(),
      journeys: { targetSeconds: jr.targetSeconds, started: jr.started, completed: jr.completed, withinTargetRate: jr.withinTargetRate, p50Ms: jr.p50Ms, p90Ms: jr.p90Ms, completedWithoutSupportRate: jr.completedWithoutSupportRate, stepAverages: jr.stepAverages },
    };
  });

  // ---------------- الموظفون والسجل ----------------
  app.get('/api/admin/staff', async (req) => {
    const s = requireStaff(req, 'dashboard.view');
    return { staff: d.staff.list().map(view), canManage: can(s, 'staff.manage'), roles: ROLE_LABEL };
  });
  app.patch('/api/admin/staff/:id', async (req) => {
    const s = requireStaff(req, 'staff.manage');
    const b = body(req);
    return view(d.staff.update(s, (req.params as any).id, { role: b.role, active: typeof b.active === 'boolean' ? b.active : undefined }, requireReason(b.reason))!);
  });
  app.get('/api/admin/audit', async (req) => {
    requireStaff(req, 'audit.view');
    const rows = ctx.db.prepare('SELECT * FROM admin_audit ORDER BY at DESC LIMIT 200').all() as any[];
    const names = new Map(d.staff.list().map((x) => [x.id, x.name]));
    return {
      entries: rows.map((r) => ({ at: r.at, staff: names.get(r.staff_id) ?? r.staff_id, role: r.role, action: r.action, target: r.target, reason: r.reason, impact: r.impact ? JSON.parse(r.impact) : null, result: r.result })),
      security: ctx.db.prepare('SELECT at, kind, actor, detail FROM security_events ORDER BY at DESC LIMIT 100').all(),
    };
  });

  return { current };
}

const view = (s: Staff) => ({ id: s.id, name: s.name, role: s.role, roleLabel: ROLE_LABEL[s.role], active: s.active, perms: permsOf(s) });
function parseKeys(raw?: string): Record<string, string> {
  try { return raw ? JSON.parse(raw) : {}; } catch { return {}; }
}
