import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { setup, registerAlofoq, waitBatch, DOCS } from './helpers.js';

describe('٠١ تسجيل مكتمل + ٠٥ أول مركبة', () => {
  it('يقرأ المستندات ويفتح حسابًا واحدًا ثم يحفظ أول مركبة بسياستها', async () => {
    const t = await setup();
    const c = t.client();
    const r = await registerAlofoq(t, c);
    expect(r.view.blocking).toEqual([]);
    expect(r.view.fields.crNumber).toMatchObject({ value: '1010987654', source: 'verified', docName: '01-cr-alofoq.pdf', page: 1 });
    expect(r.view.fields.vatNumber).toMatchObject({ value: '310987654300003', source: 'document' });
    expect(r.view.fields.addrShortCode).toMatchObject({ value: 'RAKA2929', source: 'document' });
    expect(r.view.fields.phone.value).toBe('+966551234567');
    expect(r.view.authorization).toMatchObject({ basis: 'cr_manager', satisfied: true });
    expect(r.check.verified).toBe(true);
    expect(r.submit.status).toBe(200);
    expect(r.submit.body.account).toMatchObject({ outcome: 'created', accountStatus: 'active' });
    expect(r.submit.body.draft.next).toBe('first_vehicle');
    expect(t.core.all('account').filter((a: any) => a.crNumber === '1010987654')).toHaveLength(1);
    // أول مركبة: «ديزل، ٦٠ لتر يوميًا»
    const me = (await c.get('/api/me')).body;
    expect(me.user.role).toBe('owner');
    const pv = await c.post('/api/fleet/vehicles/preview', { origin: 'form', draftId: r.draftId, items: [{ plate: 'أ ب ح ١٢٣٤', policy: { fuelType: 'diesel', value: 60, unit: 'liter', period: 'daily' } }] });
    expect(pv.status).toBe(200);
    expect(pv.body.items[0]).toMatchObject({ plateDisplay: 'ا ب ح 1234', branchName: 'الفرع الرئيسي', policyText: 'ديزل، 60 لتر يومي', status: 'ok' });
    const cm = await c.post('/api/fleet/commit', { previewId: pv.body.previewId, hash: pv.body.hash });
    const b = await waitBatch(c, cm.body.batchId);
    expect(b.rows[0]).toMatchObject({ status: 'saved', result: { vehicleStatus: 'active', policy: { fuelType: 'diesel', value: 60, unit: 'liter', period: 'daily' } } });
    const d = (await c.get(`/api/drafts/${r.draftId}`)).body;
    expect(d.next).toBe('done');
    expect(d.firstVehicle).toMatchObject({ saved: true, vehicleStatus: 'active' });
    // إعادة الاعتماد لنفس المعاينة لا تكرر المركبة
    const again = await c.post('/api/fleet/commit', { previewId: pv.body.previewId, hash: pv.body.hash });
    expect(again.body).toMatchObject({ batchId: cm.body.batchId, replay: true });
    // ١٢: القياس
    const m = (await c.get('/api/metrics/journeys')).body;
    expect(m.completed).toBe(1);
    expect(m.journeys[0].totalMs).toBeGreaterThan(0);
    expect(m.withinTarget).toBe(1);
    expect(JSON.stringify(m)).not.toContain('1010987654');
    expect(JSON.stringify(m)).not.toContain('551234567');
  });
});

describe('٠٢ ملف غير واضح أو حقلان متعارضان', () => {
  it('يعرض التعارض، يحفظ بقية المسودة، ويطلب إعادة رفع المستند المتأثر وحده', async () => {
    const t = await setup();
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    await c.doc(d.id, '01-cr-alofoq.pdf');
    const vat = await c.doc(d.id, '06-vat-conflict.pdf');
    let v = vat.body.draft;
    expect(v.fields.crNumber.status).toBe('conflict');
    expect(v.fields.crNumber.candidates.map((x: any) => x.value).sort()).toEqual(['1010987654', '1010987655']);
    expect(v.fields.companyName.status).toBe('conflict');
    expect(v.next).toBe('review');
    // الصورة غير الواضحة
    const blurry = await c.doc(d.id, '07-cr-blurry.jpg');
    expect(blurry.body.document.status).toBe('needs_review');
    expect(blurry.body.document.error).toBeTruthy();
    // استبدال شهادة الضريبة بالصحيحة يحل التعارض ويُبقي البقية
    const rep = await c.doc(d.id, '02-vat-alofoq.pdf', vat.body.document.id);
    v = rep.body.draft;
    expect(v.fields.crNumber).toMatchObject({ status: 'ok', value: '1010987654' });
    expect(v.fields.companyName.status).toBe('ok');
    expect(v.documents.find((x: any) => x.id === vat.body.document.id).replaced).toBe(true);
    // تصحيح العميل يُسجّل مصدره
    v = (await c.patch(`/api/drafts/${d.id}/fields`, { addrCity: 'الرياض', addrDistrict: 'العليا', addrBuildingNo: '2929', addrPostalCode: '12214' })).body;
    expect(v.fields.addrCity.source).toBe('customer');
  });
  it('PDF ممسوح ضوئيًا يُقرأ بـ OCR', async () => {
    const t = await setup();
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    const r = await c.doc(d.id, '11-address-scanned.pdf');
    expect(r.body.document.kind).toBe('address');
    expect(r.body.draft.fields.addrPostalCode.value).toBe('12214');
  });
  it('سجل موقوف حسب المصدر المعتمد: يُحال للمسار المعتمد (قيد المراجعة)', async () => {
    const t = await setup();
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    await c.doc(d.id, '10-cr-suspended.pdf');
    let v = (await c.patch(`/api/drafts/${d.id}/fields`, { vatNumber: '300000000000003', addrShortCode: 'JEDA1234', addrBuildingNo: '1234', addrDistrict: 'الروضة', addrCity: 'جدة', addrPostalCode: '23435', email: 'a@sahil.example', phone: '0559990000', repName: 'ماجد علي الزهراني' })).body;
    expect(v.registry).toMatchObject({ found: true, status: 'suspended' });
    v = (await c.post(`/api/drafts/${d.id}/review/confirm`, { hash: v.review.hash })).body;
    const s = (await c.post(`/api/drafts/${d.id}/verification/send`, { channel: 'sms' })).body;
    await c.post(`/api/drafts/${d.id}/verification/check`, { channel: 'sms', challengeId: s.challengeId, code: t.verification.lastCode('+966559990000') });
    const sub = (await c.post(`/api/drafts/${d.id}/submit`)).body;
    expect(sub.account).toMatchObject({ outcome: 'created', accountStatus: 'pending_review' });
    expect(sub.account.nextStep).toBeTruthy();
    expect(sub.draft.next).toBe('pending_review');
    // لا تُضاف مركبات قبل التفعيل
    const pv = await c.post('/api/fleet/vehicles/preview', { origin: 'form', items: [{ plate: 'ABJ 1', policy: { fuelType: 'diesel', value: 1, unit: 'liter', period: 'daily' } }] });
    expect(pv.status).toBe(409);
  });
  it('الافتراضي: لا يُطلب إثبات تفويض، وممثل غير مدير يكمل مباشرة', async () => {
    const t = await setup({ AUTHORIZATION_POLICY: 'none' });
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    await c.doc(d.id, '04-cr-almadar.pdf');
    const v = (await c.patch(`/api/drafts/${d.id}/fields`, { vatNumber: '300000000000003', addrShortCode: 'DMMA1234', addrBuildingNo: '1234', addrDistrict: 'الشاطئ', addrPostalCode: '32415', email: 'ops@madar.example', phone: '0558880000', repName: 'هند خالد المطيري' })).body;
    expect(v.authorization).toMatchObject({ basis: 'not_required', satisfied: true });
    expect((await c.post(`/api/drafts/${d.id}/review/confirm`, { hash: v.review.hash })).status).toBe(200);
  });
  it('ممثل غير مدير: يطلب خطاب تفويض ثم يحيل للمراجعة', async () => {
    const t = await setup();
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    await c.doc(d.id, '04-cr-almadar.pdf');
    let v = (await c.patch(`/api/drafts/${d.id}/fields`, { vatNumber: '300000000000003', addrShortCode: 'DMMA1234', addrBuildingNo: '1234', addrDistrict: 'الشاطئ', addrPostalCode: '32415', email: 'ops@madar.example', phone: '0558880000', repName: 'هند خالد المطيري' })).body;
    expect(v.authorization.satisfied).toBe(false);
    const bad = await c.post(`/api/drafts/${d.id}/review/confirm`, { hash: v.review.hash });
    expect(bad.status).toBe(422);
    v = (await c.doc(d.id, '05-authorization-almadar.pdf')).body.draft;
    expect(v.authorization).toMatchObject({ satisfied: true, basis: 'authorization_letter' });
  });
});

describe('٠٣ الرموز', () => {
  it('خاطئ، منتهي، مستخدم، أحدث منه، حدود الإرسال والمحاولات، وتغيير الرقم', async () => {
    const t = await setup({ OTP_RESEND_COOLDOWN_SECONDS: '0', OTP_MAX_ATTEMPTS: '3', OTP_MAX_SENDS_PER_HOUR: '5' });
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    for (const f of ['01-cr-alofoq.pdf', '02-vat-alofoq.pdf', '03-address-alofoq.png']) await c.doc(d.id, f);
    let v = (await c.patch(`/api/drafts/${d.id}/fields`, { email: 'ops@alofoq.example', phone: '0551111111', repName: 'سالم عبدالله القحطاني' })).body;
    // قبل التأكيد لا يُرسل رمز
    expect((await c.post(`/api/drafts/${d.id}/verification/send`, { channel: 'sms' })).status).toBe(409);
    v = (await c.post(`/api/drafts/${d.id}/review/confirm`, { hash: v.review.hash })).body;
    const send = async () => (await c.post(`/api/drafts/${d.id}/verification/send`, { channel: 'sms' })).body;
    const check = async (challengeId: string, code: string) => (await c.post(`/api/drafts/${d.id}/verification/check`, { channel: 'sms', challengeId, code })).body;
    const s1 = await send();
    expect(JSON.stringify(s1)).not.toContain(t.verification.lastCode('+966551111111'));
    expect((await check(s1.challengeId, '000000')).reason).toBe('invalid');
    // رمز أحدث يُبطل القديم
    const code1 = t.verification.lastCode('+966551111111')!;
    const s2 = await send();
    expect((await check(s1.challengeId, code1)).reason).toBe('superseded');
    // منتهي
    t.verification.expireAll();
    expect((await check(s2.challengeId, t.verification.lastCode('+966551111111')!)).reason).toBe('expired');
    // حد المحاولات
    const s3 = await send();
    await check(s3.challengeId, '111111'); await check(s3.challengeId, '222222');
    expect((await check(s3.challengeId, '333333')).reason).toBe('max_attempts');
    expect((await check(s3.challengeId, t.verification.lastCode('+966551111111')!)).reason).toBe('max_attempts');
    // نجاح ثم إعادة استخدام
    const s4 = await send();
    const code4 = t.verification.lastCode('+966551111111')!;
    expect((await check(s4.challengeId, code4)).verified).toBe(true);
    expect((await check(s4.challengeId, code4)).reason).toBe('used');
    // حد الإرسال بالساعة (٥)
    const s5 = await c.post(`/api/drafts/${d.id}/verification/send`, { channel: 'sms' });
    expect(s5.status).toBe(200);
    const s6 = await c.post(`/api/drafts/${d.id}/verification/send`, { channel: 'sms' });
    expect(s6.status).toBe(429);
    // تغيير الرقم يلغي التحقق ويتطلب تأكيدًا وتحققًا جديدين
    v = (await c.get(`/api/drafts/${d.id}`)).body;
    expect(v.verification.phone).toBe('verified');
    v = (await c.patch(`/api/drafts/${d.id}/fields`, { phone: '0552222222' })).body;
    expect(v.verification.phone).toBe('unverified');
    expect(v.review.confirmed).toBe(false);
    expect(v.next).toBe('review');
    expect((await c.post(`/api/drafts/${d.id}/submit`)).status).toBe(409);
  });
  it('الرمز مرتبط بالجلسة: جلسة أخرى لا تستطيع استخدامه', async () => {
    const t = await setup();
    const a = t.client(), b = t.client();
    const d = (await a.post('/api/drafts')).body;
    expect([401, 404]).toContain((await b.post(`/api/drafts/${d.id}/verification/check`, { channel: 'sms', challengeId: 'x', code: '123456' })).status);
    await b.post('/api/drafts');
    expect((await b.post(`/api/drafts/${d.id}/verification/check`, { channel: 'sms', challengeId: 'x', code: '123456' })).status).toBe(404);
  });
});

describe('٠٤ حساب قائم وإرسال متزامن', () => {
  it('حساب قائم: مسار آمن دون كشف تفاصيله', async () => {
    const t = await setup();
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    await c.doc(d.id, '09-cr-existing-ruwad.pdf');
    let v = (await c.patch(`/api/drafts/${d.id}/fields`, { vatNumber: '300000000000003', addrShortCode: 'RIYA1234', addrBuildingNo: '1234', addrDistrict: 'الملز', addrCity: 'الرياض', addrPostalCode: '12345', email: 'x@ruwad.example', phone: '0557770000', repName: 'خالد سعد العتيبي' })).body;
    v = (await c.post(`/api/drafts/${d.id}/review/confirm`, { hash: v.review.hash })).body;
    const s = (await c.post(`/api/drafts/${d.id}/verification/send`, { channel: 'sms' })).body;
    await c.post(`/api/drafts/${d.id}/verification/check`, { channel: 'sms', challengeId: s.challengeId, code: t.verification.lastCode('+966557770000') });
    const sub = (await c.post(`/api/drafts/${d.id}/submit`)).body;
    expect(sub.account.outcome).toBe('existing_account');
    expect(Object.keys(sub.account).sort()).toEqual(['outcome', 'requestRef']);
    expect(JSON.stringify(sub)).not.toContain('ACC-RUWAD');
    expect(sub.draft.next).toBe('existing_account');
    expect((await c.get('/api/me')).body.user).toBeNull();
  });
  it('إرسالان متزامنان وإعادة المحاولة = حساب واحد ونفس النتيجة', async () => {
    const t = await setup();
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    for (const f of ['01-cr-alofoq.pdf', '02-vat-alofoq.pdf', '03-address-alofoq.png']) await c.doc(d.id, f);
    let v = (await c.patch(`/api/drafts/${d.id}/fields`, { email: 'ops@alofoq.example', phone: '0551234567', repName: 'سالم عبدالله القحطاني' })).body;
    v = (await c.post(`/api/drafts/${d.id}/review/confirm`, { hash: v.review.hash })).body;
    const s = (await c.post(`/api/drafts/${d.id}/verification/send`, { channel: 'sms' })).body;
    await c.post(`/api/drafts/${d.id}/verification/check`, { channel: 'sms', challengeId: s.challengeId, code: t.verification.lastCode('+966551234567') });
    const [a, b] = await Promise.all([c.post(`/api/drafts/${d.id}/submit`), c.post(`/api/drafts/${d.id}/submit`)]);
    expect(a.status).toBe(200); expect(b.status).toBe(200);
    expect(a.body.account.accountId).toBe(b.body.account.accountId);
    const again = (await c.post(`/api/drafts/${d.id}/submit`)).body;
    expect(again).toMatchObject({ replay: true, account: { accountId: a.body.account.accountId } });
    expect(t.core.all('account').filter((x: any) => x.crNumber === '1010987654')).toHaveLength(1);
  });
  it('انقطاع بعد التنفيذ لدى خدمة التسجيل: نستعلم عن العملية الأصلية ولا نكرر', async () => {
    const t = await setup();
    t.core.faults.inject('registerCompany', 'timeout_after_commit', 1);
    const c = t.client();
    const r = await registerAlofoq(t, c);
    expect(r.submit.status).toBe(200);
    expect(r.submit.body.account.outcome).toBe('created');
    expect(t.core.all('account').filter((x: any) => x.crNumber === '1010987654')).toHaveLength(1);
  });
  it('خدمة التسجيل غير متاحة: تبقى المسودة وتنجح إعادة المحاولة', async () => {
    const t = await setup();
    t.core.faults.inject('registerCompany', 'fail', 1);
    const c = t.client();
    const r = await registerAlofoq(t, c);
    expect(r.submit.status).toBe(503);
    const again = await c.post(`/api/drafts/${r.draftId}/submit`);
    expect(again.status).toBe(200);
    expect(again.body.account.outcome).toBe('created');
  });
});

describe('٠٦ حد غامض أو خارج المدعوم', () => {
  it('المعاينة ترفض القيمة خارج المدعوم وتعرض النطاق، وتطلب السياسة الناقصة', async () => {
    const t = await setup();
    const c = t.client();
    await c.post('/api/demo/login', { userId: 'U-OWNER' });
    const pv = (await c.post('/api/fleet/vehicles/preview', { origin: 'form', items: [{ plate: 'ص ط ع 1', branch: 'RUH', policy: { fuelType: 'diesel', value: 900, unit: 'liter', period: 'daily' } }, { plate: 'ص ط ع 2', branch: 'RUH' }] })).body;
    expect(pv.counts.accepted).toBe(0);
    expect(pv.items[0].errors[0]).toContain('بين 1 و500');
    expect(pv.items[1].errors[0]).toContain('حدد سياسة الوقود');
    const i = (await c.post('/api/assist/interpret', { text: '٥٠٠ لكل السيارات' })).body;
    expect(i.intent).toBe('policy');
    expect(i.policy.scope).toBe('ambiguous');
  });
});

describe('١٠ الاستئناف من الجوال', () => {
  it('يعود لآخر خطوة بعد التحقق من الجوال المسجّل، ويرد بنفس الرسالة عند خطأ البيانات', async () => {
    const t = await setup();
    const desktop = t.client(), mobile = t.client();
    const d = (await desktop.post('/api/drafts')).body;
    await desktop.doc(d.id, '01-cr-alofoq.pdf');
    await desktop.patch(`/api/drafts/${d.id}/fields`, { phone: '0553334444', email: 'r@alofoq.example' });
    expect([401, 404]).toContain((await mobile.get(`/api/drafts/${d.id}`)).status);
    const wrong = (await mobile.post('/api/resume/start', { ref: d.ref, phone: '0550000000' })).body;
    const right = (await mobile.post('/api/resume/start', { ref: d.ref, phone: '0553334444' })).body;
    expect(Object.keys(wrong).sort()).toEqual(Object.keys(right).sort());
    expect(t.verification.inbox.filter((m) => m.to === '+966550000000')).toHaveLength(0);
    const bad = (await mobile.post('/api/resume/verify', { ref: d.ref, phone: '0553334444', challengeId: right.challengeId, code: '000000' })).body;
    expect(bad.ok).toBe(false);
    const ok = (await mobile.post('/api/resume/verify', { ref: d.ref, phone: '0553334444', challengeId: right.challengeId, code: t.verification.lastCode('+966553334444') })).body;
    expect(ok).toMatchObject({ ok: true, draftId: d.id });
    const v = (await mobile.get(`/api/drafts/${d.id}`)).body;
    expect(v.fields.crNumber.value).toBe('1010987654');
    expect(v.next).toBe('review');
    expect((await mobile.patch(`/api/drafts/${d.id}/fields`, { repName: 'سالم عبدالله القحطاني' })).status).toBe(200);
  });
});

describe('١١ ملفات غير موثوقة وعزل المسودات', () => {
  it('يرفض الملفات الخطرة أو المزيفة ويُبقي الأوامر داخل المستند بيانات', async () => {
    const t = await setup({ UPLOAD_MAX_BYTES: '300000' });
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    const eicar = Buffer.from('%PDF-1.4\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*\n');
    expect((await c.upload(`/api/drafts/${d.id}/documents`, 'cr.pdf', eicar)).body.document).toMatchObject({ status: 'rejected', error: 'الملف لم يجتز الفحص الأمني' });
    expect((await c.upload(`/api/drafts/${d.id}/documents`, 'cr.pdf', Buffer.from('MZ\x90\x00 not a pdf'))).body.document.status).toBe('rejected');
    expect((await c.upload(`/api/drafts/${d.id}/documents`, 'cr.png', fs.readFileSync(path.join(DOCS, '01-cr-alofoq.pdf')))).body.document.error).toContain('امتداد');
    expect((await c.upload(`/api/drafts/${d.id}/documents`, 'big.pdf', Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(400000)]))).body.document.error).toContain('حجم');
    expect((await c.upload(`/api/drafts/${d.id}/documents`, '../../etc/passwd.pdf', Buffer.from('%PDF-1.4 broken'))).body.document.name).toBe('passwd.pdf');
    const inj = (await c.doc(d.id, '08-cr-injection.pdf')).body;
    expect(inj.document.flags).toContain('untrusted_instructions_ignored');
    expect(inj.draft.fields.companyName.value).toBe('شركة الأفق للنقل المحدودة');
    expect((await c.get('/api/me')).body.user).toBeNull();
    // جلسة أخرى لا تقرأ ولا تعدل المسودة
    const other = t.client();
    await other.post('/api/drafts');
    expect((await other.get(`/api/drafts/${d.id}`)).status).toBe(404);
    expect((await other.patch(`/api/drafts/${d.id}/fields`, { email: 'x@y.co' })).status).toBe(404);
    expect((await other.doc(d.id, '01-cr-alofoq.pdf')).status).toBe(404);
  });
  it('حماية CSRF: طلب تعديل دون الترويسة يُرفض', async () => {
    const t = await setup();
    const res = await t.app.inject({ method: 'POST', url: '/api/drafts' });
    expect(res.statusCode).toBe(403);
  });
});

describe('مفتاح التفعيل', () => {
  it('في وضع التجربة المحدودة لا تظهر الميزة إلا برمز التجربة، ويبقى المسار المعتاد', async () => {
    const t = await setup({ MIFTAH_ROLLOUT: 'pilot' });
    const c = t.client();
    expect((await c.get('/api/config/public')).body.miftahAvailable).toBe(false);
    expect((await c.post('/api/drafts')).status).toBe(404);
    expect((await c.post('/api/pilot', { code: 'WRONG' })).status).toBe(404);
    expect((await c.post('/api/pilot', { code: 'PILOT-2026' })).status).toBe(200);
    expect((await c.post('/api/drafts')).status).toBe(200);
    const off = await setup({ MIFTAH_ENABLED: 'false' });
    const c2 = off.client();
    await c2.post('/api/pilot', { code: 'PILOT-2026' });
    expect((await c2.post('/api/drafts')).status).toBe(404);
    expect((await c2.get('/api/health')).status).toBe(200);
  });
});
