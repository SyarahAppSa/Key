import { j } from '../db.js';
import { newId, hashOf } from '../util/ids.js';
import { foldArabic, latinDigits, arabicDigits } from '../util/arabic.js';
import { parsePlate } from '../domain/plate.js';
import { normalizeSaudiMobile } from '../domain/validators.js';
import { validatePolicy, describePolicy, samePolicy, label, type FuelPolicy, type FuelCapabilities } from '../domain/policy.js';
import { AmbiguousOutcomeError, BusinessRuleError, type Branch, type PortalUser } from '../integrations/ports.js';
import { AppError, type Ctx } from './context.js';
import { can } from './authz.js';
import { audit } from './audit.js';
import { track } from './metrics.js';
import type { JourneyService } from './journey.js';

export type PolicyInput = Partial<FuelPolicy>;
export type Exception = { type: 'branch'; branch: string; policy: PolicyInput } | { type: 'vehicle'; plate: string; policy: PolicyInput };
export type VehicleInput = { rowNo?: number; plate: string; branch?: string; policy?: PolicyInput };
export type VehiclePreviewRequest = {
  origin: 'form' | 'excel'; draftId?: string; excelUploadId?: string; items?: VehicleInput[];
  defaultPolicy?: PolicyInput; exceptions?: Exception[]; conflictResolution?: 'exception' | 'file';
  corrections?: Record<string, Partial<VehicleInput>>;
};
type RowStatus = 'ok' | 'error' | 'duplicate_file' | 'duplicate_account' | 'conflict';
export type PreviewItem = {
  rowNo: number; plateInput: string; plateKey?: string; plateDisplay?: string; branchId?: string; branchName?: string;
  policy?: FuelPolicy; policyText?: string; policySource?: string; status: RowStatus; errors: string[]; warnings: string[];
  conflict?: { file: string; exception: string };
};

const EMPTY = (p?: PolicyInput) => !p || [p.fuelType, p.value, p.unit, p.period].every((x) => x === undefined || x === null || (x as any) === '');

/** تحويل نص خلية (عربي/لاتيني) إلى رمز نوع وقود/وحدة/دورية وفق إمكانات النظام */
export function codeFromText(caps: FuelCapabilities, kind: 'fuelTypes' | 'units' | 'periods', raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const t = foldArabic(latinDigits(String(raw))).replace(/[ًٌٍ]/g, '').trim();
  const list = caps[kind] as { code: string; label: string; aliases?: string[] }[];
  const syn: Record<string, string> = { لتر: 'liter', ليتر: 'liter', liter: 'liter', l: 'liter', ريال: 'sar', sar: 'sar', يومي: 'daily', يوميا: 'daily', daily: 'daily', اسبوعي: 'weekly', اسبوعيا: 'weekly', weekly: 'weekly', شهري: 'monthly', شهريا: 'monthly', monthly: 'monthly' };
  for (const x of list) {
    if (x.code.toLowerCase() === t || foldArabic(latinDigits(x.label)) === t) return x.code;
    if (x.aliases?.some((a) => foldArabic(a) === t) && !(kind === 'fuelTypes' && t === 'بنزين')) return x.code;
  }
  return syn[t] && list.some((x) => x.code === syn[t]) ? syn[t] : '__invalid__:' + String(raw).slice(0, 30);
}
function normalizePolicy(caps: FuelCapabilities, p?: PolicyInput): PolicyInput | undefined {
  if (!p) return undefined;
  const conv = (k: 'fuelTypes' | 'units' | 'periods', v: any) => (v && caps[k].some((x: any) => x.code === v) ? v : codeFromText(caps, k, v));
  const value = p.value === undefined || p.value === null || (p.value as any) === '' ? undefined : Number(latinDigits(String(p.value)).replace(/[^\d.]/g, '') || NaN);
  return { fuelType: conv('fuelTypes', p.fuelType), unit: conv('units', p.unit), period: conv('periods', p.period), value };
}
function policyErrors(caps: FuelCapabilities, p: PolicyInput): string[] {
  const bad = (['fuelType', 'unit', 'period'] as const).filter((k) => String(p[k] ?? '').startsWith('__invalid__'));
  const names = { fuelType: 'نوع الوقود', unit: 'وحدة الحد', period: 'دورية الحد' };
  if (bad.length) return bad.map((k) => `${names[k]} «${String(p[k]).slice(12)}» غير مدعوم. المتاح: ${(caps[k === 'fuelType' ? 'fuelTypes' : k === 'unit' ? 'units' : 'periods'] as any[]).map((x) => x.label).join('، ')}`);
  return validatePolicy(p, caps);
}

export class FleetService {
  /** يُستدعى بعد حفظ أول مركبة لطلب تسجيل (مثلًا لاحتساب مكافأة الدعوة) */
  onFirstVehicle?: (draftId: string) => void;
  constructor(private ctx: Ctx, private journey: JourneyService) {}

  /** عند بدء الخادم: دفعات انقطعت بإعادة التشغيل تصبح قابلة لإعادة المحاولة (الخطوات الناجحة محفوظة ولا تُكرر) */
  recoverInterrupted() {
    const db = this.ctx.db;
    const stuck = db.prepare("SELECT id FROM batches WHERE status='running'").all() as any[];
    for (const b of stuck) {
      db.prepare("UPDATE batch_rows SET status=CASE WHEN steps LIKE '%\"vehicle\"%' OR steps LIKE '%\"driver\"%' THEN 'partial' ELSE 'failed' END, error='انقطع التنفيذ، أعد المحاولة' WHERE batch_id=? AND status='queued'").run(b.id);
      db.prepare("UPDATE batches SET status='completed_with_errors', finished_at=? WHERE id=?").run(Date.now(), b.id);
    }
    return stuck.length;
  }

  async capabilities(accountId: string) { return this.ctx.int.fleet.getCapabilities(accountId); }

  private resolveBranch(branches: Branch[], ref?: string): Branch | undefined {
    if (!ref) return branches.length === 1 ? branches[0] : undefined;
    const r = foldArabic(String(ref)).toUpperCase();
    return branches.find((b) => b.id === ref || b.code.toUpperCase() === r || foldArabic(b.name) === foldArabic(String(ref)) || foldArabic(b.name).replace(/^فرع /, '') === foldArabic(String(ref)).replace(/^فرع /, ''));
  }

  async previewVehicles(user: PortalUser, req: VehiclePreviewRequest) {
    const f = this.ctx.int.fleet;
    const caps = await f.getCapabilities(user.accountId);
    const branches = await f.listBranches(user.accountId);
    let items: VehicleInput[] = [];
    let fileHash: string | null = null;
    if (req.origin === 'excel') {
      const up = this.ctx.db.prepare('SELECT * FROM uploads_excel WHERE id=? AND account_id=? AND user_id=? AND kind=?').get(req.excelUploadId ?? '', user.accountId, user.id, 'vehicles') as any;
      if (!up) throw new AppError(404, 'upload_not_found', 'لم نجد الملف المرفوع');
      fileHash = up.sha256;
      items = j.parse<any[]>(up.rows).map((r) => ({ rowNo: r.rowNo, plate: r.plate, branch: r.branch, policy: EMPTY(r.policy) ? undefined : r.policy }));
    } else items = (req.items ?? []).map((x, i) => ({ ...x, rowNo: x.rowNo ?? i + 1 }));
    if (!items.length) throw new AppError(422, 'empty', 'لا توجد مركبات في الطلب');
    if (items.length > this.ctx.cfg.upload.maxExcelRows) throw new AppError(422, 'too_many_rows', `الحد الأقصى ${this.ctx.cfg.upload.maxExcelRows} صف`);
    for (const it of items) { const c = req.corrections?.[String(it.rowNo)]; if (c) Object.assign(it, c, { policy: c.policy !== undefined ? c.policy : it.policy }); }

    const defaultPolicy = normalizePolicy(caps, req.defaultPolicy);
    const exceptions = (req.exceptions ?? []).map((e) => ({ ...e, policy: normalizePolicy(caps, e.policy)! }));
    const settingErrors: string[] = [];
    if (defaultPolicy && !EMPTY(defaultPolicy)) settingErrors.push(...policyErrors(caps, defaultPolicy).map((e) => 'سياسة الدفعة: ' + e));
    for (const e of exceptions) {
      if (e.type === 'branch') {
        const b = this.resolveBranch(branches, e.branch);
        if (!b) settingErrors.push(`الاستثناء: الفرع «${e.branch}» غير موجود في حسابك`);
        else if (!can(user, 'fleet.write', b.id)) settingErrors.push(`الاستثناء: لا تملك صلاحية على ${b.name}`);
        else (e as any).branchId = b.id;
      } else {
        const p = parsePlate(e.plate);
        if (!p.ok) settingErrors.push(`الاستثناء: ${p.error}`); else (e as any).plateKey = p.plate.key;
      }
      settingErrors.push(...policyErrors(caps, e.policy).map((x) => 'الاستثناء: ' + x));
    }

    const seen = new Map<string, number>();
    const out: PreviewItem[] = [];
    for (const it of items) {
      const row: PreviewItem = { rowNo: it.rowNo!, plateInput: String(it.plate ?? ''), status: 'ok', errors: [], warnings: [] };
      const p = parsePlate(it.plate);
      if (!p.ok) row.errors.push(p.error);
      else {
        row.plateKey = p.plate.key; row.plateDisplay = p.plate.display;
        if (seen.has(p.plate.key)) { row.status = 'duplicate_file'; row.errors.push(`مكررة داخل الملف مع الصف ${arabicDigits(seen.get(p.plate.key)!)}`); }
        else {
          seen.set(p.plate.key, row.rowNo);
          if (await f.findVehicleByPlate(user.accountId, p.plate.key)) { row.status = 'duplicate_account'; row.errors.push('اللوحة مكررة داخل حسابك'); }
        }
      }
      const b = this.resolveBranch(branches, it.branch);
      if (!b) row.errors.push(it.branch ? `رمز الفرع «${it.branch}» غير موجود في حسابك` : 'حدد الفرع');
      else if (!can(user, 'fleet.write', b.id)) row.errors.push(`لا تملك صلاحية إضافة مركبات في ${b.name}`);
      else { row.branchId = b.id; row.branchName = b.name; }
      // السياسة النهائية: استثناء مركبة > استثناء فرع > قيم الصف > سياسة الدفعة
      const vEx = exceptions.find((e) => e.type === 'vehicle' && (e as any).plateKey === row.plateKey);
      const bEx = exceptions.find((e) => e.type === 'branch' && (e as any).branchId && (e as any).branchId === row.branchId);
      const rowPol = normalizePolicy(caps, it.policy);
      const ex = vEx ?? bEx;
      let pol: PolicyInput | undefined;
      if (ex && rowPol && !EMPTY(rowPol) && !samePolicy(ex.policy as FuelPolicy, rowPol as FuelPolicy) && req.origin === 'excel') {
        if (req.conflictResolution === 'file') { pol = rowPol; row.policySource = 'قيمة الملف'; }
        else if (req.conflictResolution === 'exception') { pol = ex.policy; row.policySource = ex === vEx ? 'استثناء المركبة' : 'استثناء الفرع'; }
        else {
          row.status = row.status === 'ok' ? 'conflict' : row.status;
          row.conflict = { file: safeDescribe(rowPol, caps), exception: safeDescribe(ex.policy, caps) };
          row.errors.push('تعارض بين قيمة الملف والاستثناء');
        }
      } else if (ex) { pol = ex.policy; row.policySource = ex === vEx ? 'استثناء المركبة' : 'استثناء الفرع'; }
      else if (rowPol && !EMPTY(rowPol)) { pol = rowPol; row.policySource = req.origin === 'excel' ? 'قيمة الملف' : 'السياسة المحددة'; }
      else if (defaultPolicy && !EMPTY(defaultPolicy)) { pol = defaultPolicy; row.policySource = 'سياسة الدفعة'; }
      if (pol) {
        const errs = policyErrors(caps, pol);
        if (errs.length) row.errors.push(...errs);
        else {
          row.policy = pol as FuelPolicy;
          row.policyText = describePolicy(row.policy, caps);
          const max = b?.maxLimits?.[row.policy.unit]?.[row.policy.period];
          if (max !== undefined && row.policy.value > max) row.errors.push(`يتجاوز الحد الأعلى المعتمد في ${b!.name}: ${max} ${label(caps, 'units', row.policy.unit)} ${label(caps, 'periods', row.policy.period)}`);
        }
      } else if (!row.conflict) row.errors.push('حدد سياسة الوقود (النوع والحد والوحدة والدورية)');
      if (row.errors.length && row.status === 'ok') row.status = 'error';
      out.push(row);
    }
    const accepted = settingErrors.length ? [] : out.filter((r) => r.status === 'ok');
    const counts = {
      total: out.length, accepted: accepted.length,
      duplicates: out.filter((r) => r.status === 'duplicate_file' || r.status === 'duplicate_account').length,
      needsFix: out.filter((r) => r.status === 'error').length, conflicts: out.filter((r) => r.status === 'conflict').length,
    };
    const settings = { defaultPolicy, exceptions, conflictResolution: req.conflictResolution ?? null };
    const payload = { origin: req.origin, draftId: req.draftId ?? null, fileHash, settings, items: out, acceptedRows: accepted.map((r) => r.rowNo) };
    const hash = hashOf({ fileHash, settings, accepted: accepted.map((r) => [r.rowNo, r.plateKey, r.branchId, r.policy]) });
    const id = newId('pv_');
    const now = Date.now();
    this.ctx.db.prepare('INSERT INTO previews(id,account_id,user_id,kind,hash,payload,status,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, user.accountId, user.id, 'vehicles', hash, j.str(payload), 'open', now, now + this.ctx.cfg.previewTtlMinutes * 60_000);
    if (req.draftId) { const d = this.journey.load(req.draftId); if (d?.account?.outcome === 'created' && d.account.accountId === user.accountId) track(this.ctx, d.id, 'first_vehicle_preview'); }
    return { previewId: id, hash, counts, settingErrors, summary: summarize(accepted, caps), items: out, expiresAt: now + this.ctx.cfg.previewTtlMinutes * 60_000 };
  }

  async previewDrivers(user: PortalUser, req: { origin: 'form' | 'excel'; excelUploadId?: string; items?: { rowNo?: number; name: string; phone: string; vehicle: string }[]; replaceRows?: number[] }) {
    const f = this.ctx.int.fleet;
    const caps = await f.getCapabilities(user.accountId);
    let items = req.items ?? [];
    let fileHash: string | null = null;
    if (req.origin === 'excel') {
      const up = this.ctx.db.prepare('SELECT * FROM uploads_excel WHERE id=? AND account_id=? AND user_id=? AND kind=?').get(req.excelUploadId ?? '', user.accountId, user.id, 'drivers') as any;
      if (!up) throw new AppError(404, 'upload_not_found', 'لم نجد الملف المرفوع');
      fileHash = up.sha256; items = j.parse(up.rows);
    }
    if (!items.length) throw new AppError(422, 'empty', 'لا يوجد سائقون في الطلب');
    const branches = await f.listBranches(user.accountId);
    const seenPhone = new Map<string, number>();
    const out: any[] = [];
    for (const [i, it] of items.entries()) {
      const row: any = { rowNo: it.rowNo ?? i + 1, name: String(it.name ?? '').trim(), status: 'ok', errors: [], warnings: [] };
      if (row.name.length < 3 || row.name.length > 80) row.errors.push('اسم السائق مطلوب');
      const phone = normalizeSaudiMobile(it.phone);
      if (!phone) row.errors.push('رقم الجوال غير صحيح (يبدأ بـ05)');
      else {
        row.phone = phone; row.phoneMasked = phone.slice(0, 6) + '****' + phone.slice(-3);
        const existing = await f.findDriverByPhone(user.accountId, phone);
        if (existing) { row.driverId = existing.id; row.warnings.push(`سائق مسجّل مسبقًا (${existing.name})`); row.inviteStatus = existing.inviteStatus; }
      }
      const p = parsePlate(it.vehicle);
      const v = p.ok ? await f.findVehicleByPlate(user.accountId, p.plate.key) : null;
      // لا نكشف وجود اللوحة في حسابات أخرى
      if (!v) row.errors.push('المركبة غير موجودة في حسابك');
      else if (!can(user, 'drivers.write', v.branchId)) row.errors.push('لا تملك صلاحية على فرع هذه المركبة');
      else {
        row.vehicleId = v.id; row.plateDisplay = v.plateDisplay; row.branchName = branches.find((b) => b.id === v.branchId)?.name;
        const current = await f.vehicleDrivers(user.accountId, v.id);
        const others = current.filter((d) => d.phone !== phone);
        if (current.some((d) => d.phone === phone)) { row.status = 'already_linked'; row.warnings.push('السائق مرتبط بهذه المركبة مسبقًا'); }
        else if (others.length >= caps.maxDriversPerVehicle) {
          if (req.replaceRows?.includes(row.rowNo)) { row.replace = true; row.warnings.push(`سيُفك ربط ${others.map((d) => d.name).join('، ')} ويُربط السائق الجديد`); }
          else { row.status = 'conflict'; row.conflict = { currentDriver: others.map((d) => d.name).join('، '), options: ['replace', 'skip'] }; row.errors.push(`المركبة مرتبطة بالسائق ${others.map((d) => d.name).join('، ')}`); }
        }
      }
      if (phone && row.vehicleId) {
        const k = phone + row.vehicleId;
        if (seenPhone.has(k)) { row.status = 'duplicate_file'; row.errors.push(`مكرر مع الصف ${seenPhone.get(k)}`); } else seenPhone.set(k, row.rowNo);
      }
      if (row.errors.length && row.status === 'ok') row.status = 'error';
      out.push(row);
    }
    const accepted = out.filter((r) => r.status === 'ok');
    const id = newId('pv_'), now = Date.now();
    const hash = hashOf({ fileHash, accepted: accepted.map((r) => [r.rowNo, r.phone, r.vehicleId, !!r.replace, r.name]) });
    this.ctx.db.prepare('INSERT INTO previews(id,account_id,user_id,kind,hash,payload,status,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, user.accountId, user.id, 'drivers', hash, j.str({ origin: req.origin, fileHash, items: out, acceptedRows: accepted.map((r) => r.rowNo) }), 'open', now, now + this.ctx.cfg.previewTtlMinutes * 60_000);
    return {
      previewId: id, hash, items: out,
      counts: { total: out.length, accepted: accepted.length, conflicts: out.filter((r) => r.status === 'conflict').length, needsFix: out.filter((r) => r.status === 'error' || r.status === 'duplicate_file').length, alreadyLinked: out.filter((r) => r.status === 'already_linked').length },
    };
  }

  /** الاعتماد مرتبط بمعرّف المعاينة وبصمتها؛ إعادة الاعتماد تعيد الدفعة نفسها */
  async commit(user: PortalUser, previewId: string, hash: string) {
    const pv = this.ctx.db.prepare('SELECT * FROM previews WHERE id=?').get(previewId) as any;
    if (!pv || pv.account_id !== user.accountId || pv.user_id !== user.id) throw new AppError(404, 'preview_not_found', 'لم نجد المعاينة');
    if (pv.hash !== hash) throw new AppError(409, 'stale_preview', 'تغيّرت المعاينة، راجعها واعتمد من جديد');
    if (pv.batch_id) return { batchId: pv.batch_id, replay: true };
    if (Date.now() > pv.expires_at) throw new AppError(410, 'preview_expired', 'انتهت صلاحية المعاينة، أعد المعاينة');
    const payload = j.parse<any>(pv.payload);
    const rows = payload.items.filter((r: any) => payload.acceptedRows.includes(r.rowNo));
    if (!rows.length) throw new AppError(422, 'nothing_to_commit', 'لا توجد صفوف صالحة للاعتماد');
    // إعادة فحص الصلاحية وقت التنفيذ
    for (const r of rows) {
      const branchId = pv.kind === 'vehicles' ? r.branchId : (await this.ctx.int.fleet.getVehicle(user.accountId, r.vehicleId))?.branchId;
      if (!branchId || !can(user, pv.kind === 'vehicles' ? 'fleet.write' : 'drivers.write', branchId)) throw new AppError(403, 'forbidden', 'تغيّرت صلاحياتك، أعد المعاينة');
    }
    const batchId = newId('b_');
    const db = this.ctx.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      const again = db.prepare('SELECT batch_id FROM previews WHERE id=?').get(previewId) as any;
      if (again.batch_id) { db.exec('ROLLBACK'); return { batchId: again.batch_id, replay: true }; }
      db.prepare('INSERT INTO batches(id,preview_id,account_id,user_id,kind,status,created_at) VALUES(?,?,?,?,?,?,?)').run(batchId, previewId, user.accountId, user.id, pv.kind, 'running', Date.now());
      for (const r of rows) db.prepare('INSERT INTO batch_rows(batch_id,row_no,item,status,steps) VALUES(?,?,?,?,?)').run(batchId, r.rowNo, j.str(r), 'queued', '{}');
      db.prepare("UPDATE previews SET status='committed', batch_id=? WHERE id=?").run(batchId, previewId);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    this.run(batchId, payload.draftId);
    return { batchId, replay: false };
  }

  private running = new Map<string, Promise<void>>();
  run(batchId: string, draftId?: string | null) {
    if (this.running.has(batchId)) return this.running.get(batchId)!;
    const p = this.process(batchId, draftId).finally(() => this.running.delete(batchId));
    this.running.set(batchId, p);
    return p;
  }
  waitFor(batchId: string) { return this.running.get(batchId) ?? Promise.resolve(); }

  private async step<T>(key: string, fn: () => Promise<T>): Promise<T> {
    try { return await fn(); }
    catch (e) {
      if (e instanceof AmbiguousOutcomeError) {
        const prior = await this.ctx.int.fleet.getOperation(key);
        if (prior) return prior.result as T;
      }
      throw e;
    }
  }

  private async process(batchId: string, draftId?: string | null) {
    const db = this.ctx.db, f = this.ctx.int.fleet;
    const b = db.prepare('SELECT * FROM batches WHERE id=?').get(batchId) as any;
    const t0 = Date.now();
    db.prepare("UPDATE batches SET status='running', finished_at=NULL WHERE id=?").run(batchId);
    const rows = db.prepare("SELECT * FROM batch_rows WHERE batch_id=? AND status IN ('queued','failed','partial') ORDER BY row_no").all(batchId) as any[];
    const changes: any[] = [];
    for (const r of rows) {
      const it = j.parse<any>(r.item);
      const steps = j.parse<any>(r.steps) ?? {};
      const setRow = (status: string, error: string | null, result?: any) =>
        db.prepare('UPDATE batch_rows SET status=?, error=?, steps=?, result=?, attempts=attempts+1 WHERE batch_id=? AND row_no=?').run(status, error, j.str(steps), result ? j.str(result) : null, batchId, r.row_no);
      try {
        if (b.kind === 'vehicles') {
          // ١) المركبة بحالة «بانتظار السياسة» ٢) السياسة ٣) التفعيل — كل خطوة بمفتاحها ولا تُكرر الناجحة
          if (!steps.vehicle?.id) {
            const v = await this.step(`veh:${batchId}:${r.row_no}`, () => f.createVehicle(b.account_id, { branchId: it.branchId, plateKey: it.plateKey, plateDisplay: it.plateDisplay }, `veh:${batchId}:${r.row_no}`));
            steps.vehicle = { id: v.id, status: 'done' };
          }
          if (steps.policy?.status !== 'done') {
            await this.step(`pol:${batchId}:${r.row_no}`, () => f.setFuelPolicy(b.account_id, steps.vehicle.id, it.policy, `pol:${batchId}:${r.row_no}`));
            steps.policy = { status: 'done' };
            changes.push({ vehicleId: steps.vehicle.id, policy: it.policy });
          }
          if (steps.activate?.status !== 'done') {
            await this.step(`act:${batchId}:${r.row_no}`, () => f.activateVehicle(b.account_id, steps.vehicle.id, `act:${batchId}:${r.row_no}`));
            steps.activate = { status: 'done' };
          }
          const v = await f.getVehicle(b.account_id, steps.vehicle.id);
          setRow('saved', null, { vehicleId: v!.id, vehicleStatus: v!.status, policy: v!.policy, plateDisplay: v!.plateDisplay });
        } else {
          if (!steps.driver?.id) {
            const d = it.driverId ? { id: it.driverId, inviteStatus: it.inviteStatus } : await this.step(`drv:${batchId}:${r.row_no}`, () => f.createDriver(b.account_id, { name: it.name, phone: it.phone }, `drv:${batchId}:${r.row_no}`));
            steps.driver = { id: d.id, inviteStatus: d.inviteStatus, status: 'done' };
          }
          if (steps.link?.status !== 'done') {
            const l = await this.step(`lnk:${batchId}:${r.row_no}`, () => f.linkDriver(b.account_id, steps.driver.id, it.vehicleId, { replaceExisting: !!it.replace }, `lnk:${batchId}:${r.row_no}`));
            steps.link = { status: 'done', replaced: l.replaced.length };
          }
          setRow('saved', null, { driverId: steps.driver.id, inviteStatus: steps.driver.inviteStatus, plateDisplay: it.plateDisplay, name: it.name, replaced: steps.link.replaced });
        }
      } catch (e: any) {
        const business = e instanceof BusinessRuleError;
        const partial = b.kind === 'vehicles' ? !!steps.vehicle?.id : !!steps.driver?.id;
        const msg = business ? e.message : 'تعذر الحفظ مؤقتًا، أعد المحاولة';
        // قاعدة عمل = يحتاج مراجعة؛ تعذر مؤقت = قابل لإعادة المحاولة
        setRow(business ? (partial ? 'partial_error' : 'error') : partial ? 'partial' : 'failed', msg, null);
        this.ctx.log.warn({ batchId, row: r.row_no, code: e?.code ?? e?.name }, 'batch row failed');
      }
    }
    const st = db.prepare('SELECT status, COUNT(*) c FROM batch_rows WHERE batch_id=? GROUP BY status').all(batchId) as any[];
    const by = Object.fromEntries(st.map((x) => [x.status, x.c]));
    const final = (by.saved ?? 0) === st.reduce((a, x) => a + x.c, 0) ? 'completed' : 'completed_with_errors';
    db.prepare('UPDATE batches SET status=?, finished_at=? WHERE id=?').run(final, Date.now(), batchId);
    audit(this.ctx, { actor: b.user_id, accountId: b.account_id, action: b.kind === 'vehicles' ? 'fleet.vehicles.commit' : 'fleet.drivers.commit', status: final, durationMs: Date.now() - t0, summary: { batchId, counts: by, fuelPolicyChanges: changes.length ? changes : undefined } });
    if (draftId && b.kind === 'vehicles') this.closeFirstVehicle(draftId, batchId, b.account_id);
  }

  private closeFirstVehicle(draftId: string, batchId: string, accountId: string) {
    const d = this.journey.load(draftId);
    if (!d || d.first_vehicle?.saved || d.account?.outcome !== 'created' || d.account.accountId !== accountId) return;
    const saved = this.ctx.db.prepare("SELECT result FROM batch_rows WHERE batch_id=? AND status='saved' ORDER BY row_no LIMIT 1").get(batchId) as any;
    if (!saved) { this.journey.save(d, { first_vehicle: { saved: false, batchId } }); return; }
    const r = j.parse<any>(saved.result);
    this.journey.save(d, { first_vehicle: { saved: true, batchId, vehicleId: r.vehicleId, plateDisplay: r.plateDisplay, vehicleStatus: r.vehicleStatus, policy: r.policy }, status: 'completed' });
    track(this.ctx, d.id, 'first_vehicle_saved');
    try { this.onFirstVehicle?.(d.id); } catch (e) { this.ctx.log.warn({ err: (e as Error).message }, 'first vehicle hook failed'); }
  }

  batch(user: PortalUser, batchId: string) {
    const b = this.ctx.db.prepare('SELECT * FROM batches WHERE id=?').get(batchId) as any;
    if (!b || b.account_id !== user.accountId || (b.user_id !== user.id && user.branchIds !== 'all')) throw new AppError(404, 'batch_not_found', 'لم نجد الدفعة');
    const rows = (this.ctx.db.prepare('SELECT row_no, item, status, steps, result, error, attempts FROM batch_rows WHERE batch_id=? ORDER BY row_no').all(batchId) as any[]).map((r) => {
      const it = j.parse<any>(r.item);
      return { rowNo: r.row_no, status: r.status, error: r.error, attempts: r.attempts, steps: j.parse(r.steps), result: j.parse(r.result), plateDisplay: it.plateDisplay, name: it.name, branchName: it.branchName, policyText: it.policyText };
    });
    const count = (s: string[]) => rows.filter((r) => s.includes(r.status)).length;
    return {
      id: b.id, kind: b.kind, status: b.status, rows,
      counts: { total: rows.length, saved: count(['saved']), retryable: count(['failed', 'partial']), needsReview: count(['error', 'partial_error']), pending: count(['queued']) },
    };
  }

  async retry(user: PortalUser, batchId: string) {
    const b = this.batch(user, batchId);
    if (b.status === 'running') throw new AppError(409, 'running', 'الدفعة قيد التنفيذ');
    const pv = this.ctx.db.prepare('SELECT p.payload FROM batches b JOIN previews p ON p.id=b.preview_id WHERE b.id=?').get(batchId) as any;
    if (!b.counts.retryable) throw new AppError(422, 'nothing_to_retry', 'لا توجد صفوف قابلة لإعادة المحاولة');
    this.ctx.db.prepare("UPDATE batches SET status='running' WHERE id=?").run(batchId);
    this.run(batchId, j.parse<any>(pv.payload).draftId);
    return { batchId };
  }
}

function safeDescribe(p: PolicyInput, caps: FuelCapabilities) {
  return p.fuelType && p.unit && p.period && typeof p.value === 'number' ? describePolicy(p as FuelPolicy, caps) : 'قيمة غير مكتملة';
}

/** ملخص مثل: «١٩ مركبة بحدّ ٦٠ لتر ديزل يوميًا، و٥ مركبات بفرع جدة بحدّ ٨٠ لتر يوميًا لكل مركبة» */
export function summarize(rows: PreviewItem[], caps: FuelCapabilities) {
  const groups = new Map<string, { n: number; branches: Set<string>; p: FuelPolicy }>();
  for (const r of rows) {
    if (!r.policy) continue;
    const k = JSON.stringify([r.policy.fuelType, r.policy.value, r.policy.unit, r.policy.period]);
    const g = groups.get(k) ?? { n: 0, branches: new Set(), p: r.policy };
    g.n++; if (r.branchName) g.branches.add(r.branchName);
    groups.set(k, g);
  }
  const per: Record<string, string> = { daily: 'يوميًا', weekly: 'أسبوعيًا', monthly: 'شهريًا' };
  const noun = (n: number) => (n === 1 ? 'مركبة واحدة' : n === 2 ? 'مركبتان' : n <= 10 ? `${arabicDigits(n)} مركبات` : `${arabicDigits(n)} مركبة`);
  const parts = [...groups.values()].map((g) => `${noun(g.n)}${g.branches.size === 1 && groups.size > 1 ? ` ب${[...g.branches][0]}` : ''} بحدّ ${arabicDigits(g.p.value)} ${label(caps, 'units', g.p.unit)} ${label(caps, 'fuelTypes', g.p.fuelType)} ${per[g.p.period]} لكل مركبة`);
  return { total: rows.length, text: parts.length ? `${parts.join('، و')}.` : '' };
}
