import { AmbiguousOutcomeError } from '../integrations/ports.js';
import { AppError, type Ctx } from './context.js';

const inflight = new Map<string, Promise<any>>();

/**
 * تنفيذ مرة واحدة لكل مفتاح:
 * - طلبان متزامنان بنفس المفتاح ينتظران التنفيذ نفسه
 * - إعادة المحاولة بعد الاكتمال تعيد النتيجة المحفوظة
 * - عند غموض النتيجة نستعلم عن العملية الأصلية أولًا (resolve) قبل أي إعادة
 */
export async function once<T>(ctx: Ctx, key: string, scope: string, requestHash: string, fn: () => Promise<T>, resolve?: () => Promise<T | null>): Promise<T> {
  const row = ctx.db.prepare('SELECT * FROM idempotency WHERE key=?').get(key) as any;
  if (row && row.request_hash !== requestHash) throw new AppError(409, 'idempotency_conflict', 'هذا الطلب سبق اعتماده ببيانات مختلفة');
  if (row?.status === 'completed') return JSON.parse(row.response);
  if (inflight.has(key)) return inflight.get(key)!;
  const p = (async () => {
    const now = Date.now();
    if (!row) ctx.db.prepare('INSERT INTO idempotency(key,scope,request_hash,status,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(key, scope, requestHash, 'in_progress', now, now);
    else if (row.status === 'in_progress' && resolve) {
      // تنفيذ سابق انقطع (مثل إعادة تشغيل الخادم): نسأل النظام عن نتيجته أولًا
      const prior = await resolve();
      if (prior) return save(ctx, key, prior);
    }
    try {
      return save(ctx, key, await fn());
    } catch (e) {
      if (e instanceof AmbiguousOutcomeError && resolve) {
        const prior = await resolve();
        if (prior) return save(ctx, key, prior);
      }
      ctx.db.prepare("UPDATE idempotency SET status='failed', updated_at=? WHERE key=?").run(Date.now(), key);
      throw e;
    }
  })();
  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
}
function save<T>(ctx: Ctx, key: string, res: T): T {
  ctx.db.prepare("UPDATE idempotency SET status='completed', response=?, updated_at=? WHERE key=?").run(JSON.stringify(res), Date.now(), key);
  return res;
}
