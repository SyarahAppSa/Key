import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { setup, DOCS, Client } from './helpers.js';
import { splitByPages } from '../src/extraction/split.js';
import { locateValue } from '../src/services/source.js';
import { assessQuality, sharpness, toGray } from '../../web/src/app/capture/quality.js';

const tokenOf = (url: string) => url.split('#t=')[1];
const pub = (c: Client, method: string, url: string, headers: Record<string, string>, payload?: any) => c.req(method, url, payload, headers);
function multipart(filename: string, buf: Buffer) {
  const boundary = '----mft' + Math.random().toString(16).slice(2);
  return {
    payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), buf, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    type: `multipart/form-data; boundary=${boundary}`,
  };
}
const file = (n: string) => fs.readFileSync(path.join(DOCS, n));

describe('ملف PDF واحد فيه كل الأوراق', () => {
  it('يقسم الصفحات حسب النوع، والصفحة المجهولة تُلحق بما قبلها', () => {
    const lines = [
      { text: 'السجل التجاري', page: 1 }, { text: 'رقم السجل التجاري: 1010987654', page: 1 },
      { text: 'ملحق بلا عنوان', page: 2 },
      { text: 'شهادة التسجيل في ضريبة القيمة المضافة', page: 3 }, { text: 'العنوان الوطني', page: 4 },
    ];
    const s = splitByPages(lines, 4);
    expect(s.map((x) => [x.kind, x.from, x.to])).toEqual([['cr', 1, 2], ['vat', 3, 3], ['address', 4, 4]]);
    // ملف من نوع واحد بعدة صفحات لا يُقسم
    expect(splitByPages([{ text: 'السجل التجاري', page: 1 }, { text: 'تابع', page: 2 }], 2)).toEqual([]);
  });

  it('يكتشف السجل والضريبة والعنوان داخل الملف ويقرأ كل واحد وحده', async () => {
    const t = await setup();
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    const r = await c.doc(d.id, '12-combined-alofoq.pdf');
    expect(r.status).toBe(200);
    expect(r.body.document).toMatchObject({ kind: 'bundle', status: 'split', pages: 3 });
    expect(r.body.document.parts.map((p: any) => [p.kind, p.status, p.pageFrom, p.pageTo])).toEqual([['cr', 'read', 1, 1], ['vat', 'read', 2, 2], ['address', 'read', 3, 3]]);
    const v = r.body.draft;
    expect(v.fields.crNumber).toMatchObject({ value: '1010987654', page: 1 });
    expect(v.fields.vatNumber).toMatchObject({ value: '310987654300003', page: 2 });
    expect(v.fields.addrPostalCode).toMatchObject({ value: '12214', page: 3 });
    expect(v.documents.filter((x: any) => x.parentId === r.body.document.id)).toHaveLength(3);
    expect(v.next).toBe('review');
    // حذف جزء واحد يبقي البقية، والملف الأصلي يبقى لأن أجزاءه مستخدمة
    const vatPart = r.body.document.parts[1].id;
    let del = await c.req('DELETE', `/api/drafts/${d.id}/documents/${vatPart}`);
    expect(del.body.fields.vatNumber.status).toBe('missing');
    expect(del.body.fields.crNumber.value).toBe('1010987654');
    // حذف الملف المجمّع يحذف أجزاءه
    del = await c.req('DELETE', `/api/drafts/${d.id}/documents/${r.body.document.id}`);
    expect(del.body.documents.every((x: any) => x.replaced)).toBe(true);
    expect(del.body.next).toBe('upload');
  });
});

describe('فحص جودة صورة الكاميرا (دوال صافية)', () => {
  const W = 640, H = 800;
  const page = (bg: number, ink = true) => {
    const px = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      // «أسطر نص»: خطوط داكنة رفيعة متقطعة
      const text = ink && y % 40 < 6 && y > 80 && y < 700 && x > 60 && x < 580 && (x % 23) < 15;
      const v = text ? 30 : bg;
      const i = (y * W + x) * 4; px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255;
    }
    return px;
  };
  const blur = (px: Uint8ClampedArray, r: number) => {
    const out = new Uint8ClampedArray(px.length);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let s = 0, n = 0;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const yy = Math.min(H - 1, Math.max(0, y + dy)), xx = Math.min(W - 1, Math.max(0, x + dx)); s += px[(yy * W + xx) * 4]; n++; }
      const i = (y * W + x) * 4; out[i] = out[i + 1] = out[i + 2] = s / n; out[i + 3] = 255;
    }
    return out;
  };
  it('صفحة واضحة تمر، والمموهة تُرفض قبل الرفع', () => {
    const sharp = page(225);
    const q = assessQuality(sharp, W, H);
    expect(q).toMatchObject({ ok: true, blurry: false, glare: false });
    const b = assessQuality(blur(sharp, 6), W, H);
    expect(b.blurry).toBe(true);
    expect(b.ok).toBe(false);
    expect(b.issues.join()).toContain('غير واضحة');
    expect(sharpness(toGray(sharp, W, H), W, H)).toBeGreaterThan(sharpness(toGray(blur(sharp, 3), W, H), W, H) * 4);
  });
  it('اللمعان: بقعة محروقة على ورق رمادي تُكتشف، والورق الأبيض الكامل ليس لمعانًا', () => {
    const px = page(220);
    for (let y = 200; y < 450; y++) for (let x = 150; x < 450; x++) { const i = (y * W + x) * 4; px[i] = px[i + 1] = px[i + 2] = 255; }
    expect(assessQuality(px, W, H)).toMatchObject({ glare: true, ok: false });
    expect(assessQuality(page(255), W, H).glare).toBe(false);
  });
  it('الصورة المظلمة والصغيرة', () => {
    expect(assessQuality(page(20, false), W, H).dark).toBe(true);
    const small = new Uint8ClampedArray(200 * 150 * 4).fill(230);
    expect(assessQuality(small, 200, 150).lowRes).toBe(true);
  });
});

describe('اطلب الورقة من صاحبها', () => {
  it('رابط لمستند واحد، لا يكشف المسودة، يُستخدم مرة واحدة، ومعزول عن الجلسات الأخرى', async () => {
    const t = await setup();
    const owner = t.client(), other = t.client(), holder = t.client();
    const d = (await owner.post('/api/drafts')).body;
    await owner.doc(d.id, '01-cr-alofoq.pdf');
    await other.post('/api/drafts');
    // غير المالك: نفس 404 للمسودة المفقودة وغير المملوكة
    const foreign = await other.post(`/api/drafts/${d.id}/doc-requests`, { kind: 'vat' });
    const missing = await other.post(`/api/drafts/d_nope/doc-requests`, { kind: 'vat' });
    expect(foreign.status).toBe(404); expect(missing.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    const rq = await owner.post(`/api/drafts/${d.id}/doc-requests`, { kind: 'vat' });
    expect(rq.status).toBe(200);
    expect(rq.body.url).toMatch(/\/r#t=[A-Za-z0-9_-]{40,}$/);
    const tok = tokenOf(rq.body.url);
    // الرمز محفوظ كبصمة فقط
    const row = t.ctx.db.prepare('SELECT * FROM doc_requests WHERE id=?').get(rq.body.id) as any;
    expect(JSON.stringify(row)).not.toContain(tok);
    expect(JSON.stringify(t.ctx.db.prepare('SELECT * FROM audit_log').all())).not.toContain(tok);
    // صاحب الورقة يرى نوع المستند فقط
    const info = await pub(holder, 'GET', '/api/share/request', { 'x-share-token': tok });
    expect(info.status).toBe(200);
    expect(Object.keys(info.body).sort()).toEqual(['attemptsLeft', 'expiresAt', 'kind', 'kindLabel']);
    const s = JSON.stringify(info.body);
    for (const secret of ['1010987654', 'الأفق', d.ref, d.id]) expect(s).not.toContain(secret);
    // لا يقدر يقرأ المسودة بجلسته
    expect([401, 404]).toContain((await holder.get(`/api/drafts/${d.id}`)).status);
    // CSRF: الرفع العام يتطلب الترويسة أيضًا
    const mpBad = multipart('vat.pdf', file('02-vat-alofoq.pdf'));
    expect((await holder.req('POST', '/api/share/request/upload', mpBad.payload, { 'x-share-token': tok, 'content-type': mpBad.type, 'x-miftah': '' })).status).toBe(403);
    // ورقة من نوع آخر: لا تدخل المسودة ويبقى الرابط صالحًا
    const wrong = multipart('cr.pdf', file('04-cr-almadar.pdf'));
    const w = await pub(holder, 'POST', '/api/share/request/upload', { 'x-share-token': tok, 'content-type': wrong.type }, wrong.payload);
    expect(w.body.ok).toBe(false);
    let v = (await owner.get(`/api/drafts/${d.id}`)).body;
    expect(v.fields.crNumber.value).toBe('1010987654');
    expect(v.documents.filter((x: any) => !x.replaced)).toHaveLength(1);
    // الورقة المطلوبة
    const ok = multipart('vat.pdf', file('02-vat-alofoq.pdf'));
    const up = await pub(holder, 'POST', '/api/share/request/upload', { 'x-share-token': tok, 'content-type': ok.type }, ok.payload);
    expect(up.body).toMatchObject({ ok: true, kindLabel: 'شهادة الضريبة' });
    expect(JSON.stringify(up.body)).not.toContain('310987654300003');
    v = (await owner.get(`/api/drafts/${d.id}`)).body;
    expect(v.fields.vatNumber.value).toBe('310987654300003');
    const list = (await owner.get(`/api/drafts/${d.id}/doc-requests`)).body;
    expect(list[0]).toMatchObject({ kind: 'vat', status: 'fulfilled' });
    // استخدام واحد فقط
    expect((await pub(holder, 'GET', '/api/share/request', { 'x-share-token': tok })).status).toBe(404);
    const again = multipart('vat.pdf', file('02-vat-alofoq.pdf'));
    expect((await pub(holder, 'POST', '/api/share/request/upload', { 'x-share-token': tok, 'content-type': again.type }, again.payload)).status).toBe(404);
  });

  it('ينتهي بعد المدة، ويُلغى، والجديد يلغي القديم لنفس النوع', async () => {
    const t = await setup();
    const owner = t.client(), holder = t.client();
    const d = (await owner.post('/api/drafts')).body;
    const a = (await owner.post(`/api/drafts/${d.id}/doc-requests`, { kind: 'address' })).body;
    t.ctx.db.prepare('UPDATE doc_requests SET expires_at=? WHERE id=?').run(Date.now() - 1, a.id);
    const expired = await pub(holder, 'GET', '/api/share/request', { 'x-share-token': tokenOf(a.url) });
    expect(expired.status).toBe(404);
    expect((await owner.get(`/api/drafts/${d.id}/doc-requests`)).body[0].status).toBe('expired');
    const b = (await owner.post(`/api/drafts/${d.id}/doc-requests`, { kind: 'cr' })).body;
    const b2 = (await owner.post(`/api/drafts/${d.id}/doc-requests`, { kind: 'cr' })).body;
    expect((await pub(holder, 'GET', '/api/share/request', { 'x-share-token': tokenOf(b.url) })).status).toBe(404);
    expect((await pub(holder, 'GET', '/api/share/request', { 'x-share-token': tokenOf(b2.url) })).status).toBe(200);
    await owner.req('DELETE', `/api/drafts/${d.id}/doc-requests/${b2.id}`);
    const rv = await pub(holder, 'GET', '/api/share/request', { 'x-share-token': tokenOf(b2.url) });
    expect(rv.status).toBe(404);
    // نفس الرد لرمز لم يوجد قط
    expect((await pub(holder, 'GET', '/api/share/request', { 'x-share-token': 'x'.repeat(43) })).body).toEqual(rv.body);
    expect((await owner.post(`/api/drafts/${d.id}/doc-requests`, { kind: 'passport' })).status).toBe(400);
  });

  it('حد المعدل على الرابط العام', async () => {
    process.env.PUBLIC_LINK_RATE_PER_MIN = '3';
    try {
      const t = await setup();
      const c = t.client();
      const codes = [];
      for (let i = 0; i < 5; i++) codes.push((await pub(c, 'GET', '/api/share/request', { 'x-share-token': 'bad' + i })).status);
      expect(codes).toEqual([404, 404, 404, 429, 429]);
    } finally { delete process.env.PUBLIC_LINK_RATE_PER_MIN; }
  });
});

describe('صوّرها بجوالك وكمّل على الكمبيوتر (QR)', () => {
  it('الجوال يمسح الرمز مرة واحدة، والكمبيوتر يؤكد الرمز القصير، ثم تظهر الأوراق في جلسة الكمبيوتر', async () => {
    const t = await setup();
    const desk = t.client(), phone = t.client(), attacker = t.client();
    const d = (await desk.post('/api/drafts')).body;
    const link = await desk.post(`/api/drafts/${d.id}/device-links`, {});
    expect(link.status).toBe(200);
    expect(link.body.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(Buffer.from(link.body.qr.split(',')[1], 'base64').toString()).toContain('<svg');
    const tok = tokenOf(link.body.url);
    // جلسة أخرى لا ترى حالة الربط ولا تؤكده
    await attacker.post('/api/drafts');
    expect((await attacker.get(`/api/drafts/${d.id}/device-links/${link.body.id}`)).status).toBe(404);
    const cl = await pub(phone, 'POST', '/api/handoff/claim', { 'x-link-token': tok }, {});
    expect(cl.status).toBe(200);
    expect(cl.body.code).toMatch(/^\d{4}$/);
    const key = cl.body.phoneKey;
    // الرمز يُستهلك مرة واحدة
    expect((await pub(attacker, 'POST', '/api/handoff/claim', { 'x-link-token': tok }, {})).status).toBe(404);
    // قبل التأكيد لا رفع
    const mp = multipart('vat.jpg', fs.readFileSync(path.join(DOCS, 'camera/page-vat.jpg')));
    expect((await pub(phone, 'POST', '/api/handoff/upload', { 'x-phone-key': key, 'content-type': mp.type }, mp.payload)).status).toBe(409);
    expect((await attacker.post(`/api/drafts/${d.id}/device-links/${link.body.id}/confirm`, { code: cl.body.code })).status).toBe(404);
    const wrong = await desk.post(`/api/drafts/${d.id}/device-links/${link.body.id}/confirm`, { code: cl.body.code === '0000' ? '1111' : '0000' });
    expect(wrong.body).toMatchObject({ ok: false, attemptsLeft: 4 });
    expect((await desk.post(`/api/drafts/${d.id}/device-links/${link.body.id}/confirm`, { code: cl.body.code })).body).toEqual({ ok: true });
    // الرفع من الجوال يظهر في مسودة الكمبيوتر
    const up = await pub(phone, 'POST', '/api/handoff/upload', { 'x-phone-key': key, 'content-type': mp.type }, mp.payload);
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ kind: 'vat', kindLabel: 'شهادة الضريبة' });
    const v = (await desk.get(`/api/drafts/${d.id}`)).body;
    expect(v.fields.vatNumber.value).toBe('310987654300003');
    // الجوال لا يرى بيانات المسودة
    const st = await pub(phone, 'GET', '/api/handoff/state', { 'x-phone-key': key });
    expect(st.body.status).toBe('confirmed');
    for (const secret of ['310987654300003', d.ref, 'الأفق']) expect(JSON.stringify(st.body)).not.toContain(secret);
    expect(JSON.stringify(t.ctx.db.prepare('SELECT * FROM device_links').all())).not.toContain(key);
    // انتهاء الصلاحية
    t.ctx.db.prepare('UPDATE device_links SET expires_at=? WHERE id=?').run(Date.now() - 1, link.body.id);
    expect((await pub(phone, 'GET', '/api/handoff/state', { 'x-phone-key': key })).status).toBe(404);
    expect((await desk.get(`/api/drafts/${d.id}/device-links/${link.body.id}`)).body.status).toBe('expired');
  });
  it('خمس محاولات خاطئة تلغي الربط', async () => {
    const t = await setup();
    const desk = t.client(), phone = t.client();
    const d = (await desk.post('/api/drafts')).body;
    const link = (await desk.post(`/api/drafts/${d.id}/device-links`, {})).body;
    const cl = (await pub(phone, 'POST', '/api/handoff/claim', { 'x-link-token': tokenOf(link.url) }, {})).body;
    const bad = cl.code === '0000' ? '1111' : '0000';
    for (let i = 0; i < 5; i++) await desk.post(`/api/drafts/${d.id}/device-links/${link.id}/confirm`, { code: bad });
    expect((await desk.get(`/api/drafts/${d.id}/device-links/${link.id}`)).body.status).toBe('revoked');
    expect((await desk.post(`/api/drafts/${d.id}/device-links/${link.id}/confirm`, { code: cl.code })).status).toBe(409);
  });
});

describe('أكمل مع موظف', () => {
  it('الملخص بلا محتوى مستندات ولا رموز، ولا شيء يُشارك بدون موافقة', async () => {
    const t = await setup();
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    await c.doc(d.id, '01-cr-alofoq.pdf');
    await c.doc(d.id, '06-vat-conflict.pdf');
    const pv = await c.post(`/api/drafts/${d.id}/handoff/preview`, { reason: 'data_mismatch' });
    expect(pv.status).toBe(200);
    const s = JSON.stringify(pv.body.summary);
    for (const secret of ['1010987654', '1010987655', '310555555500003', 'الأفق', '.pdf']) expect(s).not.toContain(secret);
    expect(pv.body.summary).toMatchObject({ step: 'مراجعة البيانات', reason: 'البيانات المقروءة غير صحيحة' });
    expect(pv.body.summary.stuck).toContain('قيم متعارضة بين المستندات');
    expect(pv.body.summary.missingDocuments).toEqual(['العنوان الوطني']);
    // بلا موافقة
    const no = await c.post(`/api/drafts/${d.id}/handoff`, { hash: pv.body.hash, reason: 'data_mismatch' });
    expect(no.status).toBe(422);
    expect(t.ctx.db.prepare('SELECT COUNT(*) c FROM handoffs').get()).toMatchObject({ c: 0 });
    expect((await c.get('/api/agent/handoffs')).body).toEqual([]);
    // ملخص قديم
    expect((await c.post(`/api/drafts/${d.id}/handoff`, { consent: true, hash: 'x', reason: 'data_mismatch' })).status).toBe(409);
    const ok = await c.post(`/api/drafts/${d.id}/handoff`, { consent: true, hash: pv.body.hash, reason: 'data_mismatch' });
    expect(ok.body.ref).toMatch(/^HO-/);
    const inbox = (await c.get('/api/agent/handoffs')).body;
    expect(inbox).toHaveLength(1);
    expect(inbox[0].summary.caseRef).toBe(d.ref);
    expect(JSON.stringify(inbox)).not.toContain('1010987654');
    // غير المالك
    const o = t.client(); await o.post('/api/drafts');
    expect((await o.post(`/api/drafts/${d.id}/handoff/preview`, {})).status).toBe(404);
  });
  it('صندوق الموظف غير متاح خارج البيئة التجريبية', async () => {
    const t = await setup({ MIFTAH_DEMO_MODE: 'false' });
    try { expect((await t.client().get('/api/agent/handoffs')).status).toBe(404); }
    finally { process.env.MIFTAH_DEMO_MODE = 'true'; }
  });
});

describe('ورّني من وين جبت الرقم', () => {
  it('يعيد صفحة المستند ومكان القيمة للمالك فقط', async () => {
    const t = await setup();
    const c = t.client(), o = t.client();
    const d = (await c.post('/api/drafts')).body;
    await c.doc(d.id, '12-combined-alofoq.pdf');
    const src = await c.get(`/api/drafts/${d.id}/fields/vatNumber/source`);
    expect(src.status).toBe(200);
    expect(src.body).toMatchObject({ available: true, value: '310987654300003', page: 2, method: 'exact' });
    expect(src.body.boxes).toHaveLength(1);
    const b = src.body.boxes[0];
    for (const k of ['x', 'y', 'w', 'h']) { expect(b[k]).toBeGreaterThanOrEqual(0); expect(b[k]).toBeLessThanOrEqual(1); }
    const img = await c.get(src.body.image);
    expect(img.status).toBe(200);
    expect(img.raw.headers['content-type']).toBe('image/png');
    // جلسة أخرى: 404 للمصدر ولصورة الصفحة
    await o.post('/api/drafts');
    expect((await o.get(`/api/drafts/${d.id}/fields/vatNumber/source`)).status).toBe(404);
    expect((await o.get(src.body.image)).status).toBe(404);
    // صفحة خارج نطاق جزء الضريبة
    expect((await c.get(src.body.image.replace(/\/pages\/2$/, '/pages/1'))).status).toBe(404);
    // حقل أدخله العميل: لا مصدر
    await c.patch(`/api/drafts/${d.id}/fields`, { email: 'a@b.example' });
    expect((await c.get(`/api/drafts/${d.id}/fields/email/source`)).body.available).toBe(false);
  });
  it('صورة: مربعات الكلمات من OCR', async () => {
    const t = await setup();
    const c = t.client();
    const d = (await c.post('/api/drafts')).body;
    await c.doc(d.id, '03-address-alofoq.png');
    const src = (await c.get(`/api/drafts/${d.id}/fields/addrPostalCode/source`)).body;
    expect(src).toMatchObject({ available: true, value: '12214', method: 'exact' });
    expect(src.boxes[0].w).toBeLessThan(0.5);
  });
  it('تحديد القيمة في عناصر نص مجزأة', () => {
    const tk = (text: string, x: number, line = '1') => ({ text, line, box: { x, y: 0.1, w: 0.05, h: 0.02 } });
    expect(locateValue([tk('الرقم الضريبي:', 0.6), tk('310987654300003', 0.2)], '310987654300003', ['الرقم الضريبي']).method).toBe('exact');
    const r = locateValue([tk('الاسم', 0.7), tk('شركة', 0.4), tk('الأفق', 0.3)], 'شركة الأفق', []);
    expect(r).toMatchObject({ method: 'exact' });
    expect(r.boxes[0].x).toBeCloseTo(0.3);
    expect(locateValue([tk('الرقم الضريبي', 0.6)], '399', ['الرقم الضريبي']).method).toBe('line');
  });
});
