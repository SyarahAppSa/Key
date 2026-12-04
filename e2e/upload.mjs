// اختبار رفع المستندات على الجوال (iPhone 13) ببيانات اصطناعية — يتطلب خادمًا يعمل:
// BASE_URL=http://localhost:8090 node e2e/upload.mjs
// (أ) ملف PDF واحد فيه كل الأوراق  (ب) تصوير عدة صفحات بالكاميرا  (ج) صفحة غير واضحة يُعاد تصويرها وحدها
// (د) «الشهادة عند المحاسب» ورابط لصاحب الورقة  (هـ) الكاميرا غير متاحة  (و) QR من الكمبيوتر إلى الجوال
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'http://localhost:8090';
const DOCS = path.resolve(here, '../demo/documents'), CAM = path.join(DOCS, 'camera');
const OUT = path.join(here, 'artifacts', 'upload'); fs.mkdirSync(OUT, { recursive: true });
const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t }); console.log('✓', name, Date.now() - t, 'ms'); }
  catch (e) { results.push({ name, ok: false, error: String(e).slice(0, 400) }); console.log('✗', name, e); throw e; }
};
const dataUrl = (f) => 'data:image/jpeg;base64,' + fs.readFileSync(path.join(CAM, f)).toString('base64');

// كاميرا وهمية: فيديو من صورة صفحة السجل التجاري (اصطناعية) إن وُجد ffmpeg، وإلا نمط Chromium الافتراضي
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mft-e2e-'));
let y4m = null;
try {
  y4m = path.join(tmp, 'cr.y4m');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-loop', '1', '-i', path.join(CAM, 'page-cr.jpg'), '-t', '2', '-r', '5', '-pix_fmt', 'yuv420p', y4m]);
} catch { y4m = null; }
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', ...(y4m ? [`--use-file-for-fake-video-capture=${y4m}`] : [])] });
const errors = [];
async function mobile(frames = [], init) {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'ar-SA', permissions: ['camera'] });
  if (frames.length) await ctx.addInitScript((f) => { window.__mftFakeFrames = f; }, frames);
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  return { ctx, page };
}
async function startDraft(page) {
  await page.goto(BASE + '/register');
  await page.getByRole('status').filter({ hasText: 'بيئة تجريبية' }).waitFor();
  await page.getByLabel('رمز التجربة').or(page.getByRole('link', { name: 'عندك رقم طلب من جهاز آخر؟' })).first().waitFor(); if (await page.getByLabel('رمز التجربة').count()) { await page.getByLabel('رمز التجربة').fill('PILOT-2026'); await page.getByRole('button', { name: 'تفعيل' }).click(); }
  await page.getByRole('button', { name: 'سجّل مع مفتاح' }).click();
  await page.getByRole('heading', { name: 'ارفع سجل شركتك والعنوان الوطني' }).waitFor();
}
const activeDocs = async (page) => (await (await page.request.get(BASE + '/api/drafts/current')).json()).draft.documents.filter((d) => !d.replaced);
const shotText = (page, n) => page.getByTestId('shot-' + n).innerText();
async function waitShot(page, n, re, timeout = 40000) {
  await page.waitForFunction(([n, src]) => new RegExp(src).test(document.querySelector(`[data-testid=shot-${n}]`)?.textContent ?? ''), [n, re.source], { timeout });
}
const capture = async (page) => { await page.getByTestId('cam-capture').click(); await page.waitForFunction(() => !document.querySelector('[data-testid=cam-capture]').disabled); };

const timings = {};
try {
  // ---------------- (أ) PDF واحد فيه كل الأوراق ----------------
  const A = await mobile();
  await step('(أ) شاشة البداية: زرّا «رفع PDF» و«تصوير بالكاميرا»', async () => {
    await startDraft(A.page);
    await A.page.getByText('رفع PDF', { exact: true }).waitFor();
    await A.page.getByRole('button', { name: 'تصوير بالكاميرا' }).waitFor();
    await A.page.screenshot({ path: path.join(OUT, 'a1-start.png'), fullPage: true });
  });
  await step('(أ) ملف PDF واحد فيه السجل والضريبة والعنوان: نتيجة لكل مستند', async () => {
    const t = Date.now();
    await A.page.getByTestId('doc-input').setInputFiles(path.join(DOCS, '12-combined-alofoq.pdf'));
    await A.page.waitForFunction(() => [...document.querySelectorAll('[data-testid=bundle-part]')].filter((x) => x.querySelector('.chip.ok')).length === 3, null, { timeout: 30000 });
    timings.combinedReadMs = Date.now() - t;
    const kinds = await A.page.getByTestId('bundle-part').evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')));
    if (kinds.join() !== 'cr,vat,address') throw new Error('kinds ' + kinds);
    await A.page.getByTestId('upload-status').filter({ hasText: 'وصلت كل الأوراق' }).waitFor();
    await A.page.getByText('لقيت في 12-combined-alofoq.pdf').waitFor();
    await A.page.getByTestId('review-needs').waitFor();
    await A.page.screenshot({ path: path.join(OUT, 'a2-combined.png'), fullPage: true });
  });
  await step('(أ) «ورّني من وين جبت الرقم»: الرقم الضريبي مظلل في صفحته', async () => {
    await A.page.getByTestId('src-vatNumber').click();
    await A.page.getByTestId('source-viewer').waitFor();
    await A.page.getByTestId('source-box').first().waitFor();
    await A.page.waitForFunction(() => document.querySelector('[data-testid=source-viewer] img')?.complete);
    await A.page.getByTestId('source-viewer').getByText('صفحة ٢').waitFor();
    await A.page.screenshot({ path: path.join(OUT, 'a3-source.png') });
    await A.page.getByTestId('source-confirm').click();
    await A.page.getByTestId('source-viewer').waitFor({ state: 'detached' });
  });
  await step('(أ) «ساعدني هنا» يشرح ويبرز الحقل الناقص', async () => {
    await A.page.getByTestId('help-here').click();
    await A.page.locator('.mft-hl').first().waitFor();
    await A.page.getByText('بريد المنشأة').first().waitFor();
  });
  await step('(أ) «أكمل مع موظف»: ملخص، ولا مشاركة قبل الموافقة', async () => {
    await A.page.getByTestId('handoff-open').click();
    await A.page.getByTestId('handoff').getByText('وصلت لخطوة').waitFor();
    if (!(await A.page.getByTestId('handoff-send').isDisabled())) throw new Error('send enabled before consent');
    const before = await (await A.page.request.get(BASE + '/api/agent/handoffs')).json();
    await A.page.getByTestId('handoff-consent').check();
    await A.page.getByTestId('handoff-send').click();
    await A.page.getByText(/وصل ملخص حالتك للموظف \(مرجع HO-/).waitFor();
    const after = await (await A.page.request.get(BASE + '/api/agent/handoffs')).json();
    if (after.length !== before.length + 1) throw new Error('handoff not created');
    const p = await A.ctx.newPage();
    await p.goto(BASE + '/agent/handoffs');
    await p.getByTestId('agent-handoff').first().waitFor();
    await p.screenshot({ path: path.join(OUT, 'a4-agent-inbox.png'), fullPage: true });
    await p.close();
  });

  // ---------------- (ب) تصوير عدة صفحات بالكاميرا ----------------
  // صفحتان من صور الاختبار، والثالثة من الفيديو الوهمي فعليًا (getUserMedia)
  const B = await mobile([dataUrl('page-vat.jpg'), dataUrl('page-address.jpg')]);
  await step('(ب) فتح الكاميرا داخل التطبيق مع إطار الضبط', async () => {
    await startDraft(B.page);
    await B.page.getByRole('button', { name: 'تصوير بالكاميرا' }).click();
    await B.page.waitForFunction(() => { const v = document.querySelector('mft-camera video'); return v && v.videoWidth > 0; }, null, { timeout: 15000 });
    await B.page.locator('mft-camera .guide').waitFor();
    await B.page.screenshot({ path: path.join(OUT, 'b1-camera.png') });
  });
  await step('(ب) ثلاث صفحات، وكل صفحة تُقرأ والعميل يكمل التصوير', async () => {
    const t = Date.now();
    await capture(B.page);
    // القراءة جارية والزر متاح لتصوير الصفحة التالية
    const s1 = await shotText(B.page, 1);
    timings.captureWhileReading = /نرفعها ونقرأها/.test(s1);
    await capture(B.page);
    await capture(B.page);
    // صور الكاميرا تُقرأ بـ OCR: «تمت القراءة» أو «قرأنا … وبعض القيم تحتاج مراجعتك» — المهم أن نوع كل صفحة عُرف
    await waitShot(B.page, 1, /(تمت قراءة|قرأنا) شهادة الضريبة/);
    await waitShot(B.page, 2, /(تمت قراءة|قرأنا) العنوان الوطني/);
    await waitShot(B.page, 3, /(تمت قراءة|قرأنا) السجل التجاري/);
    timings.threePagesMs = Date.now() - t;
    await B.page.getByTestId('upload-status').filter({ hasText: 'وصلت كل الأوراق' }).waitFor();
    const docs = await activeDocs(B.page);
    if (docs.length !== 3 || docs.map((d) => d.kind).sort().join() !== 'address,cr,vat') throw new Error('docs ' + JSON.stringify(docs.map((d) => [d.kind, d.status])));
    await B.page.screenshot({ path: path.join(OUT, 'b2-three-pages.png'), fullPage: true });
    await B.page.getByRole('button', { name: 'إغلاق الكاميرا' }).click();
    await B.page.getByTestId('f-email').waitFor();
  });

  // ---------------- (ج) صفحة غير واضحة تحتاج إعادة تصوير ----------------
  const C = await mobile(['page-cr.jpg', 'page-vat-glare.jpg', 'page-address.jpg', 'page-vat-blurry.jpg', 'page-vat.jpg'].map(dataUrl));
  await step('(ج) تنبيه قبل الرفع: لمعان ثم صورة غير واضحة، وإعادة تصوير الصفحة المتأثرة فقط', async () => {
    await startDraft(C.page);
    await C.page.getByRole('button', { name: 'تصوير بالكاميرا' }).click();
    await C.page.waitForFunction(() => { const v = document.querySelector('mft-camera video'); return v && v.videoWidth > 0; }, null, { timeout: 15000 });
    await capture(C.page); // السجل
    await capture(C.page); // الضريبة مع لمعان
    await waitShot(C.page, 2, /لمعان/, 5000);
    await capture(C.page); // العنوان
    await waitShot(C.page, 1, /(تمت قراءة|قرأنا) السجل التجاري/);
    await waitShot(C.page, 3, /(تمت قراءة|قرأنا) العنوان الوطني/);
    // الصفحة ٢ لم تُرفع
    let docs = await activeDocs(C.page);
    if (docs.length !== 2) throw new Error('blurry page uploaded? docs=' + docs.length);
    await C.page.screenshot({ path: path.join(OUT, 'c1-glare-warning.png'), fullPage: true });
    const thumbs1 = await C.page.locator('[data-testid=shot-1] img, [data-testid=shot-3] img').evaluateAll((x) => x.map((i) => i.src));
    await C.page.getByTestId('retake-2').click();
    await capture(C.page); // إعادة: ما زالت غير واضحة
    await waitShot(C.page, 2, /غير واضحة/, 5000);
    await C.page.screenshot({ path: path.join(OUT, 'c2-blurry-warning.png'), fullPage: true });
    await C.page.getByTestId('retake-2').click();
    await capture(C.page); // إعادة: واضحة
    await waitShot(C.page, 2, /(تمت قراءة|قرأنا) شهادة الضريبة/);
    const thumbs2 = await C.page.locator('[data-testid=shot-1] img, [data-testid=shot-3] img').evaluateAll((x) => x.map((i) => i.src));
    if (thumbs1.join() !== thumbs2.join()) throw new Error('other pages changed');
    if ((await C.page.locator('[data-testid^=shot-]').count()) !== 3) throw new Error('shot count');
    docs = await activeDocs(C.page);
    if (docs.length !== 3 || docs.map((d) => d.kind).sort().join() !== 'address,cr,vat' || docs.some((d) => d.status === 'rejected')) throw new Error('docs ' + JSON.stringify(docs.map((d) => [d.kind, d.status])));
    await C.page.screenshot({ path: path.join(OUT, 'c3-retaken.png'), fullPage: true });
  });

  // ---------------- (د) «الشهادة عند المحاسب» ----------------
  await step('(د) رابط لصاحب الورقة يرفع شهادة الضريبة فقط، والعميل يُبلَّغ', async () => {
    const D = await mobile();
    await startDraft(D.page);
    await D.page.getByTestId('doc-input').setInputFiles([path.join(DOCS, '01-cr-alofoq.pdf'), path.join(DOCS, '03-address-alofoq.png')]);
    await D.page.getByTestId('upload-status').filter({ hasText: 'باقي شهادة الضريبة' }).waitFor({ timeout: 30000 });
    await D.page.getByLabel('اكتب لمفتاح').fill('الشهادة عند المحاسب');
    await D.page.getByRole('button', { name: 'إرسال' }).click();
    const url = await D.page.getByTestId('doc-request-url').inputValue();
    if (!/\/r#t=/.test(url)) throw new Error('url ' + url);
    await D.page.screenshot({ path: path.join(OUT, 'd1-request-link.png'), fullPage: true });
    const H = await mobile();
    await H.page.goto(url);
    await H.page.getByRole('heading', { name: 'ارفع شهادة الضريبة' }).waitFor();
    if (H.page.url().includes('#')) throw new Error('token left in address bar');
    const body = await H.page.locator('main').innerText();
    for (const s of ['الأفق', '1010987654', 'MFT-']) if (body.includes(s)) throw new Error('leak ' + s);
    await H.page.getByTestId('share-input').setInputFiles(path.join(DOCS, '02-vat-alofoq.pdf'));
    await H.page.getByTestId('share-done').waitFor({ timeout: 30000 });
    await H.page.screenshot({ path: path.join(OUT, 'd2-holder-done.png'), fullPage: true });
    await D.page.locator('.bubble').filter({ hasText: 'وصلت شهادة الضريبة، وتقدر تكمل من هنا' }).waitFor({ timeout: 15000 });
    await D.page.waitForTimeout(3500); // دورة متابعة إضافية: الإشعار لا يتكرر
    if ((await D.page.locator('.bubble').filter({ hasText: 'وصلت شهادة الضريبة' }).count()) !== 1) throw new Error('notification repeated');
    await D.page.getByTestId('upload-status').filter({ hasText: 'وصلت كل الأوراق' }).waitFor();
    await D.page.screenshot({ path: path.join(OUT, 'd3-arrived.png'), fullPage: true });
    // الرابط استُخدم
    const again = await H.ctx.newPage(); await again.goto(url); await again.getByRole('heading', { name: 'الرابط غير صالح' }).waitFor();
    await H.ctx.close(); await D.ctx.close();
  });

  // ---------------- (هـ) الكاميرا غير متاحة ----------------
  await step('(هـ) تعذر فتح الكاميرا: رسالة قصيرة و«رفع PDF» مباشرة', async () => {
    const E = await mobile([], () => { navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })); });
    await startDraft(E.page);
    await E.page.getByRole('button', { name: 'تصوير بالكاميرا' }).click();
    await E.page.getByTestId('camera-fallback').filter({ hasText: 'ما عندنا إذن للكاميرا' }).waitFor();
    await E.page.getByText('رفع PDF', { exact: true }).waitFor();
    if (await E.page.getByRole('button', { name: 'تصوير بالكاميرا' }).count()) throw new Error('camera button still shown');
    await E.ctx.close();
  });

  // ---------------- (و) QR: صوّرها بجوالك وكمّل على الكمبيوتر ----------------
  await step('(و) QR من الكمبيوتر، تأكيد الرمز القصير، والأوراق تظهر على الكمبيوتر', async () => {
    const dctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ar-SA' });
    const desk = await dctx.newPage();
    await startDraft(desk);
    const [resp] = await Promise.all([desk.waitForResponse((r) => /\/device-links$/.test(r.url()) && r.request().method() === 'POST'), desk.getByTestId('phone-link-open').click()]);
    const { url } = await resp.json();
    await desk.getByRole('img', { name: /رمز QR/ }).waitFor();
    await desk.screenshot({ path: path.join(OUT, 'f1-desktop-qr.png'), fullPage: true });
    const P = await mobile();
    await P.page.goto(url);
    const code = (await P.page.getByTestId('phone-code').innerText()).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
    await desk.getByTestId('link-code').fill(code);
    await desk.getByRole('button', { name: 'تأكيد الربط' }).click();
    await desk.getByText('تم ربط جوالك').first().waitFor();
    await P.page.getByRole('heading', { name: 'صوّر أوراق الشركة' }).waitFor({ timeout: 10000 });
    await P.page.getByTestId('phone-input').setInputFiles(path.join(DOCS, '12-combined-alofoq.pdf'));
    await P.page.getByText('خلصت؟ كمّل المراجعة على الكمبيوتر').waitFor({ timeout: 30000 });
    const pbody = await P.page.locator('main').innerText();
    for (const s of ['الأفق', '1010987654', 'MFT-']) if (pbody.includes(s)) throw new Error('phone leak ' + s);
    await desk.getByTestId('upload-status').filter({ hasText: 'وصلت كل الأوراق' }).waitFor({ timeout: 15000 });
    await desk.screenshot({ path: path.join(OUT, 'f2-desktop-after-phone.png'), fullPage: true });
    await P.ctx.close(); await dctx.close();
  });
} finally {
  const report = { base: BASE, device: 'iPhone 13', fakeVideo: !!y4m, timings, steps: results, consoleErrors: errors };
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log('passed', results.filter((r) => r.ok).length, '/', results.length, '; timings', JSON.stringify(timings), '; console errors:', errors.length);
  if (errors.length) console.log(errors.slice(0, 5));
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
