// تقارير مفتاح والأسئلة داخل النطاق على الجوال — يتطلب خادمًا يعمل: BASE_URL=http://localhost:8080 node e2e/reports.mjs
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const OUT = path.join(here, 'artifacts'); fs.mkdirSync(OUT, { recursive: true });
const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t }); console.log('✓', name, Date.now() - t, 'ms'); }
  catch (e) { results.push({ name, ok: false, error: String(e).slice(0, 300) }); console.log('✗', name, e); throw e; }
};
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'ar-SA', geolocation: { latitude: 24.69, longitude: 46.68 }, permissions: ['geolocation'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && !/401|403|404/.test(m.text()) && errors.push(m.text()));
const shot = (n) => page.screenshot({ path: path.join(OUT, n + '.png'), fullPage: true });
const H = { 'x-miftah': '1' };
const api = async (method, url, data) => (await page.request.fetch(BASE + url, { method, headers: H, data })).json();
const outbox = () => api('GET', '/api/dev/outbox');
const ask = async (text) => {
  const before = await page.locator('[data-testid="msg-miftah"], .msg.miftah, .bubble.miftah').count().catch(() => 0);
  await page.getByLabel('اكتب لمفتاح').fill(text);
  await page.getByLabel('اكتب لمفتاح').press('Enter');
  return before;
};
const login = async (name) => {
  await api('POST', '/api/logout');
  await page.goto(BASE + '/portal');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await page.getByRole('button', { name: 'خروج' }).waitFor();
};

await api('POST', '/api/dev/reset');
try {
  await step('من المحادثة: «كل أحد ٨ صباحًا… وتقرير فرع جدة لمدير الفرع بالإيميل» ← إعدادات للتأكيد', async () => {
    await login('نورة الشهري');
    await ask('أرسل لي كل أحد الساعة ٨ صباحًا تقرير الأسبوع اللي راح على الواتساب، وخلّ تقرير فرع جدة يوصل لمدير الفرع بالإيميل');
    const card = page.getByTestId('report-setup');
    await card.waitFor();
    await card.getByText('تقرير ٢').waitFor();
    if (!(await card.getByText('سارة القرشي').count())) throw new Error('مديرة فرع جدة غير مقترحة');
    await shot('20-report-setup');
    await card.getByRole('button', { name: 'أكّد وفعّل' }).click();
    await card.getByText('تم التفعيل').waitFor();
  });
  await step('المستلمون يؤكدون من رسالة واتساب والبريد (صندوق تجريبي)', async () => {
    await page.goto(BASE + '/dev/outbox');
    const confirms = page.getByRole('link', { name: 'تأكيد الاستلام' });
    await confirms.first().waitFor();
    const n = await confirms.count();
    if (n !== 2) throw new Error('عدد طلبات التأكيد ' + n);
    for (let i = 0; i < n; i++) {
      await page.goto(BASE + '/dev/outbox');
      await page.getByRole('link', { name: 'تأكيد الاستلام' }).nth(i).click();
      await page.getByRole('button', { name: 'أوافق على الاستلام' }).click();
      await page.getByRole('heading', { name: 'تم التأكيد' }).waitFor();
      if (i === 0) await shot('21-recipient-confirm');
    }
  });
  let reportUrl;
  await step('موعد الأحد ٨ صباحًا: يصل التقرير بالواتساب والإيميل مرة واحدة', async () => {
    const list = await api('GET', '/api/reports/schedules');
    const at = Math.max(...list.map((s) => s.nextRunAt));
    await api('POST', '/api/dev/reports/tick', { at });
    await api('POST', '/api/dev/reports/tick', { at }); // تكرار التشغيل لا يكرر الرسائل
    const msgs = (await outbox()).filter((m) => /\/reports\//.test(m.buttonUrl ?? ''));
    if (msgs.length !== 2) throw new Error('عدد رسائل التقرير ' + msgs.length);
    await page.goto(BASE + '/dev/outbox');
    await page.getByText('miftah_fuel_report_v1').first().waitFor();
    await shot('22-outbox-report');
    reportUrl = new URL(msgs.find((m) => m.channel === 'whatsapp').buttonUrl).pathname;
  });
  await step('«عرض التقرير الكامل» يفتح التقرير داخل الحساب ومطابق لتقرير سيارة آب', async () => {
    await page.goto(BASE + reportUrl);
    await page.getByText('مطابق لتقرير سيارة آب').waitFor();
    await page.getByText('أعلى المركبات استهلاكًا').waitFor();
    await shot('23-report-full');
  });
  await step('إيقاف الجدول مؤقتًا يوقف الإرسال', async () => {
    await page.goto(BASE + '/portal');
    await page.getByRole('button', { name: 'تقارير مفتاح' }).click();
    const mgr = page.getByTestId('reports-manager');
    await mgr.getByRole('button', { name: 'إيقاف مؤقت' }).first().click();
    await mgr.getByText('موقوف مؤقتًا').first().waitFor();
    await shot('24-reports-manager');
    const before = (await outbox()).length;
    await api('POST', '/api/dev/reports/tick', { at: Date.now() + 15 * 86_400_000 });
    const after = (await outbox()).filter((m) => /\/reports\//.test(m.buttonUrl ?? '')).length;
    if (after !== 3 && after !== 2) throw new Error('رسائل غير متوقعة بعد الإيقاف: ' + after);
    if ((await outbox()).length - before > 1) throw new Error('أُرسل للجدول الموقوف');
  });
  await step('«كم صرفت هذا الشهر؟»: أرقام من النظام بلا نموذج', async () => {
    await page.goto(BASE + '/portal');
    await ask('كم صرفت هذا الشهر؟');
    await page.getByTestId('figures').waitFor();
    await page.getByText(/صرفتوا هذا الشهر/).first().waitFor();
    await shot('25-spend-answer');
  });
  await step('«أبي محطة ديزل حول العليا» ثم «شارك موقعي»', async () => {
    await ask('أبي محطة ديزل حول العليا');
    const st = page.getByTestId('stations');
    await st.getByText('محطة تجريبية — العليا').first().waitFor();
    await st.getByRole('button', { name: 'شارك موقعي' }).click();
    await st.getByText(/كم$/).first().waitFor();
    await shot('26-stations');
  });
  await step('سؤال خارج النطاق: رد جاهز', async () => {
    await ask('وش رأيك بمباراة الهلال اليوم؟');
    await page.getByText('أقدر أساعدك في حسابك ومركباتك وتقاريرك وخدمات سيارة آب. وش تحتاج؟').waitFor();
  });
  await step('«كيف أضيف مركبة؟»: جواب مركز المساعدة وزر الخطوة', async () => {
    await ask('كيف أضيف مركبة؟');
    const a = page.getByTestId('help-answer');
    await a.waitFor();
    await a.getByRole('button', { name: 'أضف مركبة' }).click();
    await page.getByLabel(/اللوحة/).first().waitFor();
  });
  await step('حساب متوقف: تقرير فترة الاستخدام بعد التحقق', async () => {
    await login('ماجد الزهراني');
    const c = page.getByTestId('suspended-report');
    await c.getByRole('button', { name: 'أرسل رمز التحقق' }).click();
    await c.getByText(/أرسلنا رمزًا/).waitFor();
    const inbox = await api('GET', '/api/dev/inbox');
    const code = inbox.find((x) => x.to === '+966500000209').body.match(/(\d{6})/)[1];
    await c.getByLabel('رمز التحقق').fill(code);
    await c.getByRole('button', { name: 'تحقق واعرض التقرير' }).click();
    await c.getByText(/فترة الاستخدام/).waitFor();
    await shot('27-suspended');
  });
  await step('القياس: المحلول بلا ذكاء اصطناعي والتكلفة لكل محادثة', async () => {
    await page.goto(BASE + '/metrics');
    await page.getByTestId('no-ai').waitFor();
    await shot('28-metrics-ai');
  });
} finally {
  const m = await api('GET', '/api/metrics/assist').catch(() => null);
  fs.writeFileSync(path.join(OUT, 'reports-report.json'), JSON.stringify({ base: BASE, steps: results, consoleErrors: errors, assist: m && { withoutAi: m.withoutAi, conversations: m.conversations, firstUseful: m.firstUseful, byResolution: m.byResolution } }, null, 2));
  console.log('console errors:', errors.length, errors.slice(0, 3));
  await browser.close();
}
if (results.some((r) => !r.ok) || errors.length) process.exit(1);
