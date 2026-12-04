/**
 * المرحلة الثالثة — متابعة الأسطول:
 * تعديل حدود الوقود، نقل مركبات بين الفروع، وتفسير تعذر التعبئة من سجل النظام.
 * كل تغيير: معاينة مثبتة ببصمة ← اعتماد صريح ← تنفيذ لكل مركبة بمفتاح منع تكرار ← نتيجة لكل صف وإعادة المتعثر فقط.
 */
import { j } from '../db.js';
import { newId, hashOf } from '../util/ids.js';
import { arabicDigits } from '../util/arabic.js';
import { validatePolicy, describePolicy, samePolicy, label, type FuelPolicy } from '../domain/policy.js';
import { AmbiguousOutcomeError, BusinessRuleError, type Branch, type PortalUser, type Vehicle } from '../integrations/ports.js';
import { AppError, type Ctx } from './context.js';
import { assertCan, can, visibleBranchIds } from './authz.js';
import { audit } from './audit.js';
import { once } from './idempotency.js';

type Row = {
  vehicleId: string; plate: string; branchId: string; branchName: string;
  current: FuelPolicy | null; currentText: string; next: FuelPolicy | null; nextText: string;
  targetBranchId?: string; targetBranchName?: string;
  status: 'ok' | 'unchanged' | 'error' | 'conflict'; errors: string[]; note?: string;
};

export class FleetOpsService {
  constructor(private ctx: Ctx) {}

  private async load(user: PortalUser) {
    const f = this.ctx.int.fleet;
    const [caps, branches, vehicles] = await Promise.all([f.getCapabilities(user.accountId), f.listBranches(user.accountId), f.listVehicles(user.accountId)]);
    return { caps, branches, vehicles, vis: visibleBranchIds(user, branches) };
  }

  /** «غيّر حد مركبات فرع الرياض إلى ١٥٠ لتر أسبوعيًا» */
  async previewLimits(user: PortalUser, req: { branchId?: string | null; vehicleIds?: string[]; policy: Partial<FuelPolicy> }) {
    assertCan(user, 'fleet.write');
    const { caps, branches, vehicles, vis } = await this.load(user);
    // الحقول غير المذكورة تبقى من سياسة كل مركبة (مثل «غيّر الحد إلى ١٥٠ لتر أسبوعيًا» دون ذكر نوع الوقود)
    const given = Object.fromEntries(Object.entries({ fuelType: req.policy?.fuelType, value: req.policy?.value == null ? undefined : Number(req.policy.value), unit: req.policy?.unit, period: req.policy?.period }).filter(([, x]) => x !== undefined && x !== null && x !== '')) as Partial<FuelPolicy>;
    const pol = given;
    const settingErrors: string[] = [];
    if (!Object.keys(given).length) settingErrors.push('حدد الحد الجديد');
    if (given.value !== undefined && !(given.value > 0)) settingErrors.push('قيمة الحد يجب أن تكون أكبر من صفر');
    if (given.fuelType && !caps.fuelTypes.some((f) => f.code === given.fuelType)) settingErrors.push('نوع الوقود غير مدعوم');
    if (given.unit && !caps.units.some((f) => f.code === given.unit)) settingErrors.push('وحدة الحد غير مدعومة');
    if (given.period && !caps.periods.some((f) => f.code === given.period)) settingErrors.push('دورية الحد غير مدعومة');
    let targets: Vehicle[] = [];
    let branch: Branch | undefined;
    if (req.branchId) {
      branch = branches.find((b) => b.id === req.branchId);
      if (!branch || !vis.includes(branch.id)) throw new AppError(404, 'branch_not_found', 'الفرع غير موجود ضمن فروعك');
      assertCan(user, 'fleet.write', branch.id);
      targets = vehicles.filter((v) => v.branchId === branch!.id);
    }
    if (req.vehicleIds?.length) {
      for (const id of req.vehicleIds) {
        const v = vehicles.find((x) => x.id === id);
        // لا نكشف وجود مركبة خارج نطاق المستخدم
        if (!v || !vis.includes(v.branchId)) throw new AppError(404, 'vehicle_not_found', 'مركبة غير موجودة ضمن فروعك');
        if (!targets.some((t) => t.id === v.id)) targets.push(v);
      }
    }
    if (!targets.length) throw new AppError(422, 'nothing_selected', branch ? `لا توجد مركبات في ${branch.name}` : 'حدد الفرع أو المركبات');
    const rows: Row[] = targets.map((v) => {
      const b = branches.find((x) => x.id === v.branchId)!;
      const row: Row = { vehicleId: v.id, plate: v.plateDisplay, branchId: b.id, branchName: b.name, current: v.policy, currentText: v.policy ? describePolicy(v.policy, caps) : 'بدون سياسة', next: null, nextText: '', status: 'ok', errors: [] };
      if (!can(user, 'fleet.write', b.id)) { row.status = 'error'; row.errors.push(`لا تملك صلاحية تعديل ${b.name}`); return row; }
      if (settingErrors.length) { row.status = 'error'; row.errors.push(...settingErrors); return row; }
      const merged = { ...(v.policy ?? {}), ...given } as Partial<FuelPolicy>;
      const errs = validatePolicy(merged, caps);
      if (errs.length) { row.status = 'error'; row.errors.push(...(v.policy ? errs : ['المركبة بلا سياسة؛ حدد نوع الوقود والحد والوحدة والدورية'])); return row; }
      const next = merged as FuelPolicy;
      row.next = next; row.nextText = describePolicy(next, caps);
      const max = b.maxLimits?.[next.unit]?.[next.period];
      if (max !== undefined && next.value > max) { row.status = 'error'; row.errors.push(`يتجاوز الحد الأعلى المعتمد في ${b.name}: ${arabicDigits(max)} ${label(caps, 'units', next.unit)} ${label(caps, 'periods', next.period)}`); }
      else if (samePolicy(v.policy, next)) row.status = 'unchanged';
      return row;
    });
    return this.savePreview(user, 'limits', rows, { policy: pol, branchId: branch?.id ?? null }, settingErrors);
  }

  /** «انقل هذي الخمس مركبات إلى فرع جدة» — يتحقق من صلاحية المصدر والوجهة ويعرض أثر النقل على السياسات */
  async previewMove(user: PortalUser, req: { vehicleIds: string[]; targetBranchId: string; onConflict?: 'cap' | 'skip' }) {
    assertCan(user, 'fleet.write');
    const { caps, branches, vehicles, vis } = await this.load(user);
    const target = branches.find((b) => b.id === req.targetBranchId);
    if (!target || !vis.includes(target.id)) throw new AppError(404, 'branch_not_found', 'فرع الوجهة غير موجود ضمن فروعك');
    if (!can(user, 'fleet.write', target.id)) throw new AppError(403, 'forbidden', `لا تملك صلاحية على ${target.name} (فرع الوجهة)`);
    if (!req.vehicleIds?.length) throw new AppError(422, 'nothing_selected', 'حدد المركبات المراد نقلها');
    const rows: Row[] = [];
    for (const id of req.vehicleIds) {
      const v = vehicles.find((x) => x.id === id);
      if (!v || !vis.includes(v.branchId)) throw new AppError(404, 'vehicle_not_found', 'مركبة غير موجودة ضمن فروعك');
      const b = branches.find((x) => x.id === v.branchId)!;
      const row: Row = {
        vehicleId: v.id, plate: v.plateDisplay, branchId: b.id, branchName: b.name, targetBranchId: target.id, targetBranchName: target.name,
        current: v.policy, currentText: v.policy ? describePolicy(v.policy, caps) : 'بدون سياسة', next: v.policy, nextText: v.policy ? describePolicy(v.policy, caps) : 'بدون سياسة', status: 'ok', errors: [],
      };
      if (!can(user, 'fleet.write', b.id)) { row.status = 'error'; row.errors.push(`لا تملك صلاحية على ${b.name} (فرع المصدر)`); rows.push(row); continue; }
      if (b.id === target.id) { row.status = 'unchanged'; row.note = 'المركبة في هذا الفرع أصلًا'; rows.push(row); continue; }
      const max = v.policy ? target.maxLimits?.[v.policy.unit]?.[v.policy.period] : undefined;
      if (v.policy && max !== undefined && v.policy.value > max) {
        if (req.onConflict === 'cap') {
          row.next = { ...v.policy, value: max }; row.nextText = describePolicy(row.next, caps);
          row.note = `يُخفض الحد إلى الأعلى المعتمد في ${target.name}`;
        } else if (req.onConflict === 'skip') { row.status = 'unchanged'; row.note = 'استُبعدت: سياستها تتجاوز حد فرع الوجهة'; }
        else { row.status = 'conflict'; row.errors.push(`سياستها (${row.currentText}) تتجاوز الحد الأعلى في ${target.name}: ${arabicDigits(max)} ${label(caps, 'units', v.policy.unit)} ${label(caps, 'periods', v.policy.period)}`); }
      } else row.note = 'السياسة الحالية تبقى كما هي';
      rows.push(row);
    }
    return this.savePreview(user, 'move', rows, { targetBranchId: target.id, onConflict: req.onConflict ?? null }, []);
  }

  private savePreview(user: PortalUser, kind: 'limits' | 'move', rows: Row[], settings: any, settingErrors: string[]) {
    const accepted = rows.filter((r) => r.status === 'ok');
    const hash = hashOf({ kind, settings, accepted: accepted.map((r) => [r.vehicleId, r.next, r.targetBranchId ?? null, r.current]) });
    const id = newId('pv_'), now = Date.now();
    this.ctx.db.prepare('INSERT INTO previews(id,account_id,user_id,kind,hash,payload,status,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, user.accountId, user.id, 'ops_' + kind, hash, j.str({ settings, rows }), 'open', now, now + this.ctx.cfg.previewTtlMinutes * 60_000);
    return {
      previewId: id, hash, kind, rows, settingErrors,
      counts: { total: rows.length, accepted: accepted.length, unchanged: rows.filter((r) => r.status === 'unchanged').length, errors: rows.filter((r) => r.status === 'error').length, conflicts: rows.filter((r) => r.status === 'conflict').length },
      expiresAt: now + this.ctx.cfg.previewTtlMinutes * 60_000,
    };
  }

  /**
   * الاعتماد: مربوط بمعرّف المعاينة وبصمتها. كل مركبة بمفتاح مستقل، فإعادة الاعتماد بعد انقطاع
   * تكمل المتعثر فقط ولا تكرر الناجح. عند غموض النتيجة نسأل النظام عن العملية الأصلية.
   */
  async commit(user: PortalUser, previewId: string, hash: string) {
    const pv = this.ctx.db.prepare('SELECT * FROM previews WHERE id=?').get(previewId) as any;
    if (!pv || pv.account_id !== user.accountId || pv.user_id !== user.id || !String(pv.kind).startsWith('ops_')) throw new AppError(404, 'preview_not_found', 'لم نجد المعاينة');
    if (pv.hash !== hash) throw new AppError(409, 'stale_preview', 'تغيّرت المعاينة، راجعها واعتمد من جديد');
    const existing = this.ctx.db.prepare('SELECT * FROM fleet_ops WHERE id=?').get(previewId) as any;
    if (!existing && Date.now() > pv.expires_at) throw new AppError(410, 'preview_expired', 'انتهت صلاحية المعاينة، أعد المعاينة');
    const kind = String(pv.kind).slice(4) as 'limits' | 'move';
    const payload = j.parse<{ settings: any; rows: Row[] }>(pv.payload);
    const prior: Record<string, any> = existing ? j.parse(existing.results) : {};
    const now = Date.now();
    if (!existing) this.ctx.db.prepare('INSERT INTO fleet_ops(id,account_id,user_id,kind,preview_hash,status,results,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(previewId, user.accountId, user.id, kind, hash, 'running', '{}', now, now);
    const f = this.ctx.int.fleet;
    const results: Record<string, any> = { ...prior };
    for (const r of payload.rows.filter((x) => x.status === 'ok')) {
      if (results[r.vehicleId]?.status === 'done') continue;
      // إعادة فحص الصلاحية وقت التنفيذ
      const v = await f.getVehicle(user.accountId, r.vehicleId);
      if (!v || !can(user, 'fleet.write', v.branchId) || (r.targetBranchId && !can(user, 'fleet.write', r.targetBranchId))) {
        results[r.vehicleId] = { status: 'failed', error: 'تغيّرت صلاحياتك على هذه المركبة' }; continue;
      }
      const key = `ops:${previewId}:${r.vehicleId}:${kind}`;
      try {
        const out = await once(this.ctx, key, 'fleet_ops', hashOf([r.vehicleId, r.next, r.targetBranchId ?? null]), async () => {
          const res = kind === 'limits'
            ? await f.setFuelPolicy(user.accountId, r.vehicleId, r.next!, key)
            : await f.moveVehicle(user.accountId, r.vehicleId, r.targetBranchId!, { policy: samePolicy(r.next, r.current) ? null : r.next }, key);
          return { branchId: res.branchId, policy: res.policy };
        }, async () => (await f.getOperation(key))?.result ?? null);
        results[r.vehicleId] = { status: 'done', branchId: out.branchId, policy: out.policy };
      } catch (e: any) {
        const msg = e instanceof BusinessRuleError ? e.message : e instanceof AmbiguousOutcomeError ? 'لم تتأكد النتيجة، أعد المحاولة' : 'تعذر الاتصال بالنظام، أعد المحاولة';
        results[r.vehicleId] = { status: 'failed', error: msg, retryable: !(e instanceof BusinessRuleError) };
      }
    }
    const failed = Object.values(results).filter((x: any) => x.status === 'failed').length;
    const done = Object.values(results).filter((x: any) => x.status === 'done').length;
    this.ctx.db.prepare('UPDATE fleet_ops SET status=?, results=?, updated_at=? WHERE id=?').run(failed ? 'completed_with_errors' : 'completed', j.str(results), Date.now(), previewId);
    this.ctx.db.prepare("UPDATE previews SET status='committed' WHERE id=?").run(previewId);
    audit(this.ctx, { opRef: previewId, actor: user.id, accountId: user.accountId, action: kind === 'limits' ? 'fuel_limits_changed' : 'vehicles_moved', status: failed ? 'partial' : 'ok', durationMs: Date.now() - now, summary: kind === 'limits' ? { policy: payload.settings.policy, vehicles: done, failed } : { targetBranchId: payload.settings.targetBranchId, vehicles: done, failed } });
    return {
      opId: previewId, kind, status: failed ? 'completed_with_errors' : 'completed', saved: done, failed,
      rows: payload.rows.filter((x) => x.status === 'ok').map((r) => ({ vehicleId: r.vehicleId, plate: r.plate, ...results[r.vehicleId] })),
    };
  }

  /** «ليش المركبة ما قدرت تعبي؟» — من سجل العملية المتاح للحساب المصرّح فقط */
  async explainRefuel(user: PortalUser, vehicleId: string) {
    const f = this.ctx.int.fleet;
    const v = await f.getVehicle(user.accountId, vehicleId);
    if (!v || !can(user, 'fleet.view', v.branchId)) throw new AppError(404, 'vehicle_not_found', 'مركبة غير موجودة ضمن فروعك');
    const caps = await f.getCapabilities(user.accountId);
    const txs = await f.listFuelTransactions(user.accountId, v.id, 10);
    const last = txs.find((t) => t.status === 'declined');
    const canFix = can(user, 'fleet.write', v.branchId);
    const fuel = (c: string) => label(caps, 'fuelTypes', c);
    const when = (t: number) => new Date(t).toLocaleString('ar-SA', { timeZone: 'Asia/Riyadh', weekday: 'long', hour: '2-digit', minute: '2-digit' });
    if (!last) {
      return {
        vehicleId: v.id, plate: v.plateDisplay, found: false,
        reason: v.status !== 'active' ? 'المركبة غير مفعّلة حاليًا.' : 'لا توجد عملية تعبئة مرفوضة في السجل الحالي لهذه المركبة.',
        nextStep: 'إذا تكرر التعذر، شارك مرجع المركبة مع الدعم مع وقت المحاولة واسم المحطة.',
        actions: v.status !== 'active' && canFix ? ['activate'] : ['support'],
      };
    }
    const base = { vehicleId: v.id, plate: v.plateDisplay, found: true, at: last.at, atText: when(last.at), station: last.station, txRef: last.id };
    switch (last.reason) {
      case 'limit_reached': {
        const u = last.usage!;
        return { ...base, reason: `بلغت المركبة حدها ${label(caps, 'periods', u.period)}: استهلكت ${arabicDigits(u.used)} من ${arabicDigits(u.limit)} ${label(caps, 'units', u.unit)}، وطُلب ${arabicDigits(last.requested.value)} ${label(caps, 'units', last.requested.unit)} إضافية.`, nextStep: canFix ? 'تقدر ترفع حد المركبة أو تنتظر بداية الدورية الجديدة.' : 'اطلب من مدير الفرع رفع الحد، أو انتظر بداية الدورية الجديدة.', actions: canFix ? ['change_limits'] : [] };
      }
      case 'fuel_type_mismatch':
        return { ...base, reason: `نوع الوقود المطلوب (${fuel(last.fuelType)}) لا يطابق سياسة المركبة (${v.policy ? fuel(v.policy.fuelType) : 'بدون سياسة'}).`, nextStep: canFix ? 'إذا كانت المركبة تستخدم هذا النوع فعلًا، عدّل سياستها.' : 'تأكد من نوع الوقود مع السائق أو مدير الفرع.', actions: canFix ? ['change_limits'] : [] };
      case 'vehicle_inactive':
        return { ...base, reason: 'المركبة موقوفة في النظام وقت المحاولة.', nextStep: canFix ? 'فعّل المركبة من البوابة بعد التأكد من سبب الإيقاف.' : 'تواصل مع مدير الفرع لتفعيل المركبة.', actions: canFix ? ['activate'] : [] };
      case 'no_policy':
        return { ...base, reason: 'لا توجد سياسة وقود معتمدة للمركبة.', nextStep: 'حدد سياسة الوقود للمركبة.', actions: canFix ? ['change_limits'] : [] };
      default:
        return { ...base, reason: 'رُفضت العملية والسبب غير متاح في السجل.', nextStep: `شارك مرجع العملية ${last.id} مع الدعم ليراجعها.`, actions: ['support'] };
    }
  }
}
