import type { Config } from '../config.js';
import type { DB } from '../db.js';
import type { Integrations } from '../integrations/ports.js';

export type Ctx = { cfg: Config; db: DB; int: Integrations; log: { info: (o: any, m?: string) => void; warn: (o: any, m?: string) => void; error: (o: any, m?: string) => void } };

/** خطأ موجّه للعميل برمز ورسالة عربية */
export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: any) { super(message); }
}
