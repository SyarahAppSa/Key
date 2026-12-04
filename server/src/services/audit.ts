import { shortRef } from '../util/ids.js';
import type { Ctx } from './context.js';

/** سجل تدقيق: مرجع العملية، المستخدم، الحالة، المدة، ملخص التغييرات — دون بيانات اتصال أو قيم مستندات */
export function audit(ctx: Ctx, e: { opRef?: string; actor?: string | null; accountId?: string | null; action: string; status: string; durationMs?: number; summary?: any }) {
  const opRef = e.opRef ?? shortRef('OP');
  ctx.db.prepare('INSERT INTO audit_log(op_ref,actor,account_id,action,status,duration_ms,summary,at) VALUES(?,?,?,?,?,?,?,?)')
    .run(opRef, e.actor ?? null, e.accountId ?? null, e.action, e.status, e.durationMs ?? null, e.summary ? JSON.stringify(e.summary) : null, Date.now());
  ctx.log.info({ opRef, action: e.action, status: e.status, durationMs: e.durationMs }, 'audit');
  return opRef;
}
