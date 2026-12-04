/**
 * المرحلة الثالثة: تعديل الحدود، نقل المركبات، تفسير تعذر التعبئة.
 * كل عملية مختبرة على حساب يملك الصلاحية (المالكة) وآخر محدود (مدير فرع الرياض، واطلاع فقط، وحساب آخر).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Client } from './helpers.js';
import { extraFleet } from '../src/integrations/demo/extras.js';
/** مركبات فرع الرياض في البيانات التجريبية (VH-1 + الأسطول الموسّع) */
const RUH_N = 1 + extraFleet().filter((v) => v.b === 'BR-RUH').length;

let t: Awaited<ReturnType<typeof setup>>;
const login = async (userId: string) => { const c = t.client(); await c.post('/api/demo/login', { userId }); return c; };
let owner: Client, ruh: Client, viewer: Client, other: Client;

beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.app.close(); });
beforeEach(async () => {
  t.core.reset();
  owner = await login('U-OWNER'); ruh = await login('U-RUH'); viewer = await login('U-VIEW'); other = await login('U-RUWAD');
});
const veh = async (c: Client, id: string) => (await c.get('/api/fleet/overview')).body.vehicles.find((v: any) => v.id === id);

describe('تعديل حدود الوقود', () => {
  it('«غيّر حد مركبات فرع الرياض إلى ١٥٠ لتر أسبوعيًا»: معاينة بالحالي والجديد ثم نتيجة فعلية', async () => {
    const p = (await owner.post('/api/fleet/ops/limits/preview', { branchId: 'BR-RUH', policy: { value: 150, unit: 'liter', period: 'weekly' } })).body;
    expect(p.counts).toMatchObject({ total: RUH_N, accepted: RUH_N });
    const row = p.rows.find((x: any) => x.plate === 'ا ب ح 1234');
    expect(row).toMatchObject({ plate: 'ا ب ح 1234', branchName: 'فرع الرياض', status: 'ok' });
    expect(row.currentText).toContain('60');
    expect(row.nextText).toContain('150');
    expect(row.next.fuelType).toBe('diesel'); // نوع الوقود يبقى كما هو
    const r = (await owner.post('/api/fleet/ops/commit', { previewId: p.previewId, hash: p.hash })).body;
    expect(r).toMatchObject({ status: 'completed', saved: RUH_N, failed: 0 });
    expect((await veh(owner, 'VH-1')).policy).toEqual({ fuelType: 'diesel', value: 150, unit: 'liter', period: 'weekly' });
    // إعادة الاعتماد لا تكرر
    const again = (await owner.post('/api/fleet/ops/commit', { previewId: p.previewId, hash: p.hash })).body;
    expect(again).toMatchObject({ saved: RUH_N, failed: 0 });
  });

  it('يرفض حدًا يتجاوز سقف الفرع ويعرض السبب', async () => {
    const p = (await owner.post('/api/fleet/ops/limits/preview', { branchId: 'BR-JED', policy: { fuelType: 'diesel', value: 150, unit: 'liter', period: 'daily' } })).body;
    expect(p.counts.accepted).toBe(0);
    expect(p.rows[0].errors[0]).toContain('يتجاوز الحد الأعلى المعتمد في فرع جدة');
  });

  it('مدير فرع الرياض: يعدّل فرعه فقط، ولا يرى مركبات جدة', async () => {
    expect((await ruh.post('/api/fleet/ops/limits/preview', { branchId: 'BR-JED', policy: { value: 50 } })).status).toBe(404);
    expect((await ruh.post('/api/fleet/ops/limits/preview', { vehicleIds: ['VH-2'], policy: { value: 50 } })).status).toBe(404);
    const ok = await ruh.post('/api/fleet/ops/limits/preview', { branchId: 'BR-RUH', policy: { value: 50 } });
    expect(ok.status).toBe(200);
    expect(ok.body.counts.accepted).toBe(RUH_N);
  });

  it('الاطلاع فقط لا يعدّل، وحساب آخر لا يصل لمركبات الحساب', async () => {
    expect((await viewer.post('/api/fleet/ops/limits/preview', { branchId: 'BR-RUH', policy: { value: 50 } })).status).toBe(403);
    expect((await other.post('/api/fleet/ops/limits/preview', { vehicleIds: ['VH-1'], policy: { value: 50 } })).status).toBe(404);
    // ولا يعتمد معاينة غيره
    const p = (await owner.post('/api/fleet/ops/limits/preview', { branchId: 'BR-RUH', policy: { value: 70 } })).body;
    expect((await other.post('/api/fleet/ops/commit', { previewId: p.previewId, hash: p.hash })).status).toBe(404);
    expect((await ruh.post('/api/fleet/ops/commit', { previewId: p.previewId, hash: p.hash })).status).toBe(404);
  });

  it('نجاح جزئي ثم إعادة المتعثر فقط، والنتيجة الغامضة تُحسم بالاستعلام', async () => {
    t.core.faults.inject('setFuelPolicy', 'fail', 1, 'DRS5678');
    t.core.faults.inject('setFuelPolicy', 'timeout_after_commit', 1, 'ABJ1234');
    const p = (await owner.post('/api/fleet/ops/limits/preview', { vehicleIds: ['VH-1', 'VH-2'], policy: { value: 90 } })).body;
    expect(p.counts.accepted).toBe(2);
    const r1 = (await owner.post('/api/fleet/ops/commit', { previewId: p.previewId, hash: p.hash })).body;
    expect(r1).toMatchObject({ status: 'completed_with_errors', saved: 1, failed: 1 });
    expect(r1.rows.find((x: any) => x.vehicleId === 'VH-1').status).toBe('done'); // حُسمت بالاستعلام
    const opsBefore = (t.core.db.prepare('SELECT COUNT(*) n FROM ops').get() as any).n;
    const r2 = (await owner.post('/api/fleet/ops/commit', { previewId: p.previewId, hash: p.hash })).body;
    expect(r2).toMatchObject({ status: 'completed', saved: 2, failed: 0 });
    expect((t.core.db.prepare('SELECT COUNT(*) n FROM ops').get() as any).n).toBe(opsBefore + 1);
  });

  it('بصمة مختلفة = معاينة قديمة', async () => {
    const p = (await owner.post('/api/fleet/ops/limits/preview', { branchId: 'BR-RUH', policy: { value: 70 } })).body;
    expect((await owner.post('/api/fleet/ops/commit', { previewId: p.previewId, hash: 'x' + p.hash.slice(1) })).status).toBe(409);
  });
});

describe('نقل المركبات بين الفروع', () => {
  it('يعرض المركبات وأثر النقل على السياسة، ثم ينقل فعليًا', async () => {
    const p = (await owner.post('/api/fleet/ops/move/preview', { vehicleIds: ['VH-1'], targetBranchId: 'BR-JED' })).body;
    expect(p.rows[0]).toMatchObject({ branchName: 'فرع الرياض', targetBranchName: 'فرع جدة', status: 'ok', note: 'السياسة الحالية تبقى كما هي' });
    const r = (await owner.post('/api/fleet/ops/commit', { previewId: p.previewId, hash: p.hash })).body;
    expect(r.saved).toBe(1);
    expect((await veh(owner, 'VH-1')).branchId).toBe('BR-JED');
  });

  it('سياسة تتجاوز سقف فرع الوجهة: تعارض بخيارات (تخفيض أو استبعاد)', async () => {
    const lp = (await owner.post('/api/fleet/ops/limits/preview', { vehicleIds: ['VH-1'], policy: { value: 150 } })).body;
    await owner.post('/api/fleet/ops/commit', { previewId: lp.previewId, hash: lp.hash });
    const p = (await owner.post('/api/fleet/ops/move/preview', { vehicleIds: ['VH-1'], targetBranchId: 'BR-JED' })).body;
    expect(p.rows[0].status).toBe('conflict');
    const cap = (await owner.post('/api/fleet/ops/move/preview', { vehicleIds: ['VH-1'], targetBranchId: 'BR-JED', onConflict: 'cap' })).body;
    expect(cap.rows[0].next.value).toBe(100);
    const r = (await owner.post('/api/fleet/ops/commit', { previewId: cap.previewId, hash: cap.hash })).body;
    expect(r.saved).toBe(1);
    expect(await veh(owner, 'VH-1')).toMatchObject({ branchId: 'BR-JED', policy: { value: 100 } });
    const skip = (await owner.post('/api/fleet/ops/move/preview', { vehicleIds: ['VH-1'], targetBranchId: 'BR-RUH', onConflict: 'skip' })).body;
    expect(skip.rows[0].status).toBe('ok'); // الرياض بلا سقف
  });

  it('يتحقق من صلاحية المصدر والوجهة', async () => {
    expect((await ruh.post('/api/fleet/ops/move/preview', { vehicleIds: ['VH-1'], targetBranchId: 'BR-JED' })).status).toBe(404);
    expect((await viewer.post('/api/fleet/ops/move/preview', { vehicleIds: ['VH-1'], targetBranchId: 'BR-JED' })).status).toBe(403);
    expect((await other.post('/api/fleet/ops/move/preview', { vehicleIds: ['VH-1'], targetBranchId: 'BR-RW-HQ' })).status).toBe(404);
  });
});

describe('تفسير تعذر التعبئة', () => {
  it('بلوغ الحد: يعرض الاستهلاك والخطوة التالية بحسب الصلاحية', async () => {
    const e = (await owner.get('/api/fleet/vehicles/VH-1/refuel-explanation')).body;
    expect(e).toMatchObject({ found: true, station: 'محطة طريق الخرج', actions: ['change_limits'] });
    expect(e.reason).toContain('٤٠ من ٦٠');
    const v = (await viewer.get('/api/fleet/vehicles/VH-1/refuel-explanation')).body;
    expect(v.actions).toEqual([]);
    expect(v.nextStep).toContain('مدير الفرع');
  });
  it('نوع وقود غير مطابق، ومركبة موقوفة', async () => {
    expect((await owner.get('/api/fleet/vehicles/VH-2/refuel-explanation')).body.reason).toContain('لا يطابق');
    expect((await owner.get('/api/fleet/vehicles/VH-4/refuel-explanation')).body.reason).toContain('موقوفة');
  });
  it('خارج الحساب أو الفرع: لا يكشف شيئًا', async () => {
    expect((await other.get('/api/fleet/vehicles/VH-1/refuel-explanation')).status).toBe(404);
    expect((await ruh.get('/api/fleet/vehicles/VH-2/refuel-explanation')).status).toBe(404);
  });
});

describe('من المحادثة إلى بطاقة المعاينة', () => {
  const ask = async (c: Client, text: string) => {
    const r = await c.req('POST', '/api/assist/stream', { text });
    const res = r.raw.body.split('\n\n').find((b: string) => b.startsWith('event: result'));
    return JSON.parse(res.split('data: ')[1]);
  };
  it('العامية تتحول لبطاقة تعديل حدود متحقق منها', async () => {
    const r = await ask(owner, 'غيّر حد مركبات فرع الرياض إلى ١٥٠ لتر أسبوعيًا');
    expect(r.card).toMatchObject({ card: 'change_limits', branchId: 'BR-RUH', policy: { value: 150, unit: 'liter', period: 'weekly' }, errors: [] });
  });
  it('نقل لوحتين لفرع جدة', async () => {
    const r = await ask(owner, 'انقل ا ب ح ١٢٣٤ و ط ع ن 4321 لفرع جدة');
    expect(r.card).toMatchObject({ card: 'move_vehicles', targetBranchId: 'BR-JED' });
    expect(r.card.vehicleIds.sort()).toEqual(['VH-1', 'VH-4']);
  });
  it('صيغ السؤال عن تعذر التعبئة', async () => {
    for (const [t, id] of [['ليش ط ع ن 4321 ما عبّت؟', 'VH-4'], ['ليه ا ب ح ١٢٣٤ ما قدرت تعبي', 'VH-1']]) {
      expect((await ask(owner, t)).card).toMatchObject({ card: 'refuel_failure', vehicleId: id });
    }
  });
  it('مدير فرع لا يحصل على بطاقة صالحة لفرع غيره', async () => {
    const r = await ask(ruh, 'غير حد فرع جدة الى ٥٠ لتر يومي');
    expect(r.card.branchId).toBeNull();
  });
});
