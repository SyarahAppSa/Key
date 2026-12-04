/** مسارات تقارير مفتاح والمحطات */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PortalUser } from '../integrations/ports.js';
import type { ReportsService, Scope } from '../services/reports.js';
import { NetworkService } from '../services/network.js';
import { matchPlace } from '../services/answers.js';
import { AppError, type Ctx } from '../services/context.js';
import type { DemoMessaging } from '../integrations/demo/extras.js';

type Deps = {
  ctx: Ctx; reports: ReportsService;
  user: (req: FastifyRequest) => Promise<PortalUser>;
  needSession: (req: FastifyRequest) => { id: string };
  demoOutbox?: DemoMessaging | null;
};

const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? (req.body as Record<string, any>) : {});
function scopeOf(v: any): Scope {
  if (v && v.type === 'branches' && Array.isArray(v.branchIds)) return { type: 'branches', branchIds: v.branchIds.map(String).slice(0, 50) };
  return { type: 'account' };
}

export function registerReportsRoutes(app: FastifyInstance, d: Deps) {
  const { reports, ctx } = d;
  const network = new NetworkService(ctx);
  const enabled = () => { if (!ctx.cfg.reports.enabled) throw new AppError(404, 'feature_disabled', 'التقارير غير مفعّلة'); };

  app.get('/api/reports/schedules', async (req) => { enabled(); return reports.list(await d.user(req)); });
  app.post('/api/reports/schedules', async (req) => {
    enabled();
    const b = body(req);
    return reports.createSchedule(await d.user(req), {
      frequency: b.frequency, weekday: b.weekday, monthday: b.monthday, time: String(b.time ?? ''), scope: scopeOf(b.scope),
      recipients: Array.isArray(b.recipients) ? b.recipients.slice(0, 20).map((r: any) => ({ userId: String(r.userId), channel: r.channel })) : [],
    });
  });
  app.patch('/api/reports/schedules/:id', async (req) => {
    enabled();
    const b = body(req);
    return reports.update(await d.user(req), (req.params as any).id, {
      status: b.status, frequency: b.frequency, weekday: b.weekday, monthday: b.monthday, time: b.time,
      addRecipients: Array.isArray(b.addRecipients) ? b.addRecipients.slice(0, 20).map((r: any) => ({ userId: String(r.userId), channel: r.channel })) : undefined,
      removeRecipientIds: Array.isArray(b.removeRecipientIds) ? b.removeRecipientIds.map(String) : undefined,
    });
  });
  app.get('/api/reports/recipient-options', async (req) => {
    enabled();
    const q = req.query as any;
    const scope: Scope = q.branchIds ? { type: 'branches', branchIds: String(q.branchIds).split(',').filter(Boolean) } : { type: 'account' };
    return reports.recipientOptions(await d.user(req), scope);
  });
  app.post('/api/reports/now', async (req) => {
    enabled();
    const b = body(req);
    const period = ['today', 'yesterday', 'last_week', 'this_week', 'last_month', 'this_month', 'custom'].includes(b.period) ? b.period : 'last_week';
    return reports.reportNow(await d.user(req), { period, from: Number(b.from), to: Number(b.to), scope: scopeOf(b.scope) });
  });
  app.get('/api/reports/view/:id', async (req) => reports.getSnapshot(await d.user(req), (req.params as any).id));

  // روابط المستلم: تأكيد الاستلام والموافقة، وإيقاف الاستلام (بلا تسجيل دخول، برمز مخصص)
  app.get('/api/reports/confirm/:token', async (req) => reports.peekConfirmation((req.params as any).token));
  app.post('/api/reports/confirm', async (req) => { const b = body(req); return reports.confirmRecipient(String(b.token ?? ''), b.accept !== false); });
  app.post('/api/reports/stop', async (req) => reports.stopRecipient(String(body(req).token ?? '')));

  // الحسابات المتوقفة: تقرير فترة الاستخدام بعد التحقق
  app.post('/api/reports/suspended/start', async (req) => reports.suspendedStart(await d.user(req), d.needSession(req).id));
  app.post('/api/reports/suspended/verify', async (req) => {
    const b = body(req);
    return reports.suspendedVerify(await d.user(req), d.needSession(req).id, { challengeId: b.challengeId, code: b.code, from: b.from, to: b.to });
  });

  // المحطات: من دليل الشبكة مباشرة
  app.get('/api/stations/search', async (req) => {
    const q = req.query as any;
    const { stations } = await network.directory();
    const place = q.place ? matchPlace(String(q.place).slice(0, 80), stations) : null;
    return network.search({ fuel: ['91', '95', 'diesel'].includes(q.fuel) ? q.fuel : null, place, lat: q.lat !== undefined ? Number(q.lat) : undefined, lng: q.lng !== undefined ? Number(q.lng) : undefined, limit: 8 });
  });

  if (ctx.cfg.demoMode) {
    app.get('/api/dev/outbox', async () => d.demoOutbox?.outbox() ?? []);
    /** تشغيل المجدول عند لحظة محددة لتجربة الإرسال دون انتظار الموعد */
    app.post('/api/dev/reports/tick', async (req) => { const at = Number(body(req).at) || Date.now(); return reports.tick(at); });
  }
}
