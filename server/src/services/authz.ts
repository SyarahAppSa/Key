import type { PortalUser } from '../integrations/ports.js';
import { AppError, type Ctx } from './context.js';

export type Action = 'fleet.view' | 'fleet.write' | 'drivers.write' | 'branches.write';

/** فصل حق العرض عن حق التنفيذ، وتقييد الفروع — يُستدعى في كل قراءة وكتابة */
export function can(u: PortalUser, action: Action, branchId?: string): boolean {
  const inBranch = u.branchIds === 'all' || (branchId !== undefined && u.branchIds.includes(branchId));
  switch (action) {
    case 'fleet.view': return branchId === undefined ? true : inBranch;
    case 'fleet.write':
    case 'drivers.write': return u.role !== 'viewer' && (branchId === undefined ? true : inBranch);
    case 'branches.write': return u.role === 'owner' || u.role === 'admin';
  }
}
export function assertCan(u: PortalUser, action: Action, branchId?: string) {
  if (!can(u, action, branchId)) throw new AppError(403, 'forbidden', action === 'fleet.view' ? 'لا تملك صلاحية الاطلاع على هذا الفرع' : 'لا تملك صلاحية تنفيذ هذا الإجراء على هذا الفرع');
}
export function visibleBranchIds(u: PortalUser, all: { id: string }[]) {
  return u.branchIds === 'all' ? all.map((b) => b.id) : all.filter((b) => (u.branchIds as string[]).includes(b.id)).map((b) => b.id);
}
export async function requireUser(ctx: Ctx, userId: string | null | undefined): Promise<PortalUser> {
  if (!userId) throw new AppError(401, 'unauthenticated', 'سجّل الدخول أولًا');
  const u = await ctx.int.identity.getUser(userId);
  if (!u) throw new AppError(401, 'unauthenticated', 'انتهت الجلسة، سجّل الدخول مجددًا');
  return u;
}
