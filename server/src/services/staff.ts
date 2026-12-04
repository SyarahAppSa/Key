/**
 * موظفو مفتاح وأدوارهم وصلاحياتهم، وسجل الإجراءات الإدارية.
 * كل مسار إداري يتحقق من الصلاحية في الخادم؛ الواجهة تخفي الأزرار فقط للتسهيل.
 */
import { AppError, type Ctx } from './context.js';

export type StaffRole = 'admin' | 'ops' | 'support' | 'monitor';
export type Staff = { id: string; name: string; role: StaffRole; active: boolean };

export const ROLE_LABEL: Record<StaffRole, string> = { admin: 'الإدارة', ops: 'التشغيل', support: 'الدعم', monitor: 'المراقبة' };

export type Perm =
  | 'dashboard.view' | 'journeys.view' | 'cost.view' | 'audit.view' | 'reports.view'
  | 'cases.view' | 'cases.claim' | 'cases.assign' | 'cases.work'
  | 'steps.retry' | 'reports.retry' | 'incidents.ack'
  | 'controls.toggle' | 'ai.route' | 'maintenance'
  | 'content.edit' | 'content.approve' | 'staff.manage' | 'simulate';

const ALL: StaffRole[] = ['admin', 'ops', 'support', 'monitor'];
export const PERMS: Record<Perm, StaffRole[]> = {
  'dashboard.view': ALL, 'journeys.view': ALL, 'reports.view': ALL,
  'cost.view': ['admin', 'ops', 'monitor'], 'audit.view': ['admin', 'ops', 'monitor'],
  'cases.view': ['admin', 'ops', 'support'], 'cases.claim': ['admin', 'ops', 'support'], 'cases.work': ['admin', 'ops', 'support'],
  'cases.assign': ['admin', 'ops'],
  // إعادة تشغيل خطوة: التشغيل لكل الطلبات، والدعم لطلباته المكلّف بها فقط (يُتحقق من التكليف في الخدمة)
  'steps.retry': ['admin', 'ops', 'support'],
  'reports.retry': ['admin', 'ops'], 'incidents.ack': ['admin', 'ops'],
  // أوامر الإيقاف والتحويل والاستعادة: للمخوّلين فقط
  'controls.toggle': ['admin', 'ops'], 'ai.route': ['admin', 'ops'], 'maintenance': ['admin', 'ops'],
  'content.edit': ['admin', 'ops'], 'content.approve': ['admin'],
  'staff.manage': ['admin'], 'simulate': ['admin', 'ops'],
};
export const can = (s: Staff, p: Perm) => s.active && PERMS[p].includes(s.role);
export const permsOf = (s: Staff) => (Object.keys(PERMS) as Perm[]).filter((p) => can(s, p));

/** موظفون تجريبيون بأسماء اصطناعية */
const SEED: Omit<Staff, 'active'>[] = [
  { id: 'ST-ADMIN', name: 'منيرة العبدالله (الإدارة)', role: 'admin' },
  { id: 'ST-OPS', name: 'عبدالرحمن السالم (التشغيل)', role: 'ops' },
  { id: 'ST-SUP1', name: 'ريما الحربي (الدعم)', role: 'support' },
  { id: 'ST-SUP2', name: 'فارس القحطاني (الدعم)', role: 'support' },
  { id: 'ST-MON', name: 'لمى الشمري (المراقبة)', role: 'monitor' },
];

export class StaffService {
  constructor(private ctx: Ctx) {
    const n = (ctx.db.prepare('SELECT COUNT(*) c FROM staff_users').get() as any).c;
    if (!n && ctx.cfg.demoMode) for (const s of SEED) ctx.db.prepare('INSERT INTO staff_users(id,name,role,active,created_at) VALUES(?,?,?,1,?)').run(s.id, s.name, s.role, Date.now());
  }
  get(id: string | null | undefined): Staff | null {
    if (!id) return null;
    const r = this.ctx.db.prepare('SELECT * FROM staff_users WHERE id=?').get(id) as any;
    return r ? { id: r.id, name: r.name, role: r.role, active: !!r.active } : null;
  }
  list(): Staff[] { return (this.ctx.db.prepare('SELECT * FROM staff_users ORDER BY created_at, id').all() as any[]).map((r) => ({ id: r.id, name: r.name, role: r.role, active: !!r.active })); }
  update(actor: Staff, id: string, patch: { role?: StaffRole; active?: boolean }, reason: string) {
    const t = this.get(id);
    if (!t) throw new AppError(404, 'not_found', 'الموظف غير موجود');
    if (patch.role && !ALL.includes(patch.role)) throw new AppError(422, 'bad_role', 'دور غير معروف');
    if (t.id === actor.id && (patch.role && patch.role !== 'admin' || patch.active === false)) throw new AppError(409, 'self', 'لا يمكنك سحب صلاحية الإدارة من نفسك');
    this.ctx.db.prepare('UPDATE staff_users SET role=COALESCE(?,role), active=COALESCE(?,active) WHERE id=?').run(patch.role ?? null, patch.active === undefined ? null : patch.active ? 1 : 0, id);
    adminAudit(this.ctx, actor, 'staff.update', { target: id, reason, impact: { from: { role: t.role, active: t.active }, to: patch }, result: 'ok' });
    return this.get(id);
  }
}

/** سجل الإجراءات الإدارية — بلا رموز تحقق أو أسرار أو محتوى مستندات */
export function adminAudit(ctx: Ctx, s: Staff | null, action: string, e: { target?: string; reason?: string; impact?: unknown; result: string; ip?: string }) {
  ctx.db.prepare('INSERT INTO admin_audit(at,staff_id,role,action,target,reason,impact,result,ip) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(Date.now(), s?.id ?? null, s?.role ?? null, action, e.target ?? null, e.reason?.slice(0, 300) ?? null, e.impact === undefined ? null : JSON.stringify(e.impact), e.result, e.ip ?? null);
  ctx.log.info({ staff: s?.id, action, target: e.target, result: e.result }, 'admin_audit');
}

export function securityEvent(ctx: Ctx, kind: 'login_failed' | 'access_denied' | 'login', actor: string | null, detail: string, ip?: string) {
  ctx.db.prepare('INSERT INTO security_events(at,kind,actor,detail,ip) VALUES(?,?,?,?,?)').run(Date.now(), kind, actor, detail.slice(0, 200), ip ?? null);
}

/** أمر حساس: يتطلب سببًا مكتوبًا */
export function requireReason(reason: unknown): string {
  const r = String(reason ?? '').trim();
  if (r.length < 5) throw new AppError(422, 'reason_required', 'اكتب سبب الإجراء (٥ أحرف على الأقل)');
  return r.slice(0, 300);
}
