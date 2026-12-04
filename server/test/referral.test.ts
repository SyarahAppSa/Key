/**
 * «ادعُ شركة واكسب»: الرابط ثابت لكل حساب، الزيارة تُحسب مرة لكل جلسة، الطلب يُنسب للداعي،
 * والمكافأة (خصم ٣٠٪ على شهر اشتراك) تُمنح مرة واحدة فقط بعد فتح حساب جديد وحفظ أول مركبة.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerAlofoq, setup, waitBatch, type Client } from './helpers.js';

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup({ MIFTAH_PUBLIC_URL: 'https://miftah.test' }); });
afterAll(async () => { await t.app.close(); });

const loginAs = async (userId: string) => { const c = t.client(); expect((await c.post('/api/demo/login', { userId })).status).toBe(200); return c; };

async function firstVehicle(c: Client, draftId: string) {
  const pv = await c.post('/api/fleet/vehicles/preview', { origin: 'form', draftId, items: [{ plate: 'أ ب ح ١٢٣٤', policy: { fuelType: 'diesel', value: 60, unit: 'liter', period: 'daily' } }] });
  const cm = await c.post('/api/fleet/commit', { previewId: pv.body.previewId, hash: pv.body.hash });
  await waitBatch(c, cm.body.batchId);
}

describe('ادعُ شركة واكسب', () => {
  it('بلا دخول: لا رابط', async () => {
    expect((await t.client().get('/api/referral')).status).toBe(401);
  });

  it('الرحلة كاملة: زيارة ← تسجيل ← أول مركبة ← خصم ٣٠٪ مرة واحدة', async () => {
    const users = (await t.client().get('/api/demo/users')).body as any[];
    const owner = users.find((u) => u.role === 'owner');
    const ref = await loginAs(owner.id);
    const s0 = (await ref.get('/api/referral')).body;
    expect(s0).toMatchObject({ enabled: true, percent: 30, visits: 0, signedUp: 0, qualified: 0, currentDiscount: 0 });
    expect(s0.code).toMatch(/^[A-Z2-9]{8}$/);
    expect(s0.url).toBe(`https://miftah.test/i/${s0.code}`);
    // الرمز ثابت للحساب
    expect((await ref.get('/api/referral')).body.code).toBe(s0.code);

    // الحساب لا يدعو نفسه
    expect((await ref.post('/api/referral/visit', { code: s0.code })).body).toMatchObject({ valid: true, self: true });
    // رمز غير صحيح
    expect((await t.client().post('/api/referral/visit', { code: 'NOPE' })).body).toEqual({ valid: false });

    const guest = t.client();
    expect((await guest.post('/api/referral/visit', { code: s0.code.toLowerCase() })).body).toMatchObject({ valid: true, percent: 30 });
    await guest.post('/api/referral/visit', { code: s0.code }); // إعادة التحميل لا تضاعف الزيارات
    expect((await ref.get('/api/referral')).body).toMatchObject({ visits: 1, started: 0 });

    const r = await registerAlofoq(t, guest);
    expect(r.submit.body.account.outcome).toBe('created');
    const s1 = (await ref.get('/api/referral')).body;
    expect(s1).toMatchObject({ started: 1, signedUp: 1, qualified: 0, currentDiscount: 0 });
    expect(s1.invites[0]).toMatchObject({ status: 'signed_up' });
    // لا اسم ولا بيانات للشركة المدعوة
    expect(JSON.stringify(s1)).not.toMatch(/الأفق|1010987654|alofoq/);

    await firstVehicle(guest, r.draftId);
    const s2 = (await ref.get('/api/referral')).body;
    expect(s2).toMatchObject({ qualified: 1, currentDiscount: 30, rewards: { available: 1, applied: 0 } });
    expect(s2.invites[0].status).toBe('qualified');
    // المكافأة لا تتكرر بإعادة المزامنة
    t.referrals.sync();
    expect((t.ctx.db.prepare('SELECT COUNT(*) c FROM referral_rewards').get() as any).c).toBe(1);

    // الفوترة تستهلك شهرًا واحدًا لكل فاتورة، ومتساوية الأثر على رقم الفاتورة
    expect(t.referrals.applyToInvoice(owner.accountId, 'INV-1')).toEqual({ percent: 30 });
    expect(t.referrals.applyToInvoice(owner.accountId, 'INV-1')).toEqual({ percent: 30, duplicate: true });
    expect(t.referrals.applyToInvoice(owner.accountId, 'INV-2')).toEqual({ percent: 0 });
    expect((await ref.get('/api/referral')).body).toMatchObject({ currentDiscount: 0, rewards: { available: 0, applied: 1 } });
  });

  it('الشركة التي لها حساب قائم لا تُحتسب', async () => {
    const users = (await t.client().get('/api/demo/users')).body as any[];
    const owner = users.filter((u) => u.role === 'owner')[1] ?? users.find((u) => u.role === 'admin');
    const ref = await loginAs(owner.id);
    const code = (await ref.get('/api/referral')).body.code;
    const guest = t.client();
    await guest.post('/api/referral/visit', { code });
    // الأفق سُجلت في الاختبار السابق: الطلب الجديد ينتهي إلى «حساب قائم»
    const r = await registerAlofoq(t, guest, { phone: '0551234999' });
    expect(r.submit.body.account?.outcome ?? r.submit.body.draft?.next).not.toBe('created');
    const s = (await ref.get('/api/referral')).body;
    expect(s).toMatchObject({ signedUp: 0, qualified: 0, currentDiscount: 0 });
    expect(s.invites[0]?.status).toBe('not_eligible');
  });

  it('الصفحة الأولى للعميل القائم تحمل ملخص الدعوة', async () => {
    const users = (await t.client().get('/api/demo/users')).body as any[];
    const c = await loginAs(users.find((u) => u.role === 'owner').id);
    expect((await c.get('/api/customer/home')).body.referral).toMatchObject({ percent: 30 });
  });
});
