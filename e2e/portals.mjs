// عروض بوابة العميل وبوابة الإدارة على متصفح حقيقي ببيانات اصطناعية — يتطلب خادمًا يعمل:
// BASE_URL=http://localhost:8080 node e2e/portals.mjs
// ١) عميل جديد يبدأ ويغادر ويرجع ويكمل  ٢) مديرة فرع تجدول تقرير فرعها  ٣) موظف دعم يستلم طلبًا متوقفًا ويكمله
// ٤) تعطيل قراءة المستندات في البيئة التجريبية ← ظهوره في اللوحة ← الطلبات المتأثرة ← الاستئناف بلا إعادة رفع
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'http://localhost:8080';
const DOCS = path.resolve(here, '../demo/documents');
const OUT = path.join(here, 'artifacts'); fs.mkdirSync(OUT, { recursive: true });
const H = { 'x-miftah': '1' };
const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t }); console.log('✓', name, Date.now() - t, 'ms'); }
  catch (e) { results.push({ name, ok: false, error: String(e).slice(0, 300) }); console.log('✗', name, e); throw e; }
};
const browser = await chromium.launch();
const errors = [];
const mobile = async () => { const c = await browser.newContext({ ...devices['iPhone 13'], locale: 'ar-SA' }); const p = await c.newPage(); p.on('pageerror', (e) => errors.push(String(e))); return { c, p }; };
const desktop = async () => { const c = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'ar-SA' }); const p = await c.newPage(); p.on('pageerror', (e) => errors.push(String(e))); return { c, p }; };
const shot = (p, n) => p.screenshot({ path: path.join(OUT, 'portals-' + n + '.png'), fullPage: true });
const code = async (p, phone) => {
  for (let i = 0; i < 30; i++) {
    const m = (await (await p.request.get(BASE + '/api/dev/inbox')).json()).find((x) => x.to === phone);
    if (m) return m.body.match(/(\d{6})/)[1];
    await p.waitForTimeout(150);
  }
  throw new Error('no sms');
};
const pilot = async (p) => {
  await p.getByLabel('رمز التجربة').or(p.getByRole('link', { name: 'عندك رقم طلب من جهاز آخر؟' })).first().waitFor();
  if (await p.getByLabel('رمز التجربة').count()) { await p.getByLabel('رمز التجربة').fill('PILOT-2026'); await p.getByRole('button', { name: 'تفعيل' }).click(); }
};
const staffLogin = async (p, name) => {
  await p.goto(BASE + '/admin');
  if (await p.getByRole('button', { name: 'خروج' }).count()) await p.getByRole('button', { name: 'خروج' }).click();
  await p.getByRole('button', { name: new RegExp(name) }).click();
  await p.getByTestId('role').waitFor();
};
const confirmDialog = async (p, reason) => {
  const dlg = p.getByRole('dialog');
  await dlg.getByTestId('reason').fill(reason);
  await p.waitForFunction(() => !document.querySelector('[data-testid=confirm]')?.disabled, null, { timeout: 10000 });
  await dlg.getByTestId('confirm').click();
  await dlg.waitFor({ state: 'detached' });
};
const apiAs = (p) => ({ post: (u, data) => p.request.post(BASE + u, { headers: H, data }), get: (u) => p.request.get(BASE + u) });

await (await browser.newContext()).request.post(BASE + '/api/dev/reset', { headers: H });
const timings = {};

try {
  // ---------------- ١) عميل جديد: يبدأ، يغادر، يرجع، يكمل ----------------
  {
    const { c, p } = await mobile();
    await step('١ — الصفحة الأولى للعميل الجديد: «اسأل مفتاح» أولًا ثم «ابدأ التسجيل»', async () => {
      await p.goto(BASE + '/app');
      await p.getByRole('heading', { name: 'اسأل مفتاح' }).waitFor();
      await p.getByTestId('actions').waitFor();
      await shot(p, '1a-home-new');
      await p.locator('[data-action=register]').click();
      await pilot(p);
      await p.getByRole('button', { name: 'سجّل مع مفتاح' }).click();
      await p.getByRole('heading', { name: 'ارفع سجل شركتك والعنوان الوطني' }).waitFor();
    });
    await step('١ — يرفع السجل التجاري فقط ثم يغادر', async () => {
      timings.start = Date.now();
      await p.getByTestId('doc-input').setInputFiles([path.join(DOCS, '01-cr-alofoq.pdf')]);
      await p.waitForFunction(() => document.querySelectorAll('.doc .chip.ok').length >= 1, null, { timeout: 30000 });
      await p.goto('about:blank');
    });
    await step('١ — يرجع: حالة الطلب وسبب التوقف والخطوة التالية داخل المحادثة وفي «طلباتي»', async () => {
      await p.goto(BASE + '/app');
      const req = p.getByTestId('my-requests');
      await req.getByTestId('next').waitFor();
      const bubble = await p.locator('.bubble.miftah').first().innerText();
      if (!/واقف عند/.test(bubble) || !/الخطوة التالية/.test(bubble)) throw new Error('حالة الطلب غير ظاهرة في المحادثة: ' + bubble);
      await shot(p, '1b-home-returned');
      await req.getByTestId('continue').click();
      await p.getByText(/رجعت! طلبك/).waitFor();
    });
    await step('١ — يكمل من نفس الخطوة: باقي المستندات، البيانات، الرمز، الحساب، أول مركبة', async () => {
      await p.getByTestId('doc-input').setInputFiles(['02-vat-alofoq.pdf', '03-address-alofoq.png'].map((f) => path.join(DOCS, f)));
      await p.waitForFunction(() => document.querySelectorAll('.doc .chip.ok').length >= 3, null, { timeout: 30000 });
      await p.getByTestId('f-email').fill('ops@alofoq.example'); await p.getByTestId('f-email').blur();
      await p.getByTestId('f-phone').fill('0557001100'); await p.getByTestId('f-phone').blur();
      await p.getByTestId('f-repName').fill('سالم عبدالله القحطاني'); await p.getByTestId('f-repName').blur();
      await p.waitForFunction(() => !document.querySelector('[data-testid=confirm-review]').disabled, null, { timeout: 10000 });
      await p.getByTestId('confirm-review').click();
      await p.getByTestId('otp-input').fill(await code(p, '+966557001100'));
      await p.getByRole('button', { name: 'تحقق وافتح الحساب' }).click();
      await p.getByText('تبي تضيف أول مركبة؟').waitFor({ timeout: 20000 });
      await p.getByTestId('plate').fill('أ ب ح ٤٤٥٦');
      await p.getByPlaceholder('مثال: ديزل، ٦٠ لتر يوميًا').fill('ديزل، ٦٠ لتر يوميًا');
      await p.getByRole('button', { name: 'افهمها' }).click();
      await p.waitForFunction(() => !document.querySelector('[data-testid=vehicle-preview]').disabled);
      await p.getByTestId('vehicle-preview').click();
      await p.getByTestId('vehicle-commit').click();
      await p.getByText(/حُفظت المركبة .* «مفعّلة»/).waitFor({ timeout: 20000 });
      timings.end = Date.now();
      await p.goto(BASE + '/app');
      await p.getByTestId('my-requests').getByText('مكتمل').waitFor();
      await shot(p, '1c-home-done');
    });
    await c.close();
  }

  // ---------------- ٢) عميل قائم: مديرة فرع جدة تجدول تقرير فرعها ----------------
  {
    const { c, p } = await mobile();
    await step('٢ — سارة (مديرة فرع جدة) تدخل: إجراءات العميل القائم و«تقاريري»', async () => {
      await p.goto(BASE + '/app');
      await apiAs(p).post('/api/demo/login', { userId: 'U-JED' });
      await p.goto(BASE + '/app');
      await p.getByTestId('account').getByText('سارة').waitFor();
      await p.getByTestId('my-reports').getByTestId('reports-manager').waitFor();
      await shot(p, '2a-home-existing');
    });
    await step('٢ — من «اسأل مفتاح»: «أرسل لي تقرير فرع جدة كل أحد الساعة ٨ على الإيميل» ← تأكيد وتفعيل', async () => {
      await p.getByLabel('اكتب لمفتاح').fill('أرسل لي تقرير فرع جدة كل أحد الساعة ٨ صباحًا على الإيميل');
      await p.getByLabel('اكتب لمفتاح').press('Enter');
      const card = p.getByTestId('report-setup');
      await card.waitFor({ timeout: 20000 });
      await card.getByText('فرع جدة').first().waitFor();
      await shot(p, '2b-report-setup');
      await card.getByRole('button', { name: 'أكّد وفعّل' }).click();
      await card.getByText('تم التفعيل').waitFor();
    });
    await step('٢ — «تقاريري» تعرض الجدول، والإيقاف المؤقت من نفس المكان', async () => {
      await p.goto(BASE + '/app');
      const mgr = p.getByTestId('my-reports').getByTestId('reports-manager');
      await mgr.getByText(/الأحد/).first().waitFor();
      await mgr.getByRole('button', { name: 'إيقاف مؤقت' }).first().click();
      await mgr.getByText('موقوف مؤقتًا').first().waitFor();
      await shot(p, '2c-my-reports');
    });
    await c.close();
  }

  // ---------------- ٣) موظف دعم يستلم طلبًا متوقفًا ويكمله ضمن صلاحياته ----------------
  let stalledRef;
  {
    const cust = await mobile();
    await step('٣ — عميل يتوقف عند تعارض بين السجل والشهادة الضريبية', async () => {
      await cust.p.goto(BASE + '/app');
      const a = apiAs(cust.p);
      await a.post('/api/pilot', { code: 'PILOT-2026' });
      const d = await (await a.post('/api/drafts', {})).json();
      if (!d.ref) throw new Error('تعذر إنشاء الطلب: ' + JSON.stringify(d));
      stalledRef = d.ref;
      for (const f of ['01-cr-alofoq.pdf', '06-vat-conflict.pdf'])
        await cust.p.request.post(`${BASE}/api/drafts/${d.id}/documents`, { headers: H, multipart: { file: { name: f, mimeType: 'application/pdf', buffer: fs.readFileSync(path.join(DOCS, f)) } } });
      await cust.p.request.patch(`${BASE}/api/drafts/${d.id}/fields`, { headers: H, data: { phone: '0557001200' } });
    });
    const { c, p } = await desktop();
    await step('٣ — ريما (الدعم) تجد الطلب وتستلمه؛ التفاصيل تظهر بعد الاستلام فقط', async () => {
      await staffLogin(p, 'ريما');
      await p.locator('[data-tab=cases]').click();
      const row = p.locator(`tr[data-ref="${stalledRef}"]`);
      await row.waitFor();
      if (await row.getByTestId('open').count()) throw new Error('التفاصيل ظاهرة قبل الاستلام');
      await shot(p, '3a-cases');
      await row.getByTestId('claim').click();
      await p.getByTestId('case-detail').waitFor();
    });
    await step('٣ — تصحح الحقل المتعارض من المستند، وتذكّر العميل، والعميل يرى من يتابعه', async () => {
      const det = p.getByTestId('case-detail');
      const conflictRow = det.locator('[data-testid=fields] tr', { has: p.locator('.chip.err') }).first();
      const fieldKey = await conflictRow.getAttribute('data-field');
      await conflictRow.getByTestId('edit').click();
      await conflictRow.locator('.small-choice').first().click();
      await conflictRow.getByRole('button', { name: 'احفظ' }).click();
      await confirmDialog(p, 'القيمة الصحيحة من السجل التجاري');
      await p.waitForFunction((k) => { const r = document.querySelector(`[data-field="${k}"]`); return r && !r.querySelector('.chip.err'); }, fieldKey, { timeout: 10000 });
      await shot(p, '3b-case-fixed');
      await det.getByTestId('notify').click();
      await confirmDialog(p, 'تذكير العميل بمراجعة البيانات وتأكيدها');
      await cust.p.goto(BASE + '/app');
      await cust.p.getByTestId('staff').getByText('ريما').waitFor();
      await shot(cust.p, '3c-customer-sees-staff');
      await p.getByTestId('case-detail').getByTestId('resolve').click();
      await confirmDialog(p, 'صححت التعارض والعميل يكمل التأكيد بنفسه');
    });
    await c.close(); await cust.c.close();
  }

  // ---------------- ٤) تعطيل القراءة ← اللوحة ← المتأثرون ← الاستئناف بلا إعادة رفع ----------------
  {
    const { c, p } = await desktop();
    const cust = await mobile();
    let ref;
    await step('٤ — عبدالرحمن (التشغيل) يحاكي تعطل قراءة المستندات: الأثر يظهر قبل التنفيذ', async () => {
      await staffLogin(p, 'عبدالرحمن');
      await p.locator('[data-key=reading]').getByRole('button', { name: 'محاكاة تعطل' }).click();
      await p.getByTestId('impact').waitFor();
      await shot(p, '4a-impact');
      await confirmDialog(p, 'تجربة تعطل القراءة في البيئة التجريبية');
      await p.locator('[data-key=reading][data-state=down]').waitFor({ timeout: 15000 });
    });
    await step('٤ — عميل يرفع أثناء العطل: الملف محفوظ، ولا يُطلب منه إعادة الرفع', async () => {
      await cust.p.goto(BASE + '/register'); await pilot(cust.p);
      await cust.p.getByRole('button', { name: 'سجّل مع مفتاح' }).click();
      await cust.p.getByTestId('doc-input').setInputFiles(['04-cr-almadar.pdf'].map((f) => path.join(DOCS, f)));
      await cust.p.getByText('محفوظ — بانتظار القراءة').first().waitFor({ timeout: 20000 });
      ref = (await (await cust.p.request.get(BASE + '/api/drafts/current')).json()).draft.ref;
      await cust.p.goto(BASE + '/app');
      await cust.p.getByTestId('reason').getByText(/لا تحتاج تعيد الرفع/).waitFor();
      await shot(cust.p, '4b-customer-pending');
    });
    await step('٤ — اللوحة: الخدمة متوقفة، حادثة مفتوحة، والطلبات المتأثرة بمراجعها', async () => {
      await p.getByRole('button', { name: 'افحص الآن' }).click();
      await p.getByTestId('incidents').getByText(/قراءة المستندات/).first().waitFor({ timeout: 15000 });
      await p.getByTestId('reading').getByText(ref).waitFor({ timeout: 15000 });
      await shot(p, '4c-board-outage');
    });
    await step('٤ — بعد التعافي: «أعد تشغيل القراءة» يقرأ المحفوظ والعميل يكمل بلا إعادة رفع', async () => {
      await p.locator('[data-key=reading]').getByRole('button', { name: 'إنهاء المحاكاة' }).click();
      await confirmDialog(p, 'انتهت التجربة، القراءة رجعت');
      await p.locator('[data-key=reading][data-state=ok]').waitFor({ timeout: 15000 });
      await p.getByTestId('resume-reading').click();
      await p.getByTestId('impact').waitFor();
      await confirmDialog(p, 'إعادة قراءة المستندات المحفوظة بعد التعافي');
      await p.getByRole('status').filter({ hasText: /قُرئ/ }).waitFor();
      await p.getByTestId('reading').getByText('لا مستندات معلقة.').waitFor({ timeout: 15000 });
      await shot(p, '4d-board-recovered');
      const v = (await (await cust.p.request.get(BASE + '/api/drafts/current')).json()).draft;
      const docs = v.documents.filter((x) => !x.replaced);
      if (docs.length !== 1 || docs[0].status !== 'read') throw new Error('المستند لم يُقرأ: ' + JSON.stringify(docs.map((d) => d.status)));
      await cust.p.goto(BASE + '/miftah');
      await cust.p.getByText('تمت القراءة').first().waitFor();
      await shot(cust.p, '4e-customer-read');
    });
    await step('٤ — السجل: من نفّذ ولماذا', async () => {
      await p.locator('[data-tab=staff]').click();
      await p.getByTestId('audit').getByText('استئناف القراءة').waitFor();
      await p.getByTestId('audit').getByText('إعادة قراءة المستندات المحفوظة بعد التعافي').waitFor();
      await shot(p, '4f-audit');
    });
    await c.close(); await cust.c.close();
  }
} finally {
  await browser.close();
  const ok = results.filter((r) => r.ok).length;
  const summary = { base: BASE, passed: ok, total: results.length, results, errors, firstDocToFirstVehicleMs: timings.end && timings.start ? timings.end - timings.start : null };
  fs.writeFileSync(path.join(OUT, 'portals-results.json'), JSON.stringify(summary, null, 2));
  console.log(`\n${ok}/${results.length} passed; page errors: ${errors.length}`);
}
