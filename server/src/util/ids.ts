import crypto from 'node:crypto';

export const newId = (prefix = '') => prefix + crypto.randomUUID();
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** مرجع قصير قابل للقراءة للدعم، مثل MFT-7K3Q9H */
export function shortRef(prefix: string, len = 6) {
  const bytes = crypto.randomBytes(len);
  return prefix + '-' + Array.from(bytes, (b) => ALPHA[b % ALPHA.length]).join('');
}
export const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');
export const hmac = (secret: string, data: string) => crypto.createHmac('sha256', secret).update(data).digest('hex');
export function safeEqual(a: string, b: string) {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
/** تسلسل JSON ثابت الترتيب لحساب بصمة النسخة المعتمدة */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object')
    return '{' + Object.keys(v as object).sort().filter((k) => (v as any)[k] !== undefined).map((k) => JSON.stringify(k) + ':' + canonical((v as any)[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}
export const hashOf = (v: unknown) => sha256(canonical(v));
