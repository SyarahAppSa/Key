import crypto from 'node:crypto';
import type { Ctx } from './context.js';

export type Session = { id: string; user_id: string | null; account_id: string | null; pilot: number };
export class SessionService {
  constructor(private ctx: Ctx) {}
  get(id?: string | null): Session | null {
    if (!id) return null;
    const s = this.ctx.db.prepare('SELECT id,user_id,account_id,pilot FROM sessions WHERE id=?').get(id) as any;
    if (s) this.ctx.db.prepare('UPDATE sessions SET last_seen=? WHERE id=?').run(Date.now(), id);
    return s ?? null;
  }
  create(): Session {
    const id = crypto.randomBytes(32).toString('base64url');
    this.ctx.db.prepare('INSERT INTO sessions(id,created_at,last_seen) VALUES(?,?,?)').run(id, Date.now(), Date.now());
    return { id, user_id: null, account_id: null, pilot: 0 };
  }
  bindUser(id: string, userId: string | null, accountId: string | null) {
    this.ctx.db.prepare('UPDATE sessions SET user_id=?, account_id=? WHERE id=?').run(userId, accountId, id);
  }
  setPilot(id: string) { this.ctx.db.prepare('UPDATE sessions SET pilot=1 WHERE id=?').run(id); }
}
