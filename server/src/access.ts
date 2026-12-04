/**
 * بوابة دخول بسيطة لنسخة العرض المنشورة: رمز وصول يُعطى لفريق التجربة فقط.
 * تعمل فقط إذا ضُبط MIFTAH_ACCESS_CODE، ولا تغني عن الدخول الموحد في الإنتاج.
 */
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';

const COOKIE = 'mft_gate';
const page = (err = '') => `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>مفتاح من سيارة آب — دخول التجربة</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,"Segoe UI",Tahoma,sans-serif;background:linear-gradient(160deg,#24124a,#3a2a86);color:#fff}
form{background:#fff;color:#1e1340;border-radius:16px;padding:28px;width:min(360px,88vw);display:flex;flex-direction:column;gap:12px;box-shadow:0 10px 40px rgba(0,0,0,.25)}
h1{margin:0;font-size:1.3rem}p{margin:0;color:#5e5679;font-size:.9rem}input{font:inherit;padding:12px;border:1px solid #e2dcf3;border-radius:10px;direction:ltr;text-align:center;letter-spacing:.1em}
button{font:inherit;padding:12px;border:0;border-radius:999px;background:#6d42ec;color:#fff;font-weight:700;cursor:pointer}.err{color:#b3261e}.tag{align-self:flex-start;background:#efeafe;color:#5530cf;border-radius:999px;padding:2px 10px;font-size:.8rem}
</style></head><body><form method="post" action="/__access"><span class="tag">بيئة تجريبية</span><h1>مفتاح من سيارة آب</h1>
<p>أدخل رمز الوصول للتجربة. كل البيانات اصطناعية.</p>${err ? `<p class="err">${err}</p>` : ''}
<label for="c" style="position:absolute;left:-9999px">رمز الوصول</label><input id="c" name="code" autocomplete="off" required autofocus>
<button type="submit">دخول</button></form></body></html>`;

export function registerAccessGate(app: FastifyInstance, code: string, secure: boolean) {
  if (!code) return;
  const want = crypto.createHash('sha256').update(code).digest();
  const tries = new Map<string, number[]>();
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 2048 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(String(body))));
  });
  app.addHook('onRequest', async (req, reply) => {
    const url = req.url.split('?')[0];
    if (url === '/api/health') return;
    if (url === '/__access' && req.method === 'POST') return;
    const c = req.cookies[COOKIE];
    if (c && req.unsignCookie(c).valid) return;
    if (url.startsWith('/api/')) return reply.code(401).send({ error: { code: 'access_required', message: 'أدخل رمز الوصول للتجربة' } });
    return reply.code(200).type('text/html; charset=utf-8').header('Cache-Control', 'no-store').send(page());
  });
  app.post('/__access', async (req, reply) => {
    const ip = req.ip, now = Date.now();
    const arr = (tries.get(ip) ?? []).filter((t) => now - t < 15 * 60_000);
    if (arr.length >= 10) return reply.code(429).type('text/html; charset=utf-8').send(page('محاولات كثيرة، حاول بعد ربع ساعة'));
    arr.push(now); tries.set(ip, arr);
    const got = crypto.createHash('sha256').update(String((req.body as any)?.code ?? '').trim()).digest();
    if (!crypto.timingSafeEqual(got, want)) return reply.code(401).type('text/html; charset=utf-8').send(page('الرمز غير صحيح'));
    tries.delete(ip);
    reply.setCookie(COOKIE, '1', { path: '/', httpOnly: true, sameSite: 'lax', secure, signed: true, maxAge: 60 * 60 * 24 * 30 });
    return reply.redirect('/register', 303);
  });
}
