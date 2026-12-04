// «ادعُ شركة واكسب» على متصفح حقيقي ببيانات اصطناعية — يتطلب خادمًا يعمل (MIFTAH_ROLLOUT=all):
// BASE_URL=http://localhost:8080 node e2e/referral.mjs
// المالك يفتح الصفحة الأولى ← ينسخ رابطه ← شركة جديدة تفتح الرابط على جوالها وتسجّل وتضيف أول مركبة ← خصم ٣٠٪ للمالك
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
const ctxOf = async (opts) => { const c = await browser.newContext({ ...opts, locale: 'ar-SA' }); const p = await c.newPage(); p.on('pageerror', (e) => errors.push(String(e))); return { c, p }; };
const shot = (p, n) => p.screenshot({ path: path.join(OUT, 'referral-' + n + '.png'), fullPage: true });
const json = async (r) => { if (!r.ok()) throw new Error(r.url() + ' ' + r.status() + ' ' + (await r.text()).slice(0, 200)); return r.json(); };

let link;
try {
  const owner = await ctxOf({ viewport: { width: 1280, height: 900 } });
  await step('١) المالك يفتح الصفحة الأولى ويرى رابط الدعوة', async () => {
    await json(await owner.p.request.post(BASE + '/api/demo/login', { headers: H, data: { userId: 'U-OWNER' } }));
    await owner.p.goto(BASE + '/app');
    await owner.p.getByTestId('referral').waitFor();
    link = (await owner.p.getByTestId('ref-link').textContent()).trim();
    if (!/\/i\/[A-Z2-9]{8}$/.test(link)) throw new Error('link ' + link);
    await owner.p.getByTestId('ref-stats').getByText('٠٪').waitFor();
    const wa = await owner.p.getByTestId('ref-wa').getAttribute('href');
    if (!wa.startsWith('https://wa.me/?text=') || !decodeURIComponent(wa).includes(link)) throw new Error('whatsapp link');
    await owner.p.getByRole('button', { name: /ادعُ شركة واكسب/ }).waitFor();
    await owner.p.getByTestId('referral').scrollIntoViewIfNeeded();
    await shot(owner.p, '1-owner-before');
  });

  const guest = await ctxOf({ ...devices['iPhone 13'] });
  const code = link.split('/i/')[1];
  await step('٢) شركة جديدة تفتح الرابط على جوالها', async () => {
    await guest.p.goto(BASE + '/i/' + code);
    await guest.p.getByTestId('invite-start').waitFor();
    await guest.p.waitForLoadState('networkidle');
    await shot(guest.p, '2-invite-mobile');
    await guest.p.getByTestId('invite-start').click();
    await guest.p.waitForURL(/\/register/);
  });

  await step('٣) الشركة تسجّل وتفتح حسابًا وتضيف أول مركبة', async () => {
    const rq = guest.p.request;
    const d = await json(await rq.post(BASE + '/api/drafts', { headers: H }));
    for (const f of ['01-cr-alofoq.pdf', '02-vat-alofoq.pdf', '03-address-alofoq.png'])
      await json(await rq.post(`${BASE}/api/drafts/${d.id}/documents`, { headers: H, multipart: { file: { name: f, mimeType: f.endsWith('.png') ? 'image/png' : 'application/pdf', buffer: fs.readFileSync(path.join(DOCS, f)) } } }));
    for (let i = 0; i < 50 && (await json(await rq.get(`${BASE}/api/drafts/${d.id}`))).next === 'processing'; i++) await guest.p.waitForTimeout(100);
    let v = await json(await rq.patch(`${BASE}/api/drafts/${d.id}/fields`, { headers: H, data: { email: 'ops@alofoq.example', phone: '0551234567', repName: 'سالم عبدالله القحطاني' } }));
    v = await json(await rq.post(`${BASE}/api/drafts/${d.id}/review/confirm`, { headers: H, data: { hash: v.review.hash } }));
    const s = await json(await rq.post(`${BASE}/api/drafts/${d.id}/verification/send`, { headers: H, data: { channel: 'sms' } }));
    let otp;
    for (let i = 0; i < 30 && !otp; i++) { const m = (await json(await rq.get(BASE + '/api/dev/inbox'))).filter((x) => x.to === '+966551234567').pop(); otp = m?.body.match(/(\d{6})/)?.[1]; if (!otp) await guest.p.waitForTimeout(150); }
    await json(await rq.post(`${BASE}/api/drafts/${d.id}/verification/check`, { headers: H, data: { channel: 'sms', challengeId: s.challengeId, code: otp } }));
    const sub = await json(await rq.post(`${BASE}/api/drafts/${d.id}/submit`, { headers: H }));
    if (sub.account?.outcome !== 'created') throw new Error('account ' + JSON.stringify(sub.account));
    const pv = await json(await rq.post(BASE + '/api/fleet/vehicles/preview', { headers: H, data: { origin: 'form', draftId: d.id, items: [{ plate: 'أ ب ح ١٢٣٤', policy: { fuelType: 'diesel', value: 60, unit: 'liter', period: 'daily' } }] } }));
    const cm = await json(await rq.post(BASE + '/api/fleet/commit', { headers: H, data: { previewId: pv.previewId, hash: pv.hash } }));
    for (let i = 0; i < 100; i++) { const b = await json(await rq.get(`${BASE}/api/fleet/batches/${cm.batchId}`)); if (b.status !== 'running') break; await guest.p.waitForTimeout(50); }
    if ((await json(await rq.get(`${BASE}/api/drafts/${d.id}`))).next !== 'done') throw new Error('not done');
  });

  await step('٤) المالك يرى الدعوة مكتملة وخصم ٣٠٪ جاهزًا', async () => {
    await owner.p.reload();
    await owner.p.getByTestId('ref-ready').waitFor();
    const stats = await owner.p.getByTestId('ref-stats').innerText();
    if (!/٣٠٪/.test(stats)) throw new Error('stats ' + stats);
    await owner.p.getByTestId('ref-invites').getByText('اكتملت').waitFor();
    await owner.p.getByTestId('referral').scrollIntoViewIfNeeded();
    await shot(owner.p, '3-owner-after');
    const m = await ctxOf({ ...devices['iPhone 13'] });
    await json(await m.p.request.post(BASE + '/api/demo/login', { headers: H, data: { userId: 'U-OWNER' } }));
    await m.p.goto(BASE + '/app');
    await m.p.getByTestId('ref-ready').waitFor();
    await m.p.getByTestId('referral').scrollIntoViewIfNeeded();
    await m.p.screenshot({ path: path.join(OUT, 'referral-4-owner-mobile.png') });
  });
  if (errors.length) throw new Error('page errors: ' + errors.join(' | '));
} finally {
  fs.writeFileSync(path.join(OUT, 'referral-results.json'), JSON.stringify({ at: new Date().toISOString(), results, pageErrors: errors }, null, 2));
  await browser.close();
}
