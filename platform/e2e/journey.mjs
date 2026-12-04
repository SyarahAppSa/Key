// رحلة التسجيل الكاملة على متصفح جوال: رفع ← قراءة ← الناقص فقط ← مراجعة ← تحقق ← حساب ← أول مركبة ← جاهزية ← تعبئة تجريبية
// تقيس الزمن من أول رفع إلى حفظ أول مركبة بحدّها. التشغيل: BASE=http://127.0.0.1:5080 node e2e/journey.mjs
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:5080';
const DOCS = path.resolve(process.env.DOCS || new URL('../../demo/documents', import.meta.url).pathname);
const SHOTS = path.resolve(process.env.SHOTS || new URL('../docs/screenshots', import.meta.url).pathname);
fs.mkdirSync(SHOTS, { recursive: true });
const phone = '05' + String(Date.now()).slice(-8);
const results = [];
const step = async (name, fn) => { const t = Date.now(); await fn(); results.push({ name, ms: Date.now() - t }); console.log(`✓ ${name} (${Date.now() - t}ms)`); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'ar-SA', reducedMotion: 'reduce', ignoreHTTPSErrors: !!process.env.IGNORE_TLS });
const page = await ctx.newPage();
page.on('pageerror', e => { console.error('page error', e.message); process.exitCode = 1; });
const shot = n => page.screenshot({ path: path.join(SHOTS, n + '.png'), fullPage: true });
// رمز التحقق من صندوق رسائل بيئة الاختبار (لا يُطبع)
const code = to => page.evaluate(async t => { const m = await (await fetch('/api/test/inbox?to=' + encodeURIComponent(t))).json(); return m[0].body.match(/\d{6}/)[0]; }, to);

await page.goto(BASE + '/#/');
await page.getByRole('link', { name: 'ابدأ التسجيل' }).click();
await page.getByText('ارفع مستندات منشأتك').waitFor();
await shot('net-01-upload');

let t0;
await step('رفع ٣ مستندات وقراءتها', async () => {
  t0 = Date.now();
  await page.locator('#f').setInputFiles(['01-cr-alofoq.pdf', '02-vat-alofoq.pdf', '03-address-alofoq.png'].map(f => path.join(DOCS, f)));
  await page.locator('.pill.ok', { hasText: 'تمت القراءة' }).nth(2).waitFor({ timeout: 30000 });
  await page.getByText('نحتاج منك').waitFor();
});
const asked = await page.locator('#mf label').allTextContents();
console.log('  الحقول المطلوبة من العميل فقط:', asked.join('، '));
await shot('net-02-missing-only');
await step('إدخال الناقص والمراجعة', async () => {
  await page.locator('#mf [name=phone]').fill(phone);
  await page.locator('#mf [name=email]').fill('ops@alofoq.example');
  await page.locator('#mf button').click();
  await page.getByRole('button', { name: 'البيانات صحيحة، كمّل' }).click();
});
await step('التحقق من الجوال', async () => {
  await page.getByRole('button', { name: 'أرسل الرمز' }).click();
  await page.locator('#oc').waitFor();
  await page.locator('#oc').fill(await code('+966' + phone.slice(1)));
  await page.getByRole('button', { name: 'تحقق' }).click();
});
await step('فتح الحساب في سيارة آب', async () => {
  await page.getByRole('button', { name: 'افتح الحساب' }).click();
  await page.getByText('رقم حسابك في سيارة آب').waitFor();
});
const account = (await page.locator('.big[dir=ltr]').first().textContent()).trim();
console.log('  رقم الحساب:', account);
await shot('net-03-account');
await step('أول مركبة مع الوقود والحد', async () => {
  await page.locator('#pl').fill('أ ب ج ' + String(Date.now()).slice(-4));
  await page.locator('#fu').selectOption('diesel');
  await page.locator('#pe').selectOption('daily');
  await page.locator('#li').fill('80');
  await page.getByRole('button', { name: 'احفظ المركبة' }).click();
  await page.getByText('غير جاهز للتعبئة بعد').or(page.getByText('جاهز للتعبئة ✓')).waitFor();
});
const firstVehicleMs = Date.now() - t0;
const missing = await page.locator('.note.err').first().textContent().catch(() => '');
console.log('  الجاهزية:', missing.trim());
await shot('net-04-readiness');
await step('الشرط الناقص: شحن تجريبي ثم إعادة الفحص', async () => {
  await page.getByRole('button', { name: /شحن تجريبي/ }).click();
  await page.getByText('جاهز للتعبئة ✓').waitFor();
});
const serverSeconds = (await page.getByText('من أول رفع').textContent()).match(/[\d٠-٩.,]+/)[0];
await shot('net-05-ready');
await step('تعبئة تجريبية', async () => {
  await page.getByRole('button', { name: /تعبئة تجريبية/ }).click();
  await page.getByText('تعبئة تجريبية ناجحة').waitFor();
});
const refuel = (await page.locator('#trr').textContent()).trim();
console.log('  ', refuel);
await shot('net-06-refuel');

// البوابة والإدارة (سطح المكتب)
const desk = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'ar-SA', reducedMotion: 'reduce', ignoreHTTPSErrors: !!process.env.IGNORE_TLS });
const p2 = await desk.newPage();
await p2.goto(BASE + '/#/login');
await p2.getByRole('button', { name: /نورة/ }).click();
await p2.getByText('رصيد المحفظة').waitFor();
await p2.screenshot({ path: path.join(SHOTS, 'net-07-portal.png'), fullPage: true });
await p2.goto(BASE + '/#/');
await p2.locator('#q').fill('ليش مركبة ما عبّت؟'); await p2.getByRole('button', { name: 'اسأل' }).click();
await p2.getByText('من بيانات النظام مباشرة').waitFor();
await p2.screenshot({ path: path.join(SHOTS, 'net-08-ask.png'), fullPage: true });
await p2.goto(BASE + '/admin.html');
await p2.getByRole('button', { name: /ST-OPS|العمليات|ops/ }).first().click();
await p2.getByText('حالة الخدمات').waitFor();
await p2.screenshot({ path: path.join(SHOTS, 'net-09-admin-board.png'), fullPage: true });

const summary = { base: BASE, account, askedOnly: asked, firstUploadToFirstVehicleMs: firstVehicleMs, serverMeasuredSeconds: serverSeconds, targetMs: 60000, pass: firstVehicleMs < 60000, refuel, steps: results };
fs.writeFileSync(path.join(SHOTS, '..', 'e2e-result.json'), JSON.stringify(summary, null, 2));
console.log(`\nمن أول رفع إلى أول مركبة بحدّها: ${(firstVehicleMs / 1000).toFixed(1)} ث (متصفح) · ${serverSeconds} ث (الخادم) — الهدف ٦٠ ث: ${summary.pass ? 'ناجح' : 'فاشل'}`);
await browser.close();
