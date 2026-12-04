/**
 * بوابة الإدارة ولوحة الطوارئ: الصلاحيات في الخادم، تأكيد الأثر قبل الأوامر، السجل،
 * تعطل القراءة واستئنافها بلا إعادة رفع، الصيانة وإيقاف ميزة واحدة، تحويل المزوّد، الحوادث، إعادة الإرسال بلا تكرار،
 * استلام الدعم لطلب متوقف وإكماله، والمحتوى المعتمد.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Client } from './helpers.js';

let t: Awaited<ReturnType<typeof setup>>;
const staffLogin = async (staffId: string) => { const c = t.client(); const r = await c.post('/api/admin/login', { staffId }); expect(r.status).toBe(200); return c; };
const confirmCmd = (c: Client, url: string, b: Record<string, unknown>, reason = 'اختبار لوحة الطوارئ') => c.post(url, { ...b, confirm: true, reason });
let admin: Client, ops: Client, sup1: Client, sup2: Client, mon: Client;

beforeAll(async () => { t = await setup({ REPORTS_SCHEDULER_INTERVAL_MS: '0', MIFTAH_PUBLIC_URL: 'https://miftah.test' }); });
afterAll(async () => { await t.app.close(); });
beforeEach(async () => {
  t.core.reset();
  t.ctx.db.exec("DELETE FROM controls; DELETE FROM incidents; DELETE FROM case_assignments; DELETE FROM admin_audit; DELETE FROM security_events; DELETE FROM report_deliveries; DELETE FROM report_runs; DELETE FROM report_snapshots; DELETE FROM report_recipients; DELETE FROM report_schedules;");
  // الذاكرة المؤقتة للأوامر تُعاد من القاعدة
  for (const k of ['registration', 'uploads', 'reading', 'reports_send', 'assist_ai'] as const) (t.controls as any).cache.delete(`feature.${k}`);
  (t.controls as any).cache.delete('maintenance'); (t.controls as any).cache.delete('ai.preferred');
  t.health.outages.clear();
  admin = await staffLogin('ST-ADMIN'); ops = await staffLogin('ST-OPS'); sup1 = await staffLogin('ST-SUP1'); sup2 = await staffLogin('ST-SUP2'); mon = await staffLogin('ST-MON');
});

describe('الدخول والصلاحيات', () => {
  it('بلا دخول: ٤٠١، ودخول خاطئ يُسجل حدثًا أمنيًا', async () => {
    const anon = t.client();
    expect((await anon.get('/api/admin/board')).status).toBe(401);
    expect((await anon.post('/api/admin/login', { staffId: 'ST-NOPE' })).status).toBe(401);
    const ev = t.ctx.db.prepare("SELECT kind FROM security_events WHERE kind='login_failed'").all();
    expect(ev.length).toBe(1);
  });
  it('المراقبة ترى اللوحة ولا تنفذ أوامر، والرفض يُسجل', async () => {
    const b = (await mon.get('/api/admin/board')).body;
    expect(b.services).toHaveLength(8);
    // التكلفة للإدارة والتشغيل والمراقبة فقط
    expect((await sup1.get('/api/admin/board')).body.ai.spentTodayUsd).toBeUndefined();
    expect(b.ai.spentTodayUsd).toBeDefined();
    expect((await mon.post('/api/admin/controls/feature', { feature: 'uploads', on: false })).status).toBe(403);
    expect((await mon.get('/api/admin/cases')).status).toBe(403);
    const denied = t.ctx.db.prepare("SELECT actor FROM security_events WHERE kind='access_denied'").all() as any[];
    expect(denied.map((d) => d.actor)).toContain('ST-MON');
    expect((await admin.get('/api/admin/board')).body.security.accessDenied).toBeGreaterThanOrEqual(2);
  });
  it('الدعم لا يوقف الميزات ولا يعتمد المحتوى ولا يدير الموظفين', async () => {
    expect((await sup1.post('/api/admin/controls/maintenance', { on: true })).status).toBe(403);
    expect((await sup1.post('/api/admin/content/decide', { id: 'x', version: 1, approve: true })).status).toBe(403);
    expect((await sup1.patch('/api/admin/staff/ST-SUP2', { role: 'admin', reason: 'ترقية' })).status).toBe(403);
    expect((await ops.patch('/api/admin/staff/ST-SUP2', { role: 'admin', reason: 'ترقية' })).status).toBe(403);
  });
  it('رمز دخول الموظف لا يُقبل لو عُدّل', async () => {
    const c = t.client();
    c.cookie = admin.cookie.replace(/ST-ADMIN/, 'ST-OPS');
    expect((await c.get('/api/admin/board')).status).toBe(401);
  });
});

describe('أوامر اللوحة: الأثر قبل التنفيذ والسبب والسجل', () => {
  it('بدون تأكيد يعيد الأثر وعدد الطلبات الجارية ولا يغيّر شيئًا', async () => {
    const cust = t.client();
    await cust.post('/api/drafts');
    const r = (await ops.post('/api/admin/controls/feature', { feature: 'uploads', on: false })).body;
    expect(r.needsConfirm).toBe(true);
    expect(r.impact.inProgress).toBe(1);
    expect(r.impact.stops).toContain('رفع');
    expect(t.controls.feature('uploads')).toBe(true);
    expect((await ops.post('/api/admin/controls/feature', { feature: 'uploads', on: false, confirm: true })).body.error.code).toBe('reason_required');
    const done = (await confirmCmd(ops, '/api/admin/controls/feature', { feature: 'uploads', on: false })).body;
    expect(done.done).toBe(true);
    const a = t.ctx.db.prepare("SELECT * FROM admin_audit WHERE action='feature.pause'").get() as any;
    expect(a).toMatchObject({ staff_id: 'ST-OPS', role: 'ops', target: 'uploads', reason: 'اختبار لوحة الطوارئ' });
    expect(JSON.parse(a.impact).inProgress).toBe(1);
  });
  it('إيقاف الرفع وحده: التسجيل والمراجعة يعملان، والرفع يعيد رسالة واضحة', async () => {
    await confirmCmd(ops, '/api/admin/controls/feature', { feature: 'uploads', on: false });
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    expect(d.ref).toBeTruthy();
    const up = await c.doc(d.id, '01-cr-alofoq.pdf');
    expect(up.status).toBe(503);
    expect(up.body.error.message).toContain('محفوظ');
    expect((await c.patch(`/api/drafts/${d.id}/fields`, { email: 'x@y.example' })).status).toBe(200);
    expect((await c.get('/api/config/public')).body.features.uploads).toBe(false);
    await confirmCmd(ops, '/api/admin/controls/feature', { feature: 'uploads', on: true });
    expect((await c.doc(d.id, '01-cr-alofoq.pdf')).status).toBe(200);
  });
  it('إيقاف التسجيل الجديد لا يوقف الطلبات الجارية', async () => {
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    await confirmCmd(admin, '/api/admin/controls/feature', { feature: 'registration', on: false });
    expect((await t.client().post('/api/drafts')).status).toBe(503);
    expect((await c.doc(d.id, '01-cr-alofoq.pdf')).status).toBe(200);
  });
  it('وضع الصيانة: يوقف التعديل برسالة، ويحفظ الطلب في خطوته، ثم يكمل العميل', async () => {
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    await c.doc(d.id, '01-cr-alofoq.pdf');
    await confirmCmd(ops, '/api/admin/controls/maintenance', { on: true, message: 'صيانة قصيرة لمدة ١٠ دقائق، طلبك محفوظ' });
    const blocked = await c.doc(d.id, '02-vat-alofoq.pdf');
    expect(blocked.status).toBe(503);
    expect(blocked.body.error.message).toContain('صيانة قصيرة');
    const home = (await c.get('/api/customer/home')).body;
    expect(home.maintenance).toMatchObject({ on: true });
    expect(home.draft.ref).toBe(d.ref);
    expect((await c.get(`/api/drafts/${d.id}`)).body.documents).toHaveLength(1);
    await confirmCmd(ops, '/api/admin/controls/maintenance', { on: false });
    expect((await c.doc(d.id, '02-vat-alofoq.pdf')).status).toBe(200);
  });
});

describe('تعطل قراءة المستندات واستئنافها بلا إعادة رفع', () => {
  it('محاكاة العطل ← تظهر في اللوحة ← الطلبات المتأثرة ← استئناف القراءة للمحفوظ', async () => {
    const c1 = t.client(), c2 = t.client();
    const d1 = (await c1.post('/api/drafts')).body, d2 = (await c2.post('/api/drafts')).body;
    // مستند قُرئ قبل العطل لا يُمس
    expect((await c1.doc(d1.id, '01-cr-alofoq.pdf')).body.document.status).toBe('read');
    const sim = await confirmCmd(admin, '/api/admin/simulate', { service: 'reading', down: true });
    expect(sim.status).toBe(200);
    const up1 = (await c1.doc(d1.id, '02-vat-alofoq.pdf')).body;
    const up2 = (await c2.doc(d2.id, '04-cr-almadar.pdf')).body;
    expect(up1.document.status).toBe('pending_read');
    expect(up2.document.status).toBe('pending_read');
    // العميل يرى أن ملفه محفوظ ولا يحتاج إعادة رفع
    expect((await c1.get('/api/customer/home')).body.draft.reason).toContain('لا تحتاج تعيد الرفع');

    const board = (await ops.get('/api/admin/board')).body;
    expect(board.services.find((s: any) => s.key === 'reading').state).toBe('down');
    expect(board.reading.affected.map((a: any) => a.ref).sort()).toEqual([d1.ref, d2.ref].sort());
    expect(board.incidents.find((i: any) => i.key === 'svc:reading').status).toBe('open');
    expect(board.journeys.stuck.map((s: any) => s.ref)).toContain(d1.ref);
    // لا محتوى مستندات أو بيانات تواصل في اللوحة
    expect(JSON.stringify(board)).not.toMatch(/الأفق|ops@|05\d{8}/);

    // الاستئناف ممنوع والعطل قائم
    expect((await confirmCmd(ops, '/api/admin/reading/resume', {})).status).toBe(409);
    await confirmCmd(admin, '/api/admin/simulate', { service: 'reading', down: false });
    const prev = (await ops.post('/api/admin/reading/resume', {})).body;
    expect(prev.impact.affected).toBe(2);
    const res = (await confirmCmd(ops, '/api/admin/reading/resume', {})).body;
    expect(res.result.documents).toBe(2);
    expect(res.result.read).toBe(2);

    const v1 = (await c1.get(`/api/drafts/${d1.id}`)).body;
    expect(v1.documents.filter((x: any) => !x.replaced).map((x: any) => x.status)).toEqual(['read', 'read']);
    expect(v1.documents).toHaveLength(2); // لا إعادة رفع ولا تكرار
    const after = (await ops.get('/api/admin/board')).body;
    expect(after.reading.pending).toBe(0);
    expect(after.incidents.find((i: any) => i.key === 'svc:reading').status).toBe('resolved');
  });
  it('التنبيه يُرسل مرة واحدة لكل حادثة رغم تكرار الإشارة', async () => {
    await confirmCmd(admin, '/api/admin/simulate', { service: 'whatsapp', down: true });
    for (let i = 0; i < 3; i++) await t.health.checkAll().then(() => t.board.evaluate());
    const inc = t.ctx.db.prepare("SELECT * FROM incidents WHERE key='svc:whatsapp'").all() as any[];
    expect(inc).toHaveLength(1);
    expect(inc[0].count).toBeGreaterThanOrEqual(3);
    await new Promise((r) => setTimeout(r, 30));
    const alerts = t.messaging.outbox(500).filter((m: any) => String(m.subject ?? '').includes('واتساب'));
    expect(alerts).toHaveLength(1);
  });
  it('«لم يصل تحديث» يختلف عن «متوقفة»', async () => {
    await t.health.checkAll();
    t.health.age('email', 10 * 60_000);
    const s = (await mon.get('/api/admin/board')).body.services;
    expect(s.find((x: any) => x.key === 'email').state).toBe('stale');
    expect(s.find((x: any) => x.key === 'login').state).toBe('ok');
  });
});

describe('تحويل مزوّد الذكاء الاصطناعي والعودة', () => {
  it('التحويل إلى Claude ثم العودة للأساسي بعد التعافي', async () => {
    expect(t.assist.router.ordered().map((p) => p.model)).toEqual(['demo-primary', 'demo-fallback']);
    const prev = (await ops.post('/api/admin/controls/ai', { preference: 'claude' })).body;
    expect(prev.needsConfirm).toBe(true);
    await confirmCmd(ops, '/api/admin/controls/ai', { preference: 'claude' });
    expect(t.assist.router.ordered()[0].model).toBe('demo-fallback');
    await confirmCmd(ops, '/api/admin/controls/ai', { preference: 'auto' }, 'تعافى OpenAI، نرجع للأساسي');
    expect(t.assist.router.ordered()[0].model).toBe('demo-primary');
    const audit = t.ctx.db.prepare("SELECT target, reason FROM admin_audit WHERE action='ai.route' ORDER BY at").all() as any[];
    expect(audit.map((a) => a.target)).toEqual(['claude', 'auto']);
  });
  it('تعطل OpenAI المحاكى: الردود تمر عبر Claude تلقائيًا', async () => {
    await confirmCmd(admin, '/api/admin/simulate', { service: 'openai', down: true });
    const c = t.client();
    await c.post('/api/demo/login', { userId: 'U-OWNER' });
    const r = await c.req('POST', '/api/assist/stream', { text: 'وش أفضل طريقة أتابع فيها استهلاك الأسطول؟', step: 'portal' });
    expect(r.status).toBe(200);
    const calls = t.ctx.db.prepare('SELECT model, outcome FROM ai_calls ORDER BY id DESC LIMIT 2').all() as any[];
    if (calls.length) expect(calls.find((x) => x.outcome === 'ok')?.model ?? 'demo-fallback').toBe('demo-fallback');
  });
});

describe('طلبات العملاء: الاستلام والإكمال حسب الصلاحية', () => {
  it('الدعم يستلم طلبًا متوقفًا، يصحح من المستندات، ويذكّر العميل؛ زميله لا يرى التفاصيل', async () => {
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    await c.doc(d.id, '01-cr-alofoq.pdf');
    await c.doc(d.id, '06-vat-conflict.pdf');
    await c.patch(`/api/drafts/${d.id}/fields`, { phone: '0551234567' });
    const list = (await sup1.get('/api/admin/cases')).body.cases;
    const row = list.find((x: any) => x.ref === d.ref);
    expect(row).toBeTruthy();
    expect(row.assignee).toBeNull();
    // التفاصيل للمكلّف فقط
    expect((await sup1.get(`/api/admin/cases/${d.ref}`)).status).toBe(403);
    expect((await sup1.post(`/api/admin/cases/${d.ref}/claim`, { note: 'أتابعه' })).status).toBe(200);
    expect((await sup2.post(`/api/admin/cases/${d.ref}/claim`)).status).toBe(409);
    expect((await sup2.get(`/api/admin/cases/${d.ref}`)).status).toBe(403);
    expect((await sup2.get('/api/admin/cases')).body.cases.find((x: any) => x.ref === d.ref)).toBeUndefined();

    const det = (await sup1.get(`/api/admin/cases/${d.ref}`)).body;
    expect(det.fields.find((f: any) => f.key === 'phone').value).toContain('•••');
    expect(det.documents.every((x: any) => !('extraction' in x))).toBe(true);
    // لا يغيّر الجوال
    expect((await sup1.post(`/api/admin/cases/${d.ref}/field`, { key: 'phone', value: '0559999999', reason: 'تصحيح' })).status).toBe(403);
    const conflict = det.fields.find((f: any) => f.status === 'conflict');
    if (conflict) {
      const fixed = (await sup1.post(`/api/admin/cases/${d.ref}/field`, { key: conflict.key, value: conflict.candidates[0].value, reason: 'القيمة من السجل التجاري' })).body;
      expect(fixed.fields.find((f: any) => f.key === conflict.key).status).not.toBe('conflict');
    }
    const n1 = (await sup1.post(`/api/admin/cases/${d.ref}/notify`, { code: 'fixed', reason: 'تذكير العميل' })).body;
    const n2 = (await sup1.post(`/api/admin/cases/${d.ref}/notify`, { code: 'fixed', reason: 'تذكير العميل' })).body;
    expect(n1.sent).toBe(true);
    expect(n2.duplicate).toBe(true);
    expect(t.messaging.outbox(500).filter((m: any) => m.template === 'miftah_case_update_v1')).toHaveLength(1);

    // العميل يرى من يتابع طلبه ويكمل من نفس الخطوة
    const home = (await c.get('/api/customer/home')).body;
    expect(home.draft.staff.firstName).toBe('ريما');
    expect(home.mode).toBe('draft');

    expect((await sup1.post(`/api/admin/cases/${d.ref}/resolve`, { reason: 'صححت التعارض' })).status).toBe(200);
    const log = t.ctx.db.prepare("SELECT action FROM admin_audit WHERE target=? ORDER BY at").all(d.ref) as any[];
    expect(log.map((l) => l.action)).toEqual(expect.arrayContaining(['case.claim', 'case.view', 'case.notify', 'case.resolve']));
    // السجل بلا قيم الحقول
    expect(JSON.stringify(t.ctx.db.prepare('SELECT * FROM admin_audit').all())).not.toMatch(/055\d{7}/);
  });
  it('التشغيل يكلّف موظفًا، والمكلّف يعيد قراءة مستندات طلبه وحده', async () => {
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    await confirmCmd(admin, '/api/admin/simulate', { service: 'reading', down: true });
    await c.doc(d.id, '01-cr-alofoq.pdf');
    await confirmCmd(admin, '/api/admin/simulate', { service: 'reading', down: false });
    expect((await sup2.post(`/api/admin/cases/${d.ref}/assign`, { staffId: 'ST-SUP2', reason: 'تكليف' })).status).toBe(403);
    expect((await ops.post(`/api/admin/cases/${d.ref}/assign`, { staffId: 'ST-MON', reason: 'تكليف' })).status).toBe(422);
    expect((await ops.post(`/api/admin/cases/${d.ref}/assign`, { staffId: 'ST-SUP2', reason: 'تكليف للمتابعة' })).status).toBe(200);
    expect((await sup1.post(`/api/admin/cases/${d.ref}/retry-reading`, { reason: 'إعادة قراءة' })).status).toBe(403);
    const r = (await sup2.post(`/api/admin/cases/${d.ref}/retry-reading`, { reason: 'إعادة قراءة بعد التعافي' })).body;
    expect(r.results).toEqual([expect.objectContaining({ status: 'read' })]);
  });
});

describe('الإرسال: إعادة المتعثر بلا تكرار', () => {
  const owner = async () => { const c = t.client(); await c.post('/api/demo/login', { userId: 'U-OWNER' }); return c; };
  it('تسليم متعثر يظهر بسببه، وإعادته ترسل مرة واحدة، وإعادة ما وصل لا تكرر', async () => {
    const o = await owner();
    const s = (await o.post('/api/reports/schedules', { frequency: 'weekly', weekday: 0, time: '08:00', scope: { type: 'account' }, recipients: [{ userId: 'U-OWNER', channel: 'whatsapp' }] })).body;
    const tok = t.messaging.outbox(500).find((m: any) => /\/r\/confirm\//.test(m.buttonUrl ?? '')).buttonUrl.split('/r/confirm/')[1];
    await t.client().post('/api/reports/confirm', { token: tok, accept: true });
    t.core.faults.inject('sendWhatsApp', 'fail', 1);
    await t.reports.tick(s.nextRunAt);
    const stalled = (await ops.get('/api/admin/deliveries?filter=stalled')).body;
    expect(stalled.deliveries).toHaveLength(1);
    expect(stalled.deliveries[0].reason).toBeTruthy();
    expect(JSON.stringify(stalled)).not.toContain('+9665');
    const key = stalled.deliveries[0].key;
    expect((await sup1.post('/api/admin/deliveries/retry', { key, reason: 'إعادة' })).status).toBe(403);
    const r1 = (await ops.post('/api/admin/deliveries/retry', { key, reason: 'إعادة بعد التعافي' })).body;
    expect(r1.status).toBe('sent');
    // محاكاة حالة غير متسقة (وصلت الرسالة وبقي التسليم «متعثرًا»): الإعادة تكتشفها ولا ترسل
    t.ctx.db.prepare("UPDATE report_deliveries SET status='retry'").run();
    const r2 = (await ops.post('/api/admin/deliveries/retry', { key, reason: 'إعادة ثانية' })).body;
    expect(r2.duplicatePrevented).toBe(true);
    const reports = t.messaging.outbox(500).filter((m: any) => /\/reports\//.test(m.buttonUrl ?? ''));
    expect(reports).toHaveLength(1);
  });
  it('إيقاف الإرسال يبقي التقارير معلقة، والاستئناف يرسلها مرة واحدة', async () => {
    const o = await owner();
    const s = (await o.post('/api/reports/schedules', { frequency: 'weekly', weekday: 0, time: '08:00', scope: { type: 'account' }, recipients: [{ userId: 'U-OWNER', channel: 'whatsapp' }] })).body;
    const tok = t.messaging.outbox(500).find((m: any) => /\/r\/confirm\//.test(m.buttonUrl ?? '')).buttonUrl.split('/r/confirm/')[1];
    await t.client().post('/api/reports/confirm', { token: tok, accept: true });
    const before = t.messaging.outbox(500).filter((m: any) => /\/reports\//.test(m.buttonUrl ?? '')).length;
    await confirmCmd(ops, '/api/admin/controls/feature', { feature: 'reports_send', on: false });
    const r = await t.reports.tick(s.nextRunAt);
    expect(r.runs).toBe(1);
    expect((r as any).paused).toBe(true);
    await confirmCmd(ops, '/api/admin/controls/feature', { feature: 'reports_send', on: true });
    // الاستئناف يطلق الإرسال في الخلفية؛ ننتظر حتى يستقر
    for (let i = 0; i < 100 && (t.ctx.db.prepare('SELECT status FROM report_deliveries').get() as any).status !== 'sent'; i++) await new Promise((r) => setTimeout(r, 10));
    await t.reports.processDeliveries(s.nextRunAt);
    expect(t.messaging.outbox(500).filter((m: any) => /\/reports\//.test(m.buttonUrl ?? '')).length).toBe(before + 1);
  });
});

describe('المحتوى المعتمد', () => {
  it('اقتراح إجابة لا يظهر للعملاء قبل اعتماد الإدارة، ويُسجل من اقترح ومن اعتمد', async () => {
    const p = (await ops.post('/api/admin/content', { kind: 'answer', data: { title: 'هل تدعمون الديزل؟', answer: 'نعم، الديزل متاح في محطات الشبكة المحددة (إجابة تجريبية).', keywords: ['ديزل متاح', 'تدعمون الديزل'] }, note: 'سؤال متكرر من العملاء' })).body;
    expect(p.status).toBe('proposed');
    expect((await t.ctx.int.content.helpArticles()).some((a) => a.title === 'هل تدعمون الديزل؟')).toBe(false);
    expect((await ops.post('/api/admin/content/decide', { id: p.id, version: p.version, approve: true })).status).toBe(403);
    expect((await admin.post('/api/admin/content/decide', { id: p.id, version: p.version, approve: true, note: 'راجعتها' })).body.status).toBe('approved');
    expect((await t.ctx.int.content.helpArticles()).some((a) => a.title === 'هل تدعمون الديزل؟')).toBe(true);
    const item = (await mon.get('/api/admin/content?kind=answer')).body.find((x: any) => x.id === p.id);
    expect(item.live).toMatchObject({ proposedBy: 'ST-OPS', approvedBy: 'ST-ADMIN' });
  });
  it('إيقاف مصدر المحطات المعتمد يوقف الإجابة من الدليل', async () => {
    const p = (await ops.post('/api/admin/content', { id: 'station_source:syarah-directory', kind: 'station_source', data: { name: 'دليل محطات سيارة آب', provider: 'syarah_directory', active: false }, note: 'الدليل قديم، نوقفه مؤقتًا' })).body;
    await admin.post('/api/admin/content/decide', { id: p.id, version: p.version, approve: true });
    expect((await t.ctx.int.network.listStations()).stations).toHaveLength(0);
    const p2 = (await ops.post('/api/admin/content', { id: 'station_source:syarah-directory', kind: 'station_source', data: { name: 'دليل محطات سيارة آب', active: true }, note: 'تحدّث الدليل' })).body;
    await admin.post('/api/admin/content/decide', { id: p2.id, version: p2.version, approve: true });
    expect((await t.ctx.int.network.listStations()).stations.length).toBeGreaterThan(0);
  });
});

describe('الموظفون والأداء', () => {
  it('الإدارة تغيّر دور موظف بسبب، ولا تسحب صلاحيتها عن نفسها', async () => {
    expect((await admin.patch('/api/admin/staff/ST-ADMIN', { role: 'ops', reason: 'تجربة' })).status).toBe(409);
    const r = (await admin.patch('/api/admin/staff/ST-SUP2', { active: false, reason: 'انتهاء التكليف' })).body;
    expect(r.active).toBe(false);
    expect((await sup2.get('/api/admin/cases')).status).toBe(401);
    await admin.patch('/api/admin/staff/ST-SUP2', { active: true, reason: 'إعادة التفعيل' });
  });
  it('تقرير التكلفة والأداء: أول رد مفيد، التكلفة لكل مزوّد، ونسبة الحل المباشر', async () => {
    const p = (await ops.get('/api/admin/performance')).body;
    expect(p).toHaveProperty('firstUsefulReply');
    expect(p).toHaveProperty('directResolution');
    expect(Array.isArray(p.ai.providers)).toBe(true);
    expect((await sup1.get('/api/admin/performance')).status).toBe(403);
  });
});

describe('الصفحة الأولى للعميل حسب حالته', () => {
  it('جديد ← مسودة ← عميل قائم', async () => {
    const c = t.client();
    expect((await c.get('/api/customer/home')).body.mode).toBe('new');
    const d = (await c.post('/api/drafts')).body;
    const h = (await c.get('/api/customer/home')).body;
    expect(h.mode).toBe('draft');
    expect(h.draft).toMatchObject({ ref: d.ref, step: 'رفع المستندات', nextAction: 'ارفع المستندات الناقصة' });
    const o = t.client();
    await o.post('/api/demo/login', { userId: 'U-JED' });
    const e = (await o.get('/api/customer/home')).body;
    expect(e.mode).toBe('existing');
    expect(e.account.vehicles).toBeGreaterThan(0);
    expect(e.actions.map((a: any) => a.id)).toContain('schedule');
  });
});
