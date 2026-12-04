import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { setup, registerAlofoq, waitBatch, XL, type Client } from './helpers.js';
import { extraFleet } from '../src/integrations/demo/extras.js';

const DIESEL60 = { fuelType: 'diesel', value: 60, unit: 'liter', period: 'daily' };
const xl = (c: Client, kind: string, file: string) => c.upload(`/api/fleet/excel/${kind}`, file, fs.readFileSync(path.join(XL, file)));
const login = async (c: Client, userId: string) => (await c.post('/api/demo/login', { userId })).status;

describe('٠٧ Excel به تكرار وأخطاء واستثناء فرع', () => {
  it('يعرض أسباب الأخطاء بأرقام الصفوف، ويسمح بالتصحيح، ويطبق السياسة الصحيحة على كل مركبة', async () => {
    const t = await setup();
    const c = t.client();
    await login(c, 'U-OWNER');
    // القالب قابل للتنزيل
    const tpl = await c.get('/api/fleet/templates/vehicles.xlsx');
    expect(tpl.status).toBe(200);
    expect(tpl.raw.rawPayload.subarray(0, 2).toString()).toBe('PK');
    const up = (await xl(c, 'vehicles', 'vehicles-24-with-errors.xlsx')).body;
    expect(up.rows).toBe(24);
    const settings = { origin: 'excel', excelUploadId: up.uploadId, defaultPolicy: DIESEL60, exceptions: [{ type: 'branch', branch: 'JED', policy: { fuelType: 'diesel', value: 80, unit: 'liter', period: 'daily' } }] };
    const pv = (await c.post('/api/fleet/vehicles/preview', settings)).body;
    expect(pv.counts).toMatchObject({ total: 24, accepted: 20, duplicates: 2, needsFix: 2 });
    const row = (n: number) => pv.items.find((x: any) => x.rowNo === n);
    expect(row(13)).toMatchObject({ status: 'duplicate_account', errors: ['اللوحة مكررة داخل حسابك'] });
    expect(row(17).status).toBe('duplicate_file');
    expect(row(17).errors[0]).toContain('الصف ٥');
    expect(row(19).errors[0]).toContain('XYZ');
    expect(row(20).errors[0]).toContain('«ج»');
    expect(row(22)).toMatchObject({ branchName: 'فرع جدة', policySource: 'استثناء الفرع', policy: { value: 80 } });
    expect(row(2)).toMatchObject({ branchName: 'فرع الرياض', policySource: 'سياسة الدفعة', policy: { value: 60 } });
    expect(pv.summary.text).toBe('١٥ مركبة بفرع الرياض بحدّ ٦٠ لتر ديزل يوميًا لكل مركبة، و٥ مركبات بفرع جدة بحدّ ٨٠ لتر ديزل يوميًا لكل مركبة.');
    // استثناء يتجاوز قاعدة الفرع القائمة (جدة: ١٠٠ لتر يوميًا)
    const over = (await c.post('/api/fleet/vehicles/preview', { ...settings, exceptions: [{ type: 'branch', branch: 'JED', policy: { fuelType: 'diesel', value: 120, unit: 'liter', period: 'daily' } }] })).body;
    expect(over.counts.accepted).toBe(15);
    expect(over.items.find((x: any) => x.rowNo === 22).errors[0]).toContain('الحد الأعلى المعتمد في فرع جدة');
    // تصحيح صفين قبل التنفيذ
    const fixed = (await c.post('/api/fleet/vehicles/preview', { ...settings, corrections: { '19': { branch: 'RUH' }, '20': { plate: 'ا ب ح 20' } } })).body;
    expect(fixed.counts.accepted).toBe(22);
    // الاعتماد مرتبط بالنسخة: بصمة قديمة تُرفض
    expect((await c.post('/api/fleet/commit', { previewId: fixed.previewId, hash: pv.hash })).status).toBe(409);
    const cm = (await c.post('/api/fleet/commit', { previewId: fixed.previewId, hash: fixed.hash })).body;
    const b = await waitBatch(c, cm.batchId);
    expect(b.counts).toMatchObject({ total: 22, saved: 22 });
    const ov = (await c.get('/api/fleet/overview')).body;
    const seeded = new Set(extraFleet().map((v) => v.id));
    const jed = ov.vehicles.filter((v: any) => !seeded.has(v.id) && v.branchId === 'BR-JED' && v.policy?.value === 80);
    expect(jed).toHaveLength(5);
    // معاينة قديمة لا تُعتمد مرة ثانية كدفعة جديدة
    expect((await c.post('/api/fleet/commit', { previewId: fixed.previewId, hash: fixed.hash })).body.replay).toBe(true);
  });

  it('تعارض قيمة الملف مع استثناء المركبة يُعرض وخياراته، وحساب جديد يكمل من أول مركبة إلى الأسطول', async () => {
    const t = await setup();
    const c = t.client();
    await registerAlofoq(t, c);
    const up = (await xl(c, 'vehicles', 'vehicles-5-clean.xlsx')).body;
    const base = { origin: 'excel', excelUploadId: up.uploadId, defaultPolicy: DIESEL60, exceptions: [{ type: 'vehicle', plate: 'ABJ 5104', policy: { fuelType: 'diesel', value: 70, unit: 'liter', period: 'daily' } }] };
    const pv = (await c.post('/api/fleet/vehicles/preview', base)).body;
    expect(pv.counts).toMatchObject({ total: 5, accepted: 4, conflicts: 1 });
    const conf = pv.items.find((x: any) => x.status === 'conflict');
    expect(conf.conflict).toEqual({ file: 'بنزين ٩١، 300 ريال أسبوعي', exception: 'ديزل، 70 لتر يومي' });
    const res = (await c.post('/api/fleet/vehicles/preview', { ...base, conflictResolution: 'exception' })).body;
    expect(res.counts.accepted).toBe(5);
    expect(res.items.find((x: any) => x.plateDisplay === 'ا ب ح 5104').policy.value).toBe(70);
    const b = await waitBatch(c, (await c.post('/api/fleet/commit', { previewId: res.previewId, hash: res.hash })).body.batchId);
    expect(b.counts.saved).toBe(5);
  });

  it('ملف بأعمدة ناقصة أو ليس Excel يُرفض بوضوح', async () => {
    const t = await setup();
    const c = t.client();
    await login(c, 'U-OWNER');
    expect((await c.upload('/api/fleet/excel/vehicles', 'x.xlsx', Buffer.from('not zip'))).body.error.code).toBe('bad_file');
    const drv = await xl(c, 'vehicles', 'drivers-3.xlsx');
    expect(drv.body.error.code).toBe('bad_columns');
  });
});

describe('٠٨ نجاح جزئي أو انقطاع أثناء الحفظ', () => {
  it('نتيجة لكل صف، استئناف المتعثر فقط، ولا تكرار ولا تفعيل بلا سياسة', async () => {
    const t = await setup();
    const c = t.client();
    await login(c, 'U-OWNER');
    t.core.faults.inject('setFuelPolicy', 'fail', 1, 'BJD802');
    t.core.faults.inject('createVehicle', 'timeout_after_commit', 1, 'BJD803');
    const items = ['ب ح د 801', 'ب ح د 802', 'ب ح د 803'].map((plate) => ({ plate, branch: 'RUH', policy: DIESEL60 }));
    const pv = (await c.post('/api/fleet/vehicles/preview', { origin: 'form', items })).body;
    let b = await waitBatch(c, (await c.post('/api/fleet/commit', { previewId: pv.previewId, hash: pv.hash })).body.batchId);
    expect(b.rows.map((r: any) => r.status)).toEqual(['saved', 'partial', 'saved']);
    expect(b.counts).toMatchObject({ saved: 2, retryable: 1 });
    const stuck = t.core.all('vehicle').find((v: any) => v.plateKey === 'BJD802');
    expect(stuck).toMatchObject({ status: 'pending_policy', policy: null });
    await c.post(`/api/fleet/batches/${b.id}/retry`);
    b = await waitBatch(c, b.id);
    expect(b.counts.saved).toBe(3);
    expect(b.rows[1].attempts).toBe(2);
    for (const k of ['BJD801', 'BJD802', 'BJD803']) expect(t.core.all('vehicle').filter((v: any) => v.plateKey === k)).toHaveLength(1);
    expect(t.core.all('vehicle').find((v: any) => v.plateKey === 'BJD802').status).toBe('active');
    expect((await c.post(`/api/fleet/batches/${b.id}/retry`)).status).toBe(422);
  });
  it('إعادة تشغيل الخادم أثناء دفعة: تُستأنف الصفوف غير المكتملة فقط', async () => {
    const t = await setup();
    const c = t.client();
    await login(c, 'U-OWNER');
    const pv = (await c.post('/api/fleet/vehicles/preview', { origin: 'form', items: [{ plate: 'ر س ص 61', branch: 'RUH', policy: DIESEL60 }, { plate: 'ر س ص 62', branch: 'RUH', policy: DIESEL60 }] })).body;
    const b0 = await waitBatch(c, (await c.post('/api/fleet/commit', { previewId: pv.previewId, hash: pv.hash })).body.batchId);
    // محاكاة انقطاع: الصف الثاني لم يكتمل والدفعة بقيت «قيد التنفيذ»
    t.ctx.db.prepare("UPDATE batch_rows SET status='queued', steps='{}' WHERE batch_id=? AND row_no=2").run(b0.id);
    t.ctx.db.prepare("UPDATE batches SET status='running' WHERE id=?").run(b0.id);
    expect(t.fleet.recoverInterrupted()).toBe(1);
    let b = (await c.get(`/api/fleet/batches/${b0.id}`)).body;
    expect(b.status).toBe('completed_with_errors');
    expect(b.counts.retryable).toBe(1);
    await c.post(`/api/fleet/batches/${b0.id}/retry`);
    b = await waitBatch(c, b0.id);
    expect(b.counts.saved).toBe(2);
  });
  it('لوحة أُضيفت من مكان آخر بين المعاينة والاعتماد: «مكررة داخل حسابك» وتحتاج مراجعة', async () => {
    const t = await setup();
    const c = t.client();
    await login(c, 'U-OWNER');
    const pv = (await c.post('/api/fleet/vehicles/preview', { origin: 'form', items: [{ plate: 'ق ك ل 12', branch: 'RUH', policy: DIESEL60 }] })).body;
    await t.core.fleet.createVehicle('ACC-DEMO-1', { branchId: 'BR-RUH', plateKey: 'GKL12', plateDisplay: 'ق ك ل 12' }, 'other-channel');
    const b = await waitBatch(c, (await c.post('/api/fleet/commit', { previewId: pv.previewId, hash: pv.hash })).body.batchId);
    expect(b.rows[0]).toMatchObject({ status: 'error', error: 'اللوحة مكررة داخل حسابك' });
    expect(b.counts.needsReview).toBe(1);
  });
});

describe('٠٩ إضافة سائق وتعارض ربط', () => {
  it('يربط المصرح، يعرض التعارض والدعوة، ويرفض الربط خارج الحساب', async () => {
    const t = await setup();
    const c = t.client();
    await login(c, 'U-OWNER');
    const up = (await xl(c, 'drivers', 'drivers-3.xlsx')).body;
    const pv = (await c.post('/api/fleet/drivers/preview', { origin: 'excel', excelUploadId: up.uploadId })).body;
    expect(pv.counts).toMatchObject({ total: 3, accepted: 1, conflicts: 1, needsFix: 1 });
    expect(pv.items[0]).toMatchObject({ status: 'conflict', conflict: { currentDriver: 'سعيد اليامي', options: ['replace', 'skip'] } });
    expect(pv.items[2].errors).toEqual(['المركبة غير موجودة في حسابك']);
    expect(JSON.stringify(pv.items[2])).not.toContain('ACC-RUWAD');
    const b = await waitBatch(c, (await c.post('/api/fleet/commit', { previewId: pv.previewId, hash: pv.hash })).body.batchId);
    expect(b.rows[0]).toMatchObject({ status: 'saved', result: { inviteStatus: 'pending' } });
    // اعتماد الاستبدال صراحة
    const pv2 = (await c.post('/api/fleet/drivers/preview', { origin: 'excel', excelUploadId: up.uploadId, replaceRows: [2] })).body;
    expect(pv2.items[0].status).toBe('ok');
    expect(pv2.items[1].status).toBe('already_linked');
    const b2 = await waitBatch(c, (await c.post('/api/fleet/commit', { previewId: pv2.previewId, hash: pv2.hash })).body.batchId);
    expect(b2.rows[0].result.replaced).toBe(1);
    expect((await t.core.fleet.vehicleDrivers('ACC-DEMO-1', 'VH-1')).map((d) => d.phone)).toEqual(['+966500000201']);
  });
  it('مدير فرع الرياض لا يربط سائقًا بمركبة في جدة', async () => {
    const t = await setup();
    const c = t.client();
    await login(c, 'U-RUH');
    const pv = (await c.post('/api/fleet/drivers/preview', { origin: 'form', items: [{ name: 'سائق جدة', phone: '0500000301', vehicle: 'د ر س 5678' }] })).body;
    expect(pv.items[0].errors).toEqual(['لا تملك صلاحية على فرع هذه المركبة']);
    expect(pv.counts.accepted).toBe(0);
  });
});

describe('١١ صلاحيات متعددة', () => {
  it('اطلاع فقط لا ينفذ، ومدير الفرع مقيد بفرعه، ولا وصول عبر الحسابات', async () => {
    const t = await setup();
    const viewer = t.client(), ruh = t.client(), owner = t.client(), other = t.client();
    await login(viewer, 'U-VIEW'); await login(ruh, 'U-RUH'); await login(owner, 'U-OWNER'); await login(other, 'U-RUWAD');
    expect((await viewer.get('/api/fleet/overview')).status).toBe(200);
    expect((await viewer.post('/api/fleet/vehicles/preview', { origin: 'form', items: [{ plate: 'ABJ 1', branch: 'RUH', policy: DIESEL60 }] })).status).toBe(403);
    expect((await viewer.upload('/api/fleet/excel/vehicles', 'v.xlsx', fs.readFileSync(path.join(XL, 'vehicles-5-clean.xlsx')))).status).toBe(403);
    const ov = (await ruh.get('/api/fleet/overview')).body;
    expect(ov.branches.map((b: any) => b.code)).toEqual(['RUH']);
    expect(ov.vehicles.every((v: any) => v.branchId === 'BR-RUH')).toBe(true);
    const pv = (await ruh.post('/api/fleet/vehicles/preview', { origin: 'form', items: [{ plate: 'ط ع ق 1', branch: 'JED', policy: DIESEL60 }, { plate: 'ط ع ق 2', branch: 'RUH', policy: DIESEL60 }] })).body;
    expect(pv.items[0].errors).toEqual(['لا تملك صلاحية إضافة مركبات في فرع جدة']);
    expect(pv.counts.accepted).toBe(1);
    expect((await ruh.post('/api/fleet/branches', { code: 'MED', name: 'فرع المدينة' })).status).toBe(403);
    // معاينة مستخدم آخر ودفعة حساب آخر
    expect((await owner.post('/api/fleet/commit', { previewId: pv.previewId, hash: pv.hash })).status).toBe(404);
    const cm = (await ruh.post('/api/fleet/commit', { previewId: pv.previewId, hash: pv.hash })).body;
    expect((await other.get(`/api/fleet/batches/${cm.batchId}`)).status).toBe(404);
    expect((await other.post(`/api/fleet/batches/${cm.batchId}/retry`)).status).toBe(404);
    const up = (await owner.upload('/api/fleet/excel/vehicles', 'v.xlsx', fs.readFileSync(path.join(XL, 'vehicles-5-clean.xlsx')))).body;
    expect((await ruh.post('/api/fleet/vehicles/preview', { origin: 'excel', excelUploadId: up.uploadId })).status).toBe(404);
    expect((await other.post('/api/fleet/vehicles/preview', { origin: 'excel', excelUploadId: up.uploadId })).status).toBe(404);
    // غير مسجل
    expect((await t.client().get('/api/fleet/overview')).status).toBe(401);
  });
  it('سجل التدقيق يحفظ ملخص تغييرات السياسة دون بيانات اتصال', async () => {
    const t = await setup();
    const c = t.client();
    await login(c, 'U-OWNER');
    const pv = (await c.post('/api/fleet/vehicles/preview', { origin: 'form', items: [{ plate: 'ن ه و 7', branch: 'RUH', policy: DIESEL60 }] })).body;
    await waitBatch(c, (await c.post('/api/fleet/commit', { previewId: pv.previewId, hash: pv.hash })).body.batchId);
    const row = t.ctx.db.prepare("SELECT * FROM audit_log WHERE action='fleet.vehicles.commit'").get() as any;
    expect(row).toMatchObject({ actor: 'U-OWNER', account_id: 'ACC-DEMO-1', status: 'completed' });
    expect(JSON.parse(row.summary).fuelPolicyChanges[0].policy).toEqual(DIESEL60);
    expect(row.op_ref).toMatch(/^OP-/);
  });
});
