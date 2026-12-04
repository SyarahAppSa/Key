import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fstatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, type Config } from './config.js';
import { openDb } from './db.js';
import { DemoCore } from './integrations/demo/core.js';
import { DemoVerification } from './integrations/demo/verification.js';
import { TesseractOcr } from './integrations/ocr.js';
import { ClamdScanner, SignatureScanner } from './integrations/scanner.js';
import { BusinessRuleError, type Integrations } from './integrations/ports.js';
import { AppError, type Ctx } from './services/context.js';
import { SessionService, type Session } from './services/sessions.js';
import { JourneyService } from './services/journey.js';
import { DocumentService } from './services/documents.js';
import { RegistrationService } from './services/registration.js';
import { FleetService } from './services/fleet.js';
import { FleetOpsService } from './services/fleetops.js';
import { requireUser, assertCan, visibleBranchIds, can } from './services/authz.js';
import { buildTemplate, parseUpload } from './services/excel.js';
import { interpret, AssistService, assistReport } from './services/assist.js';
import type { LlmProvider } from './ai/providers.js';
import { journeyReport, track } from './services/metrics.js';
import { audit } from './services/audit.js';
import { REDACT_PATHS } from './util/redact.js';
import { registerRegistrationExtras } from './routes/registration-extras.js';
import { registerReportsRoutes } from './routes/reports.js';
import { ReportsService } from './services/reports.js';
import { DemoReporting, DemoMessaging, DemoNetwork, DemoContent, DemoBilling } from './integrations/demo/extras.js';

declare module 'fastify' { interface FastifyRequest { sess: Session | null } }

export async function buildApp(opts: { config?: Config; integrations?: Partial<Integrations>; logger?: boolean; aiProviders?: LlmProvider[] } = {}) {
  const cfg = opts.config ?? loadConfig();
  const db = openDb(cfg.dbFile);
  const core = new DemoCore(cfg.dbFile === ':memory:' ? ':memory:' : path.join(cfg.dataDir, 'core-demo.db'));
  const verification = new DemoVerification(db, cfg);
  const ocr = cfg.ocr.provider === 'tesseract' && (await TesseractOcr.available()) ? new TesseractOcr() : null;
  const demoMessaging = new DemoMessaging(core, cfg.reports.whatsappTemplates);
  const int: Integrations = {
    registration: core.registration, identity: core.identity, fleet: core.fleet, verification, ocr,
    reporting: new DemoReporting(core), messaging: demoMessaging, network: new DemoNetwork(), content: new DemoContent(), billing: new DemoBilling(core),
    scanner: cfg.scanner.clamdHost ? new ClamdScanner(cfg.scanner.clamdHost, cfg.scanner.clamdPort) : new SignatureScanner(),
    ...opts.integrations,
  };
  const app = Fastify({
    logger: opts.logger === false ? false : { level: process.env.LOG_LEVEL || 'info', redact: { paths: REDACT_PATHS, censor: '[محجوب]' } },
    bodyLimit: 1024 * 1024, trustProxy: true,
  });
  const ctx: Ctx = { cfg, db, int, log: app.log as any };
  const sessions = new SessionService(ctx);
  const journey = new JourneyService(ctx);
  const documents = new DocumentService(ctx, journey);
  const registration = new RegistrationService(ctx, journey, sessions);
  const fleet = new FleetService(ctx, journey);
  const reports = new ReportsService(ctx);
  const assist = new AssistService(ctx, opts.aiProviders, reports);
  const fleetOps = new FleetOpsService(ctx);
  const recovered = fleet.recoverInterrupted();
  if (recovered) app.log.warn({ recovered }, 'interrupted batches marked for retry');

  await app.register(cookie, { secret: cfg.secret });
  await app.register(multipart, { limits: { fileSize: cfg.upload.maxBytes + 1, files: 1, fields: 5 } });

  const COOKIE = 'mft_sid';
  app.decorateRequest('sess', null);
  app.addHook('onRequest', async (req) => {
    const raw = req.cookies[COOKIE];
    const un = raw ? req.unsignCookie(raw) : null;
    req.sess = un?.valid ? sessions.get(un.value) : null;
    // حماية CSRF لطلبات التعديل: ترويسة مخصصة لا ترسلها النماذج العابرة للمواقع
    if (req.url.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-miftah'] !== '1')
      throw new AppError(403, 'csrf', 'طلب غير مسموح');
  });
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'");
    if (_req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    return payload;
  });
  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    if (err instanceof BusinessRuleError) return reply.status(422).send({ error: { code: err.code, message: err.message } });
    if (err.code === 'FST_REQ_FILE_TOO_LARGE') return reply.status(413).send({ error: { code: 'too_large', message: 'حجم الملف كبير' } });
    if (err.validation || err.statusCode === 400) return reply.status(400).send({ error: { code: 'bad_request', message: 'طلب غير صالح' } });
    req.log.error({ err: { message: err.message, stack: err.stack } }, 'unhandled');
    return reply.status(500).send({ error: { code: 'internal', message: 'حدث خطأ غير متوقع. بياناتك محفوظة، حاول مجددًا' } });
  });

  const ensureSession = (req: FastifyRequest, reply: FastifyReply) => {
    if (req.sess) return req.sess;
    const s = sessions.create();
    reply.setCookie(COOKIE, s.id, { path: '/', httpOnly: true, sameSite: 'lax', secure: cfg.secureCookies, signed: true, maxAge: 60 * 60 * 24 * 14 });
    req.sess = s;
    return s;
  };
  const needSession = (req: FastifyRequest) => { if (!req.sess) throw new AppError(401, 'no_session', 'انتهت الجلسة'); return req.sess; };
  const flagFor = (s: Session | null, accountId?: string | null) =>
    cfg.flag.enabled && (cfg.flag.rollout === 'all' || !!s?.pilot || (!!accountId && cfg.flag.pilotAccounts.includes(accountId)));
  const requireFlag = (s: Session | null, accountId?: string | null) => { if (!flagFor(s, accountId)) throw new AppError(404, 'feature_disabled', 'الميزة غير متاحة، استخدم التسجيل المعتاد'); };
  const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? (req.body as Record<string, any>) : {});
  const draftOf = (req: FastifyRequest) => { const s = needSession(req); requireFlag(s); return { s, d: journey.owned(s.id, (req.params as any).id) }; };
  const user = async (req: FastifyRequest) => { const u = await requireUser(ctx, req.sess?.user_id); requireFlag(req.sess, u.accountId); return u; };

  // ---------------- عام ----------------
  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/config/public', async (req) => ({
    demoMode: cfg.demoMode, miftahAvailable: flagFor(req.sess, req.sess?.account_id), rollout: cfg.flag.rollout,
    upload: { maxBytes: cfg.upload.maxBytes, maxPages: cfg.upload.maxPages, maxFiles: cfg.upload.maxFilesPerDraft, accept: ['application/pdf', 'image/jpeg', 'image/png'] },
    emailVerificationRequired: cfg.registration.emailVerificationRequired, ocr: !!int.ocr, journeyTargetSeconds: cfg.journeyTargetSeconds,
  }));
  app.post('/api/pilot', async (req, reply) => {
    const code = String(body(req).code ?? '');
    if (!cfg.flag.pilotCodes.includes(code)) throw new AppError(404, 'bad_code', 'رمز التجربة غير صحيح');
    const s = ensureSession(req, reply); sessions.setPilot(s.id);
    return { ok: true };
  });
  app.get('/api/me', async (req) => {
    const s = req.sess;
    const u = s?.user_id ? await int.identity.getUser(s.user_id) : null;
    const branches = u ? await int.fleet.listBranches(u.accountId) : [];
    return {
      user: u ? { id: u.id, name: u.name, role: u.role, accountId: u.accountId, branches: branches.filter((b) => visibleBranchIds(u, branches).includes(b.id)).map((b) => ({ id: b.id, code: b.code, name: b.name, canWrite: can(u, 'fleet.write', b.id) })), canWrite: u.role !== 'viewer', canManageBranches: can(u, 'branches.write') } : null,
      accountStatus: u ? core.accountStatus(u.accountId) : null,
      miftahAvailable: flagFor(s, u?.accountId ?? null),
    };
  });

  // ---------------- رحلة التسجيل ----------------
  app.post('/api/drafts', async (req, reply) => {
    const s = ensureSession(req, reply); requireFlag(s);
    return journey.view(journey.create(s.id));
  });
  app.get('/api/drafts/current', async (req) => {
    if (!req.sess) return { draft: null };
    const d = journey.latestForSession(req.sess.id);
    return { draft: d ? journey.view(d) : null };
  });
  app.get('/api/drafts/:id', async (req) => journey.view(draftOf(req).d));
  app.post('/api/drafts/:id/documents', async (req) => {
    const { d } = draftOf(req);
    const file = await req.file();
    if (!file) throw new AppError(400, 'no_file', 'أرفق ملفًا');
    const buffer = await file.toBuffer().catch((e) => { if (e.code === 'FST_REQ_FILE_TOO_LARGE') return null; throw e; });
    const replace = (req.query as any).replace as string | undefined;
    const doc = await documents.upload(d, { filename: file.filename, buffer: buffer ?? Buffer.alloc(cfg.upload.maxBytes + 1), truncated: !buffer || file.file.truncated }, replace);
    return { document: doc, draft: journey.view(journey.load(d.id)!) };
  });
  app.delete('/api/drafts/:id/documents/:docId', async (req) => {
    const { d } = draftOf(req);
    await documents.remove(d, (req.params as any).docId);
    return journey.view(journey.load(d.id)!);
  });
  app.patch('/api/drafts/:id/fields', async (req) => {
    const { d } = draftOf(req);
    return journey.view(await journey.updateFields(d, body(req)));
  });
  app.post('/api/drafts/:id/review/confirm', async (req) => {
    const { d } = draftOf(req);
    return journey.view(journey.confirm(d, String(body(req).hash ?? '')));
  });
  app.post('/api/drafts/:id/verification/send', async (req) => {
    const { s, d } = draftOf(req);
    return registration.sendCode(s.id, d, body(req).channel === 'email' ? 'email' : 'sms');
  });
  app.post('/api/drafts/:id/verification/check', async (req) => {
    const { s, d } = draftOf(req);
    const b = body(req);
    const r = await registration.checkCode(s.id, d, b.channel === 'email' ? 'email' : 'sms', String(b.challengeId ?? ''), String(b.code ?? ''));
    return { ...r, draft: journey.view(journey.load(d.id)!) };
  });
  app.post('/api/drafts/:id/submit', async (req) => {
    const { s, d } = draftOf(req);
    const r = await registration.submit(s.id, d);
    return { ...r, draft: journey.view(journey.load(d.id)!) };
  });
  app.post('/api/drafts/:id/support', async (req) => {
    const { d } = draftOf(req);
    track(ctx, d.id, 'support_requested');
    return { ref: d.ref, message: `مرجع طلبك ${d.ref}. شاركه مع فريق الدعم ليكمل معك من آخر خطوة.` };
  });
  app.post('/api/drafts/:id/classic', async (req) => {
    const { d } = draftOf(req);
    track(ctx, d.id, 'classic_path');
    return { url: '/register/classic' };
  });
  app.post('/api/resume/start', async (req, reply) => {
    const s = ensureSession(req, reply); requireFlag(s);
    const b = body(req);
    return registration.resumeStart(s.id, String(b.ref ?? ''), String(b.phone ?? ''));
  });
  app.post('/api/resume/verify', async (req) => {
    const s = needSession(req);
    const b = body(req);
    return registration.resumeVerify(s.id, String(b.ref ?? ''), String(b.phone ?? ''), String(b.challengeId ?? ''), String(b.code ?? ''));
  });
  app.post('/api/assist/interpret', async (req) => {
    const s = req.sess;
    const u = s?.user_id ? await int.identity.getUser(s.user_id) : null;
    const caps = await int.fleet.getCapabilities(u?.accountId ?? '');
    return interpret(String(body(req).text ?? ''), caps);
  });
  /**
   * المحادثة بالبث (SSE): ack فوري، ثم delta للنص، ثم result ببطاقة تحقق منها الخادم.
   * إغلاق العميل للاتصال يلغي طلب المزوّد فورًا.
   */
  app.post('/api/assist/stream', async (req, reply) => {
    const s = ensureSession(req, reply);
    const u = s.user_id ? await int.identity.getUser(s.user_id) : null;
    requireFlag(s, u?.accountId);
    const b = body(req);
    const ac = new AbortController();
    let finished = false;
    reply.hijack();
    const raw = reply.raw;
    // إغلاق الاتصال من العميل (وليس انتهاء قراءة الطلب) يلغي استدعاء المزوّد
    raw.on('close', () => { if (!finished) ac.abort(); });
    const cookies = reply.getHeader('set-cookie');
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', ...(cookies ? { 'Set-Cookie': cookies as any } : {}),
    });
    raw.flushHeaders?.();
    const send = (event: string, data: unknown) => { if (!raw.destroyed) raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    try {
      await assist.handle({ text: String(b.text ?? ''), sessionId: s.id, user: u, step: String(b.step ?? 'portal').slice(0, 40) }, ac.signal, {
        ack: (x) => send('ack', x), delta: (t) => send('delta', { text: t }), result: (x) => send('result', x),
      });
    } catch (e: any) {
      app.log.warn({ err: e?.message }, 'assist_failed');
      send('error', { message: 'تعذر الرد الآن. طلبك محفوظ؛ أعد المحاولة أو كمل من البطاقات مباشرة.' });
    } finally {
      finished = true;
      if (!raw.destroyed) raw.end();
    }
  });
  app.get('/api/assist/status', async () => assist.status());

  // ---------------- البوابة والأسطول ----------------
  app.post('/api/logout', async (req, reply) => { if (req.sess) sessions.bindUser(req.sess.id, null, null); reply.clearCookie(COOKIE, { path: '/' }); return { ok: true }; });
  app.get('/api/fleet/overview', async (req) => {
    const u = await user(req);
    const [caps, branches, vehicles] = await Promise.all([int.fleet.getCapabilities(u.accountId), int.fleet.listBranches(u.accountId), int.fleet.listVehicles(u.accountId)]);
    const vis = visibleBranchIds(u, branches);
    return {
      capabilities: caps, accountStatus: core.accountStatus(u.accountId),
      branches: branches.filter((b) => vis.includes(b.id)).map((b) => ({ ...b, canWrite: can(u, 'fleet.write', b.id) })),
      vehicles: vehicles.filter((v) => vis.includes(v.branchId)),
      permissions: { fleetWrite: u.role !== 'viewer', driversWrite: u.role !== 'viewer', branchesWrite: can(u, 'branches.write') },
    };
  });
  app.post('/api/fleet/branches', async (req) => {
    const u = await user(req);
    assertCan(u, 'branches.write');
    const b = body(req);
    const code = String(b.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    const name = String(b.name ?? '').trim().slice(0, 60);
    if (code.length < 2 || name.length < 2) throw new AppError(422, 'bad_branch', 'أدخل رمز الفرع واسمه');
    const br = await int.fleet.createBranch(u.accountId, { code, name }, `branch:${u.accountId}:${code}`);
    audit(ctx, { actor: u.id, accountId: u.accountId, action: 'branch.create', status: 'ok', summary: { code } });
    return br;
  });
  app.get('/api/fleet/templates/:kind', async (req, reply) => {
    const kind = (req.params as any).kind === 'drivers.xlsx' ? 'drivers' : (req.params as any).kind === 'vehicles.xlsx' ? 'vehicles' : null;
    if (!kind) throw new AppError(404, 'not_found', 'قالب غير موجود');
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', `attachment; filename="miftah-${kind}-template.xlsx"`);
    return reply.send(await buildTemplate(kind));
  });
  app.post('/api/fleet/excel/:kind', async (req) => {
    const u = await user(req);
    const kind = (req.params as any).kind === 'drivers' ? 'drivers' : 'vehicles';
    assertCan(u, kind === 'drivers' ? 'drivers.write' : 'fleet.write');
    const file = await req.file();
    if (!file) throw new AppError(400, 'no_file', 'أرفق ملفًا');
    const buf = await file.toBuffer();
    return parseUpload(ctx, u, kind, file.filename, buf);
  });
  app.post('/api/fleet/vehicles/preview', async (req) => {
    const u = await user(req);
    assertCan(u, 'fleet.write');
    if (core.accountStatus(u.accountId) !== 'active') throw new AppError(409, 'account_not_active', 'الحساب قيد المراجعة؛ تُتاح إضافة المركبات بعد التفعيل');
    const b = body(req);
    if (b.draftId) journey.owned(needSession(req).id, b.draftId);
    return fleet.previewVehicles(u, b as any);
  });
  app.post('/api/fleet/drivers/preview', async (req) => {
    const u = await user(req);
    assertCan(u, 'drivers.write');
    return fleet.previewDrivers(u, body(req) as any);
  });
  app.post('/api/fleet/commit', async (req) => {
    const u = await user(req);
    const b = body(req);
    return fleet.commit(u, String(b.previewId ?? ''), String(b.hash ?? ''));
  });
  app.get('/api/fleet/batches/:id', async (req) => fleet.batch(await user(req), (req.params as any).id));
  app.post('/api/fleet/batches/:id/retry', async (req) => fleet.retry(await user(req), (req.params as any).id));

  // ---------------- المرحلة الثالثة: متابعة الأسطول ----------------
  app.post('/api/fleet/ops/limits/preview', async (req) => { const b = body(req); return fleetOps.previewLimits(await user(req), { branchId: b.branchId ?? null, vehicleIds: Array.isArray(b.vehicleIds) ? b.vehicleIds.map(String) : [], policy: b.policy ?? {} }); });
  app.post('/api/fleet/ops/move/preview', async (req) => { const b = body(req); return fleetOps.previewMove(await user(req), { vehicleIds: Array.isArray(b.vehicleIds) ? b.vehicleIds.map(String) : [], targetBranchId: String(b.targetBranchId ?? ''), onConflict: b.onConflict === 'cap' || b.onConflict === 'skip' ? b.onConflict : undefined }); });
  app.post('/api/fleet/ops/commit', async (req) => { const b = body(req); return fleetOps.commit(await user(req), String(b.previewId ?? ''), String(b.hash ?? '')); });
  app.get('/api/fleet/vehicles/:id/refuel-explanation', async (req) => fleetOps.explainRefuel(await user(req), (req.params as any).id));

  // ---------------- القياس ----------------
  app.get('/api/metrics/journeys', async (req) => {
    const token = process.env.MIFTAH_METRICS_TOKEN;
    if (!cfg.demoMode && (!token || req.headers['x-metrics-token'] !== token)) throw new AppError(404, 'not_found', 'غير موجود');
    return journeyReport(ctx);
  });
  app.get('/api/metrics/assist', async (req) => {
    const token = process.env.MIFTAH_METRICS_TOKEN;
    if (!cfg.demoMode && (!token || req.headers['x-metrics-token'] !== token)) throw new AppError(404, 'not_found', 'غير موجود');
    return { ...assistReport(ctx), status: assist.status() };
  });

  // ---------------- أدوات البيئة التجريبية ----------------
  if (cfg.demoMode) {
    app.get('/api/demo/users', async () => int.identity.listDemoUsers!());
    app.post('/api/demo/login', async (req, reply) => {
      const u = await int.identity.getUser(String(body(req).userId ?? ''));
      if (!u) throw new AppError(404, 'not_found', 'مستخدم غير موجود');
      const s = ensureSession(req, reply); sessions.bindUser(s.id, u.id, u.accountId);
      return { ok: true };
    });
    app.get('/api/dev/inbox', async () => verification.inbox);
    app.post('/api/dev/reset', async () => { core.reset(); db.exec('DELETE FROM report_deliveries; DELETE FROM report_runs; DELETE FROM report_snapshots; DELETE FROM report_recipients; DELETE FROM report_schedules;'); return { ok: true }; });
    app.get('/api/dev/faults', async () => core.faults.list());
    app.post('/api/dev/faults', async (req) => { const b = body(req); core.faults.inject(String(b.op), b.mode, Number(b.times ?? 1), b.match); return core.faults.list(); });
    app.delete('/api/dev/faults', async () => { core.faults.clear(); return []; });
    /** أعطال المزوّد المحاكى: none | slow | rate_limited | down | break_mid_stream | invalid_json */
    app.post('/api/dev/ai-faults', async (req) => {
      const b = body(req);
      const i = Number(b.index ?? 0);
      if (assist.demo[i]) assist.demo[i].fault = b.mode ?? 'none';
      return assist.demo.map((d) => ({ model: d.model, fault: d.fault }));
    });
  }

  // مسارات التسجيل الإضافية: المصدر في المستند، طلب الورقة، التصوير بالجوال، التحويل لموظف
  registerReportsRoutes(app, { ctx, reports, user, needSession, demoOutbox: int.messaging === demoMessaging ? demoMessaging : null });
  reports.start();
  app.addHook('onClose', async () => reports.stop());
  registerRegistrationExtras(app, { ctx, journey, documents, draftOf });

  // ---------------- الواجهة ----------------
  if (fs.existsSync(cfg.webDist)) {
    await app.register(fstatic, { root: cfg.webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: { code: 'not_found', message: 'غير موجود' } });
      return reply.type('text/html').send(fs.readFileSync(path.join(cfg.webDist, 'index.html')));
    });
  }

  return { app, ctx, core, verification, journey, fleet, sessions, assist, fleetOps, reports, messaging: demoMessaging };
}
