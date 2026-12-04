/** إخفاء البيانات الحساسة قبل السجلات والتحليلات */
export function maskPhone(p?: string | null) {
  if (!p) return p ?? null;
  return p.length > 6 ? p.slice(0, 5) + '*'.repeat(Math.max(0, p.length - 7)) + p.slice(-2) : '***';
}
export function maskEmail(e?: string | null) {
  if (!e) return e ?? null;
  const [u, d] = e.split('@');
  return (u?.[0] ?? '') + '***@' + (d ?? '');
}
export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.body.code',
  'req.body.phone',
  'req.body.email',
  'res.headers["set-cookie"]',
];
