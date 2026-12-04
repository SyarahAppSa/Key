// اختبار رحلة كاملة على الجوال ببيانات اصطناعية — يتطلب خادمًا يعمل: BASE_URL=http://localhost:8080 node e2e/run.mjs
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const DOCS = path.resolve(here, '../demo/documents'), XL = path.resolve(here, '../demo/excel');
const OUT = path.join(here, 'artifacts'); fs.mkdirSync(OUT, { recursive: true });
const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t }); console.log('✓', name, Date.now() - t, 'ms'); }
  catch (e) { results.push({ name, ok: false, error: String(e).slice(0, 300) }); console.log('✗', name, e); throw e; }
};
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'ar-SA' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const shot = (n) => page.screenshot({ path: path.join(OUT, n + '.png'), fullPage: true });
const code = async (phone) => {
  for (let i = 0; i < 20; i++) {
    const inbox = await (await page.request.get(BASE + '/api/dev/inbox')).json();
    const m = inbox.find((x) => x.to === phone);
    if (m) return m.body.match(/(\d{6})/)[1];
    await page.waitForTimeout(150);
  }
  throw new Error('no sms');
};
let journeyStart, journeyEnd, ackMs = null, firstCardMs = null;
// بيانات العرض الاصطناعية تبدأ من حالتها الأولى في كل تشغيل
await page.request.post(BASE + '/api/dev/reset', { headers: { 'x-miftah': '1' } });
try {
  await step('صفحة التسجيل ورمز التجربة', async () => {
    await page.goto(BASE + '/register');
    await page.getByRole('status').filter({ hasText: 'بيئة تجريبية' }).waitFor();
    await page.getByLabel('رمز التجربة').or(page.getByRole('link', { name: 'عندك رقم طلب من جهاز آخر؟' })).first().waitFor(); if (await page.getByLabel('رمز التجربة').count()) { await page.getByLabel('رمز التجربة').fill('PILOT-2026'); await page.getByRole('button', { name: 'تفعيل' }).click(); }
    await page.getByRole('button', { name: 'سجّل مع مفتاح' }).click();
    await page.getByRole('heading', { name: 'ارفع سجل شركتك والعنوان الوطني' }).waitFor();
    await shot('01-start');
  });
  await step('رفع ٣ مستندات دفعة واحدة وقراءتها', async () => {
    journeyStart = Date.now();
    await page.getByTestId('doc-input').setInputFiles(['01-cr-alofoq.pdf', '02-vat-alofoq.pdf', '03-address-alofoq.png'].map((f) => path.join(DOCS, f)));
    await page.getByTestId('f-email').waitFor({ timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('.doc .chip.ok').length >= 3, null, { timeout: 30000 });
    await shot('02-review');
  });
  await step('إكمال البريد والجوال والممثل والتأكيد', async () => {
    await page.getByTestId('f-email').fill('ops@alofoq.example'); await page.getByTestId('f-email').blur();
    await page.getByTestId('f-phone').fill('0551234567'); await page.getByTestId('f-phone').blur();
    await page.getByTestId('f-repName').fill('سالم عبدالله القحطاني'); await page.getByTestId('f-repName').blur();
    const btn = page.getByTestId('confirm-review');
    await page.waitForFunction(() => !document.querySelector('[data-testid=confirm-review]').disabled, null, { timeout: 10000 });
    await btn.click();
    await page.getByTestId('otp-input').waitFor();
    await shot('03-otp');
  });
  await step('رمز التحقق وفتح الحساب', async () => {
    await page.getByTestId('otp-input').fill(await code('+966551234567'));
    await page.getByRole('button', { name: 'تحقق وافتح الحساب' }).click();
    await page.getByText('تبي تضيف أول مركبة؟').waitFor({ timeout: 20000 });
    await shot('04-account');
  });
  await step('أول مركبة بجملة واحدة وحفظها', async () => {
    await page.getByTestId('plate').fill('أ ب ح ٤٤٥٥');
    await page.getByPlaceholder('مثال: ديزل، ٦٠ لتر يوميًا').fill('ديزل، ٦٠ لتر يوميًا');
    await page.getByRole('button', { name: 'افهمها' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-testid=vehicle-preview]').disabled);
    await page.getByTestId('vehicle-preview').click();
    await page.getByTestId('vehicle-commit').click();
    await page.getByText(/حُفظت المركبة .* «مفعّلة»/).waitFor({ timeout: 20000 });
    journeyEnd = Date.now();
    await shot('05-first-vehicle');
  });
  await step('استيراد أسطول من Excel', async () => {
    await page.getByRole('button', { name: 'استورد أسطولك من Excel' }).click();
    await page.getByTestId('xlsx-input').setInputFiles(path.join(XL, 'vehicles-5-clean.xlsx'));
    await page.getByPlaceholder('مثال: ديزل، ٦٠ لتر يوميًا').fill('ديزل 60 لتر يومي');
    await page.getByRole('button', { name: 'افهمها' }).click();
    await page.getByTestId('batch-preview').click();
    await page.getByText(/قرأت ٥ مركبات/).waitFor();
    await shot('06-batch-preview');
    await page.getByTestId('batch-commit').click();
    await page.getByText(/تم حفظ ٥ مركبات فعليًا/).waitFor({ timeout: 20000 });
    await shot('07-batch-result');
  });
  await step('إضافة سائق وربطه', async () => {
    await page.getByRole('button', { name: 'أضف سائقًا' }).click();
    await page.getByLabel('اسم السائق').fill('سائق تجريبي');
    await page.getByLabel('رقم الجوال').fill('0500000999');
    await page.getByLabel('المركبة').selectOption({ index: 1 });
    await page.getByRole('button', { name: 'اعرض قبل الحفظ' }).click();
    await page.getByRole('button', { name: /اعتمد سائقًا واحدًا/ }).click();
    await page.getByText('بانتظار قبول السائق', { exact: false }).waitFor({ timeout: 20000 });
    await shot('08-driver');
  });
  await step('كم باقي من التسجيل؟', async () => {
    await page.getByLabel('اكتب لمفتاح').fill('كم باقي من التسجيل؟');
    await page.getByRole('button', { name: 'إرسال' }).click();
    await page.getByText('اكتمل التسجيل وأول مركبة').waitFor();
  });
  // طلب يحتاج تصحيحًا، في سياق جديد
  const p2ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'ar-SA' });
  const p2 = await p2ctx.newPage();
  await step('طلب يحتاج تصحيحًا (تعارض + صورة غير واضحة)', async () => {
    await p2.goto(BASE + '/register');
    await p2.getByLabel('رمز التجربة').or(p2.getByRole('link', { name: 'عندك رقم طلب من جهاز آخر؟' })).first().waitFor(); if (await p2.getByLabel('رمز التجربة').count()) { await p2.getByLabel('رمز التجربة').fill('PILOT-2026'); await p2.getByRole('button', { name: 'تفعيل' }).click(); }
    await p2.getByRole('button', { name: 'سجّل مع مفتاح' }).click();
    await p2.getByTestId('doc-input').setInputFiles(['01-cr-alofoq.pdf', '06-vat-conflict.pdf', '07-cr-blurry.jpg'].map((f) => path.join(DOCS, f)));
    await p2.getByText('متعارض').first().waitFor({ timeout: 30000 });
    await p2.waitForFunction(() => document.querySelectorAll('.doc .chip.warn').length >= 1, null, { timeout: 30000 });
    await p2.screenshot({ path: path.join(OUT, '09-needs-correction.png'), fullPage: true });
  });
  let ref2 = '';
  await step('حفظ الجوال في المسودة المتعثرة', async () => {
    await p2.getByTestId('f-phone').fill('0559876543'); await p2.getByTestId('f-phone').blur();
    await p2.waitForTimeout(400);
    ref2 = (await p2.locator('.head .chip.num').innerText()).trim();
    if (!/^MFT-/.test(ref2)) throw new Error('no ref: ' + ref2);
  });
  // استئناف الطلب نفسه من جوال آخر بعد التحقق من الملكية
  const p3ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'ar-SA' });
  const p3 = await p3ctx.newPage();
  await step('استئناف من جوال آخر برقم الطلب والتحقق', async () => {
    await p3.goto(BASE + '/register');
    await p3.getByLabel('رمز التجربة').or(p3.getByRole('link', { name: 'عندك رقم طلب من جهاز آخر؟' })).first().waitFor(); if (await p3.getByLabel('رمز التجربة').count()) { await p3.getByLabel('رمز التجربة').fill('PILOT-2026'); await p3.getByRole('button', { name: 'تفعيل' }).click(); }
    await p3.getByRole('link', { name: 'عندك رقم طلب من جهاز آخر؟' }).click();
    await p3.getByLabel('رقم الطلب').fill(ref2);
    await p3.getByLabel('رقم الجوال المسجّل في الطلب').fill('0559876543');
    await p3.getByRole('button', { name: 'أرسل رمز التحقق' }).click();
    const inbox = async () => (await (await p3.request.get(BASE + '/api/dev/inbox')).json()).filter((x) => x.to === '+966559876543');
    let msg; for (let i = 0; i < 20 && !msg; i++) { msg = (await inbox())[0]; if (!msg) await p3.waitForTimeout(150); }
    await p3.getByLabel('رمز التحقق').fill(msg.body.match(/(\d{6})/)[1]);
    await p3.getByRole('button', { name: 'تحقق', exact: true }).click();
    await p3.getByText('تحققنا من ملكيتك للطلب').waitFor({ timeout: 10000 });
    await p3.getByText('متعارض').first().waitFor({ timeout: 10000 });
    await p3.screenshot({ path: path.join(OUT, '11-resumed.png'), fullPage: true });
  });
  // البوابة بمستخدم محدود
  await step('البوابة: مستخدم اطلاع فقط', async () => {
    await p2.goto(BASE + '/portal');
    await p2.getByRole('button', { name: /ريم العنزي/ }).click();
    await p2.getByText('صلاحيتك اطلاع فقط').waitFor();
    await p2.screenshot({ path: path.join(OUT, '10-portal-viewer.png'), fullPage: true });
  });
  // المرحلة الثالثة من المحادثة: مالكة الحساب
  await step('المحادثة بالبث: «غيّر حد مركبات فرع الرياض إلى ١٥٠ لتر أسبوعيًا»', async () => {
    await p2.getByRole('button', { name: 'خروج' }).click();
    await p2.getByRole('button', { name: /نورة الشهري/ }).click();
    await p2.getByLabel('اكتب لمفتاح').fill('غيّر حد مركبات فرع الرياض إلى ١٥٠ لتر أسبوعيًا');
    const t0 = Date.now();
    await p2.getByRole('button', { name: 'إرسال' }).click();
    await p2.locator('.dots, .bubble.miftah p').last().waitFor();
    ackMs = Date.now() - t0;
    await p2.getByRole('button', { name: /اعتمد الحد الجديد لـ/ }).waitFor({ timeout: 10000 });
    firstCardMs = Date.now() - t0;
    await p2.screenshot({ path: path.join(OUT, '12-limits-preview.png'), fullPage: true });
    await p2.getByRole('button', { name: /اعتمد الحد الجديد لـ/ }).click();
    await p2.getByText(/تم تحديث حد/).waitFor({ timeout: 10000 });
  });
  await step('ليش المركبة ما قدرت تعبي؟', async () => {
    await p2.getByLabel('اكتب لمفتاح').fill('ليش المركبة د ر س ٥٦٧٨ ما قدرت تعبي؟');
    await p2.getByRole('button', { name: 'إرسال' }).click();
    await p2.getByText('لا يطابق سياسة المركبة', { exact: false }).waitFor({ timeout: 10000 });
    await p2.screenshot({ path: path.join(OUT, '13-refuel-explained.png'), fullPage: true });
  });
} finally {
  const journeyMs = journeyStart && journeyEnd ? journeyEnd - journeyStart : null;
  const report = { base: BASE, device: 'iPhone 13', journeyMs, within60s: journeyMs !== null && journeyMs <= 60000, chat: { ackVisibleMs: ackMs, cardReadyMs: firstCardMs }, steps: results, consoleErrors: errors };
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log('journey (first upload → first vehicle saved):', journeyMs, 'ms; console errors:', errors.length);
  await browser.close();
}
