/**
 * تقارير مفتاح + الأسئلة داخل النطاق (بلا نموذج حيث يمكن).
 * يغطي: فهم الطلب بالعامية، التأكيد قبل التفعيل، تحقق المستلمين وموافقتهم، تطابق الأرقام مع تقرير سيارة آب،
 * وصول تقرير الفرع للمصرّح له فقط، الإيقاف عند الإلغاء، عدم التكرار عند إعادة المحاولة، والحسابات المتوقفة.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Client } from './helpers.js';
import { nextRun, periodFor, riyadh } from '../src/services/reports.js';

let t: Awaited<ReturnType<typeof setup>>;
const login = async (userId: string) => { const c = t.client(); await c.post('/api/demo/login', { userId }); return c; };
let owner: Client, ruh: Client, jed: Client, viewer: Client;

beforeAll(async () => { t = await setup({ REPORTS_SCHEDULER_INTERVAL_MS: '0', MIFTAH_PUBLIC_URL: 'https://miftah.test' }); });
afterAll(async () => { await t.app.close(); });
beforeEach(async () => {
  t.core.reset();
  t.ctx.db.exec('DELETE FROM report_deliveries; DELETE FROM report_runs; DELETE FROM report_snapshots; DELETE FROM report_recipients; DELETE FROM report_schedules; DELETE FROM assist_requests; DELETE FROM ai_calls;');
  owner = await login('U-OWNER'); ruh = await login('U-RUH'); jed = await login('U-JED'); viewer = await login('U-VIEW');
});
const ask = async (c: Client, text: string) => {
  const r = await c.req('POST', '/api/assist/stream', { text, step: 'portal' });
  const res = r.raw.body.split('\n\n').find((b: string) => b.startsWith('event: result'));
  return JSON.parse(res.split('data: ')[1]);
};
const outbox = () => t.messaging.outbox(500);
const tokenFor = (to: string) => { const m = outbox().find((x: any) => x.to === to && /\/r\/confirm\//.test(x.buttonUrl ?? '')); return m?.buttonUrl.split('/r/confirm/')[1]; };
const confirm = async (to: string) => { const c = t.client(); return (await c.post('/api/reports/confirm', { token: tokenFor(to), accept: true })).body; };
const reportsTo = (to: string) => outbox().filter((x: any) => x.to === to && /\/reports\//.test(x.buttonUrl ?? ''));
const OWNER_PHONE = '+966500000201', SARA_EMAIL = 'sara.jed@alnokhba.example', TURKI_EMAIL = 'turki.ruh@alnokhba.example';

describe('الجدولة بتوقيت الرياض', () => {
  it('أسبوعي كل أحد ٨ صباحًا = تقرير الأحد إلى السبت المنتهي', () => {
    const after = Date.parse('2026-12-02T10:00:00Z'); // الأربعاء
    const at = nextRun({ frequency: 'weekly', weekday: 0, time_hm: '08:00' }, after);
    expect(new Date(at).toISOString()).toBe('2026-12-06T05:00:00.000Z'); // الأحد ٨ص بتوقيت الرياض
    const p = periodFor('weekly', at);
    expect(new Date(p.from).toISOString()).toBe('2026-11-28T21:00:00.000Z'); // الأحد ٢٩ نوفمبر ٠٠:٠٠ الرياض
    expect(p.to - p.from).toBe(7 * 86_400_000);
    expect(riyadh(p.to).wd).toBe(0);
  });
  it('يومي وشهري', () => {
    const at = nextRun({ frequency: 'monthly', monthday: 1, time_hm: '07:30' }, Date.parse('2026-12-04T00:00:00Z'));
    expect(new Date(at).toISOString()).toBe('2027-01-01T04:30:00.000Z');
    const p = periodFor('monthly', at);
    expect([riyadh(p.from).m, riyadh(p.from).d]).toEqual([11, 1]);
    const d = periodFor('daily', Date.parse('2026-12-04T05:00:00Z'));
    expect(d.to - d.from).toBe(86_400_000);
  });
});

describe('من المحادثة إلى جدول مؤكد ثم إرسال', () => {
  it('«كل أحد ٨ صباحًا على الواتساب، وتقرير فرع جدة لمدير الفرع بالإيميل»: إعدادات للتأكيد، ولا إرسال قبل موافقة المستلم', async () => {
    const r = await ask(owner, 'أرسل لي كل أحد الساعة ٨ صباحًا تقرير الأسبوع اللي راح على الواتساب، وخلّ تقرير فرع جدة يوصل لمدير الفرع بالإيميل');
    expect(r.source).toBe('rules');
    expect(r.card.card).toBe('report_schedule');
    expect(r.card.errors).toEqual([]);
    const [a, b] = r.card.drafts;
    expect(a).toMatchObject({ frequency: 'weekly', weekday: 0, time: '08:00', scope: { type: 'account' }, recipients: [{ userId: 'U-OWNER', channel: 'whatsapp' }] });
    expect(b).toMatchObject({ frequency: 'weekly', weekday: 0, time: '08:00', scope: { type: 'branches', branchIds: ['BR-JED'] }, recipients: [{ userId: 'U-JED', channel: 'email' }] });
    expect(b.recipients[0].address).toMatch(/^sa•••@/); // مخفي

    // لا شيء يُنشأ قبل التأكيد
    expect((await owner.get('/api/reports/schedules')).body).toHaveLength(0);
    const s1 = (await owner.post('/api/reports/schedules', { ...a, recipients: a.recipients })).body;
    const s2 = (await owner.post('/api/reports/schedules', { ...b, recipients: b.recipients })).body;
    expect(s1.describe).toContain('كل الأحد');
    expect(s1.recipients[0].status).toBe('pending');
    // طلب الموافقة بقالب واتساب معتمد، وتأكيد البريد برابط
    expect(outbox().find((m: any) => m.to === OWNER_PHONE)).toMatchObject({ channel: 'whatsapp', template: 'miftah_report_consent_v1' });
    expect(outbox().find((m: any) => m.to === SARA_EMAIL)).toMatchObject({ channel: 'email' });

    // موعد التشغيل قبل الموافقة: لقطة تُحفظ، لكن لا رسالة تقرير
    await t.reports.tick(s1.nextRunAt);
    expect(reportsTo(OWNER_PHONE)).toHaveLength(0);

    expect(await confirm(OWNER_PHONE)).toMatchObject({ status: 'confirmed' });
    expect(await confirm(SARA_EMAIL)).toMatchObject({ status: 'confirmed' });
    // بعد الموافقة يصل تقرير الموعد الذي فات قبلها مباشرة (لم يمض عليه يوم)
    const res = await t.reports.processDeliveries(Date.now());
    expect(res.sent).toBe(2);
    const wa = reportsTo(OWNER_PHONE)[0];
    expect(wa).toMatchObject({ channel: 'whatsapp', template: 'miftah_fuel_report_v1' });
    expect(wa.params.join(' ')).toMatch(/المصروف .* ريال/);
    expect(wa.params.join(' ')).toMatch(/أعلى فرع/);
    const mail = reportsTo(SARA_EMAIL)[0];
    expect(mail.subject).toContain('فرع جدة');
    expect(mail.text).toContain('لإيقاف استلام');
    // الزر يفتح التقرير داخل الحساب بعد الدخول
    const id = wa.buttonUrl.split('/reports/')[1];
    const full = (await owner.get(`/api/reports/view/${id}`)).body;
    expect(full.data.reconciliation.matches).toBe(true);
    expect((await t.client().get(`/api/reports/view/${id}`)).status).toBe(401);
  });
});

describe('تطابق الأرقام مع تقرير سيارة آب', () => {
  for (const period of ['last_week', 'last_month', 'this_month', 'yesterday'] as const) {
    it(`${period}: كل الحساب وفرع واحد`, async () => {
      for (const scope of [{ type: 'account' }, { type: 'branches', branchIds: ['BR-JED'] }, { type: 'branches', branchIds: ['BR-RUH', 'BR-DMM'] }]) {
        const r = (await owner.post('/api/reports/now', { period, scope })).body;
        const ids = scope.type === 'account' ? null : (scope as any).branchIds;
        const off = await t.ctx.int.reporting.officialSummary('ACC-DEMO-1', r.data.period.from, r.data.period.to, ids);
        expect(r.data.totals).toEqual(off);
        expect(r.data.reconciliation.matches).toBe(true);
        expect(r.data.byBranch.reduce((a: number, b: any) => a + b.amountSar, 0)).toBeCloseTo(off.amountSar, 1);
      }
    });
  }
  it('تعريف التقرير: المعلّقة والمرفوضة والملغاة لا تُحتسب، والتسويات تُحتسب', async () => {
    const r = (await owner.post('/api/reports/now', { period: 'custom', from: Date.now() - 150 * 86_400_000, to: Date.now(), scope: { type: 'account' } })).body;
    const all = await t.ctx.int.reporting.listTransactions('ACC-DEMO-1', r.data.period.from, r.data.period.to);
    expect(r.data.excluded.declined + r.data.excluded.reversed + r.data.excluded.pending).toBe(all.filter((x) => x.status !== 'completed').length);
    expect(r.data.settlements.count).toBeGreaterThan(0);
    expect(r.data.settlements.amountSar).toBeLessThan(0);
  });
  it('المقارنة بالفترة السابقة: النسبة والفرع صاحب أكبر زيادة', async () => {
    const r = (await owner.post('/api/reports/now', { period: 'last_week', scope: { type: 'account' } })).body;
    expect(r.data.comparison).not.toBeNull();
    const c = r.data.comparison;
    const expectPct = Math.round(((r.data.totals.amountSar - c.prevAmountSar) / c.prevAmountSar) * 1000) / 10;
    expect(c.changePct).toBe(expectPct);
    expect(r.summary.join(' ')).toMatch(/(ارتفع|انخفض) الصرف .*٪ عن الأسبوع السابق/);
  });
});

describe('الصلاحيات: تقرير كل فرع للمستلم المصرّح له فقط', () => {
  it('مدير فرع الرياض لا يستلم تقرير جدة، ولا يجدول له', async () => {
    const r = await owner.post('/api/reports/schedules', { frequency: 'weekly', weekday: 0, time: '08:00', scope: { type: 'branches', branchIds: ['BR-JED'] }, recipients: [{ userId: 'U-RUH', channel: 'email' }] });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('recipient_not_authorized');
    const r2 = await ruh.post('/api/reports/now', { period: 'last_week', scope: { type: 'branches', branchIds: ['BR-JED'] } });
    expect(r2.status).toBe(403);
    // خيارات المستلمين لتقرير جدة لا تشمل مدير الرياض
    const opts = (await owner.get('/api/reports/recipient-options?branchIds=BR-JED')).body.map((x: any) => x.userId);
    expect(opts).toContain('U-JED'); expect(opts).not.toContain('U-RUH');
  });
  it('تقرير جدة لا يُفتح لمدير الرياض حتى بالرابط', async () => {
    const id = (await jed.post('/api/reports/now', { period: 'last_week', scope: { type: 'branches', branchIds: ['BR-JED'] } })).body.id;
    expect((await jed.get(`/api/reports/view/${id}`)).status).toBe(200);
    expect((await owner.get(`/api/reports/view/${id}`)).status).toBe(200);
    expect((await ruh.get(`/api/reports/view/${id}`)).status).toBe(404);
    expect((await (await login('U-RUWAD')).get(`/api/reports/view/${id}`)).status).toBe(404);
  });
  it('مدير فرع يرى أرقام فرعه فقط في «كم صرفنا»', async () => {
    const r = await ask(ruh, 'كم صرفنا هذا الشهر؟');
    expect(r.reply).toContain('فرع الرياض');
    const snap = (await ruh.get(`/api/reports/view/${r.card.reportId}`)).body;
    expect(snap.data.byBranch.map((b: any) => b.branchId)).toEqual(['BR-RUH']);
  });
  it('إذا سُحبت صلاحية المستلم بعد الجدولة لا يُرسل له', async () => {
    const s = (await owner.post('/api/reports/schedules', { frequency: 'daily', time: '07:00', scope: { type: 'branches', branchIds: ['BR-JED'] }, recipients: [{ userId: 'U-JED', channel: 'email' }] })).body;
    await confirm(SARA_EMAIL);
    const u = t.core.get<any>('user', 'U-JED'); t.core.put('user', 'U-JED', 'ACC-DEMO-1', 'U-JED', { ...u, branchIds: ['BR-RUH'] });
    const res = await t.reports.tick(s.nextRunAt);
    expect(res.sent).toBe(0); expect(res.skipped).toBe(1);
    expect(reportsTo(SARA_EMAIL)).toHaveLength(0);
  });
  it('الاطلاع فقط يجدول لنفسه فقط', async () => {
    const r = await viewer.post('/api/reports/schedules', { frequency: 'weekly', weekday: 0, time: '08:00', scope: { type: 'account' }, recipients: [{ userId: 'U-OWNER', channel: 'email' }] });
    expect(r.status).toBe(403);
    expect((await viewer.post('/api/reports/schedules', { frequency: 'weekly', weekday: 0, time: '08:00', scope: { type: 'account' }, recipients: [{ userId: 'U-VIEW', channel: 'email' }] })).status).toBe(200);
  });
});

describe('الإيقاف والإلغاء وعدم التكرار', () => {
  const make = async () => {
    const s = (await owner.post('/api/reports/schedules', { frequency: 'weekly', weekday: 0, time: '08:00', scope: { type: 'account' }, recipients: [{ userId: 'U-OWNER', channel: 'whatsapp' }] })).body;
    await confirm(OWNER_PHONE);
    return s;
  };
  it('الإيقاف المؤقت والإلغاء يوقفان الإرسال، والاستئناف يعيده', async () => {
    const s = await make();
    await owner.patch(`/api/reports/schedules/${s.id}`, { status: 'paused' });
    expect((await t.reports.tick(s.nextRunAt + 60_000)).sent).toBe(0);
    const resumed = (await owner.patch(`/api/reports/schedules/${s.id}`, { status: 'active' })).body;
    expect((await t.reports.tick(resumed.nextRunAt)).sent).toBe(1);
    await owner.patch(`/api/reports/schedules/${s.id}`, { status: 'cancelled' });
    expect((await t.reports.tick(resumed.nextRunAt + 8 * 86_400_000)).sent).toBe(0);
    expect(reportsTo(OWNER_PHONE)).toHaveLength(1);
    expect((await owner.patch(`/api/reports/schedules/${s.id}`, { status: 'active' })).status).toBe(409);
  });
  it('إلغاء بعد تعذر الإرسال يلغي المحاولة المعلقة', async () => {
    const s = await make();
    t.core.faults.inject('sendWhatsApp', 'fail', 1);
    expect((await t.reports.tick(s.nextRunAt)).sent).toBe(0);
    await owner.patch(`/api/reports/schedules/${s.id}`, { status: 'cancelled' });
    expect((await t.reports.processDeliveries(s.nextRunAt + 3600_000)).sent).toBe(0);
    expect(reportsTo(OWNER_PHONE)).toHaveLength(0);
  });
  it('انقطاع بعد الإرسال (نتيجة غامضة): يُستعلم بالمفتاح ولا تتكرر الرسالة', async () => {
    const s = await make();
    t.core.faults.inject('sendWhatsApp', 'timeout_after_commit', 1);
    const r = await t.reports.tick(s.nextRunAt);
    expect(r.sent).toBe(1);
    expect(reportsTo(OWNER_PHONE)).toHaveLength(1);
    // تشغيل المجدول مرة ثانية للموعد نفسه (أو نسخة خادم أخرى): لا تكرار
    await t.reports.runDue(s.nextRunAt);
    await t.reports.processDeliveries(s.nextRunAt + 3600_000);
    expect(reportsTo(OWNER_PHONE)).toHaveLength(1);
  });
  it('تعذر مؤقت: إعادة محاولة لاحقة ترسل مرة واحدة، وإعادة المحاولة نفسها لا تكرر', async () => {
    const s = await make();
    t.core.faults.inject('sendWhatsApp', 'fail', 1);
    expect((await t.reports.tick(s.nextRunAt)).sent).toBe(0);
    const row = t.ctx.db.prepare('SELECT * FROM report_deliveries').get() as any;
    expect(row.status).toBe('retry');
    expect((await t.reports.processDeliveries(row.next_attempt_at)).sent).toBe(1);
    t.ctx.db.prepare("UPDATE report_deliveries SET status='retry', next_attempt_at=NULL").run(); // محاكاة إعادة من النظام بعد نجاح فعلي
    await t.reports.processDeliveries(Date.now());
    expect(reportsTo(OWNER_PHONE)).toHaveLength(1);
  });
  it('المستلم يوقف الاستلام من رابط الرسالة', async () => {
    const s = await make();
    await t.reports.tick(s.nextRunAt);
    const stop = (await owner.get(`/api/reports/schedules`)).body[0].recipients[0].id;
    const token = t.reports.stopToken(stop);
    expect((await t.client().post('/api/reports/stop', { token })).body.ok).toBe(true);
    expect((await t.client().post('/api/reports/stop', { token: stop + '.bad' })).status).toBe(404);
    const next = (await owner.get('/api/reports/schedules')).body[0].nextRunAt;
    expect((await t.reports.tick(next)).sent).toBe(0);
  });
  it('رابط الموافقة يُستخدم مرة واحدة، ورفض المستلم يمنع الإرسال', async () => {
    await owner.post('/api/reports/schedules', { frequency: 'daily', time: '07:00', scope: { type: 'branches', branchIds: ['BR-RUH'] }, recipients: [{ userId: 'U-RUH', channel: 'email' }] });
    const tok = tokenFor(TURKI_EMAIL);
    expect((await t.client().get(`/api/reports/confirm/${tok}`)).body).toMatchObject({ channel: 'email', frequency: 'daily' });
    expect((await t.client().post('/api/reports/confirm', { token: tok, accept: false })).body.status).toBe('declined');
    expect((await t.client().post('/api/reports/confirm', { token: tok, accept: true })).status).toBe(404);
  });
  it('تعديل الوقت والدورية', async () => {
    const s = await make();
    const u = (await owner.patch(`/api/reports/schedules/${s.id}`, { frequency: 'monthly', monthday: 1, time: '09:30' })).body;
    expect(u.describe).toContain('يوم ١ من كل شهر');
    expect(riyadh(u.nextRunAt).d).toBe(1);
    expect((await ruh.patch(`/api/reports/schedules/${s.id}`, { status: 'paused' })).status).toBe(404);
  });
});

describe('الحساب المتوقف', () => {
  it('يطلب تقرير فترة الاستخدام بعد التحقق برمز على الجوال المسجّل', async () => {
    const c = await login('U-SAHEL');
    expect((await c.post('/api/reports/now', { period: 'last_month', scope: { type: 'account' } })).status).toBe(403);
    expect((await c.post('/api/reports/schedules', { frequency: 'weekly', weekday: 0, time: '08:00', scope: { type: 'account' }, recipients: [{ userId: 'U-SAHEL', channel: 'email' }] })).status).toBe(403);
    const st = (await c.post('/api/reports/suspended/start')).body;
    expect(st.phoneMasked).toBe('•••• 0209');
    expect((await c.post('/api/reports/suspended/verify', { challengeId: st.challengeId, code: '000000' })).status).toBe(422);
    const code = t.verification.lastCode('+966500000209');
    const r = (await c.post('/api/reports/suspended/verify', { challengeId: st.challengeId, code })).body;
    expect(r.data.totals.transactions).toBeGreaterThan(50);
    expect(r.data.reconciliation.matches).toBe(true);
    expect((await c.get(`/api/reports/view/${r.id}`)).status).toBe(200);
    expect((await owner.get(`/api/reports/view/${r.id}`)).status).toBe(404);
    // الرمز لا يُستخدم مرتين
    expect((await c.post('/api/reports/suspended/verify', { challengeId: st.challengeId, code })).status).toBe(422);
  });
  it('حساب فعّال لا يستخدم مسار الحساب المتوقف', async () => {
    expect((await owner.post('/api/reports/suspended/start')).status).toBe(409);
  });
});

describe('أسئلة داخل نطاق سيارة آب بلا استدعاء نموذج', () => {
  const cases: [string, string, (r: any) => void][] = [
    ['وش رأيك بمباراة الهلال اليوم؟', 'out_of_scope', (r) => expect(r.reply).toBe('أقدر أساعدك في حسابك ومركباتك وتقاريرك وخدمات سيارة آب. وش تحتاج؟')],
    ['كيف أضيف مركبة؟', 'faq', (r) => expect(r.card).toMatchObject({ card: 'answer', action: { label: 'أضف مركبة', target: 'vehicle' } })],
    ['كيف اشحن المحفظة؟', 'faq', (r) => expect(r.card.action.target).toBe('wallet')],
    ['كم صرفت هذا الشهر؟', 'account_question', (r) => { expect(r.card.card).toBe('figures'); expect(r.reply).toMatch(/صرفتوا هذا الشهر .* ريال/); }],
    ['أي فرع صرف أكثر الشهر اللي راح؟', 'account_question', (r) => expect(r.reply).toMatch(/أعلى فرع الشهر اللي راح: فرع/)],
    ['وش أكثر مركبة صرفت هالأسبوع', 'account_question', (r) => expect(r.reply).toMatch(/أعلى مركبة هذا الأسبوع/)],
    ['كم رصيد المحفظة؟', 'account_question', (r) => expect(r.card).toMatchObject({ card: 'wallet', balanceSar: 18450.75 })],
    ['وين أقرب محطة تقبل سيارة آب وفيها ديزل؟', 'stations', (r) => expect(r.card).toMatchObject({ card: 'stations', askLocation: true, fuel: 'diesel' })],
    ['أبي محطة ديزل حول العليا', 'stations', (r) => { expect(r.card.results).toHaveLength(1); expect(r.card.results[0].district).toBe('العليا'); expect(r.card.results[0].directionsUrl).toContain('google.com/maps/dir'); }],
    ['هل تغطون أبها؟', 'coverage', (r) => { expect(r.card.count).toBe(1); expect(r.reply).toContain('آخر تحديث للدليل'); }],
    ['كم محطة عندكم في الشرقية؟', 'coverage', (r) => expect(r.card.count).toBe(5)],
    ['هل عندكم محطات في نجران؟', 'coverage', (r) => expect(r.card.count).toBe(0)],
    ['من أكبر عملاء سيارة آب؟', 'customers', (r) => { expect(r.reply).toMatch(/^أبرز عملائنا \(ما عندنا ترتيب/); expect(r.card.wording).toBe('أبرز عملائنا'); }],
  ];
  for (const [q, intent, check] of cases) {
    it(q, async () => {
      const r = await ask(owner, q);
      expect(r.intent).toBe(intent);
      expect(r.source).toBe('rules');
      check(r);
    });
  }
  it('الأرقام في الجواب هي أرقام النظام', async () => {
    const r = await ask(owner, 'كم صرفت هذا الشهر؟');
    const snap = (await owner.get(`/api/reports/view/${r.card.reportId}`)).body.data;
    const off = await t.ctx.int.reporting.officialSummary('ACC-DEMO-1', snap.period.from, snap.period.to, null);
    expect(snap.totals).toEqual(off);
  });
  it('«ليش ما قدرت أعبي؟» بلا لوحة: يعرض آخر عملية متعذرة ويطلب اللوحة إن كانت غيرها', async () => {
    const r = await ask(owner, 'ليش ما قدرت أعبي؟');
    expect(r.card).toMatchObject({ card: 'refuel_failure', suggested: true });
    expect(r.reply).toContain('اكتب رقم لوحتها');
  });
  it('المحطات بالموقع: مرتبة حسب الأقرب', async () => {
    const r = (await owner.get('/api/stations/search?fuel=diesel&lat=24.69&lng=46.68')).body;
    expect(r.sortedByDistance).toBe(true);
    expect(r.results[0].district).toBe('العليا');
    for (let i = 1; i < r.results.length; i++) expect(r.results[i].distanceKm).toBeGreaterThanOrEqual(r.results[i - 1].distanceKm);
    expect(r.results.every((s: any) => s.fuelTypes.includes('ديزل'))).toBe(true);
  });
  it('المحطة المتوقفة لا تظهر', async () => {
    const r = (await owner.get('/api/stations/search?place=' + encodeURIComponent('الملقا'))).body;
    expect(r.total).toBe(0);
  });
  it('القياس: نسبة المحلول بلا نموذج والتكلفة لكل محادثة', async () => {
    for (const q of ['كيف أضيف مركبة؟', 'كم صرفت هذا الشهر؟', 'هل تغطون أبها؟']) await ask(owner, q);
    await ask(viewer, 'رتب لي الموضوع اللي قلت لك عليه'); // يحتاج فهمًا: يذهب للنموذج (محاكى)
    const m = (await owner.get('/api/metrics/assist')).body;
    expect(m.withoutAi).toMatchObject({ count: 3, of: 4 });
    expect(m.byResolution.faq).toBe(1);
    expect(m.conversations.total).toBe(2);
    const rows = t.ctx.db.prepare('SELECT used_ai, resolution FROM assist_requests').all() as any[];
    expect(rows.filter((r) => r.used_ai)).toHaveLength(1);
  });
});
