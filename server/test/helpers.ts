import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

export const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../demo/documents');
export const XL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../demo/excel');
process.env.DEMO_LATENCY_MS = '3';

export async function setup(env: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mft-test-'));
  const cfg = loadConfig({ MIFTAH_DATA_DIR: dir, MIFTAH_DB_FILE: ':memory:', MIFTAH_ROLLOUT: 'all', MIFTAH_WEB_DIST: '/nonexistent', OTP_RESEND_COOLDOWN_SECONDS: '30', EMAIL_VERIFICATION_REQUIRED: 'false', AUTHORIZATION_POLICY: 'cr_manager_or_letter', ADMIN_HEALTH_INTERVAL_MS: '0', ...env });
  const built = await buildApp({ config: cfg, logger: false });
  return { ...built, client: () => new Client(built.app) };
}

export class Client {
  cookie = '';
  constructor(private app: any) {}
  async req(method: string, url: string, payload?: any, headers: Record<string, string> = {}) {
    const res = await this.app.inject({ method, url, payload, headers: { 'x-miftah': '1', cookie: this.cookie, ...headers } });
    const sc = res.headers['set-cookie'];
    if (sc) this.cookie = (Array.isArray(sc) ? sc : [sc]).map((c: string) => c.split(';')[0]).join('; ');
    let body: any = res.body;
    try { body = JSON.parse(res.body); } catch {}
    return { status: res.statusCode, body, raw: res };
  }
  get(u: string) { return this.req('GET', u); }
  post(u: string, b?: any) { return this.req('POST', u, b ?? {}); }
  patch(u: string, b: any) { return this.req('PATCH', u, b); }
  upload(u: string, filename: string, buf: Buffer, field = 'file') {
    const boundary = '----mft' + Math.random().toString(16).slice(2);
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    return this.req('POST', u, Buffer.concat([head, buf, tail]), { 'content-type': `multipart/form-data; boundary=${boundary}` });
  }
  doc(draftId: string, name: string, replace?: string) {
    return this.upload(`/api/drafts/${draftId}/documents${replace ? '?replace=' + replace : ''}`, name, fs.readFileSync(path.join(DOCS, name)));
  }
}

/** رحلة تسجيل كاملة حتى فتح الحساب — تُستخدم في عدة اختبارات */
export async function registerAlofoq(t: Awaited<ReturnType<typeof setup>>, c: Client, opts: { phone?: string } = {}) {
  const d = (await c.post('/api/drafts')).body;
  for (const f of ['01-cr-alofoq.pdf', '02-vat-alofoq.pdf', '03-address-alofoq.png']) await c.doc(d.id, f);
  const phone = opts.phone ?? '0551234567';
  let v = (await c.patch(`/api/drafts/${d.id}/fields`, { email: 'ops@alofoq.example', phone, repName: 'سالم عبدالله القحطاني' })).body;
  v = (await c.post(`/api/drafts/${d.id}/review/confirm`, { hash: v.review.hash })).body;
  const s = (await c.post(`/api/drafts/${d.id}/verification/send`, { channel: 'sms' })).body;
  const code = t.verification.lastCode(v.fields.phone.value)!;
  const chk = (await c.post(`/api/drafts/${d.id}/verification/check`, { channel: 'sms', challengeId: s.challengeId, code })).body;
  const sub = await c.post(`/api/drafts/${d.id}/submit`);
  return { draftId: d.id, ref: d.ref, view: v, check: chk, submit: sub };
}
export async function waitBatch(c: Client, id: string) {
  for (let i = 0; i < 200; i++) {
    const b = (await c.get(`/api/fleet/batches/${id}`)).body;
    if (b.status !== 'running') return b;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('batch timeout');
}
