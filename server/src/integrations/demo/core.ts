/**
 * محاكاة تجريبية لخدمات سيارة آب الأساسية (التسجيل، الهوية، الأسطول).
 * بيانات اصطناعية بالكامل. تُستبدل بمحولات HTTP للخدمات الفعلية — راجع docs/INTEGRATIONS.md
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { foldArabic } from '../../util/arabic.js';
import { seedReporting } from './extras.js';
import { shortRef, newId } from '../../util/ids.js';
import type { FuelPolicy } from '../../domain/policy.js';
import {
  AmbiguousOutcomeError, BusinessRuleError, TransientError,
  type Branch, type Driver, type FleetPort, type IdentityPort, type PortalUser, type RegisterCompanyRequest,
  type RegisterCompanyResult, type RegistrationPort, type Vehicle, type CompanyRegistryRecord, type FuelTransaction,
} from '../ports.js';

type FaultMode = 'fail' | 'timeout_after_commit' | 'business';
export class Faults {
  private rules: { op: string; mode: FaultMode; remaining: number; match?: string }[] = [];
  inject(op: string, mode: FaultMode, times = 1, match?: string) { this.rules.push({ op, mode, remaining: times, match }); }
  clear() { this.rules = []; }
  list() { return this.rules.filter((r) => r.remaining > 0); }
  take(op: string, subject: string): FaultMode | null {
    const r = this.rules.find((x) => x.op === op && x.remaining > 0 && (!x.match || subject.includes(x.match)));
    if (!r) return null;
    r.remaining--;
    return r.mode;
  }
}

const CAPS = {
  fuelTypes: [
    { code: '91', label: 'بنزين ٩١', aliases: ['91', 'بنزين 91', 'اخضر', 'بنزين اخضر', 'بنزين'] },
    { code: '95', label: 'بنزين ٩٥', aliases: ['95', 'بنزين 95', 'ممتاز', 'احمر', 'بنزين احمر', 'بنزين'] },
    { code: 'diesel', label: 'ديزل', aliases: ['ديزل', 'سولار', 'diesel'] },
  ],
  units: [{ code: 'liter', label: 'لتر' }, { code: 'sar', label: 'ريال' }],
  periods: [{ code: 'daily', label: 'يومي' }, { code: 'weekly', label: 'أسبوعي' }, { code: 'monthly', label: 'شهري' }],
  limits: {
    liter: { daily: { min: 1, max: 500 }, weekly: { min: 1, max: 2500 }, monthly: { min: 1, max: 9000 } },
    sar: { daily: { min: 10, max: 1200 }, weekly: { min: 10, max: 6000 }, monthly: { min: 10, max: 22000 } },
  },
  sharedLimitSupported: false,
  maxDriversPerVehicle: 1,
  plateRules: 'حرف إلى ثلاثة أحرف من حروف اللوحات + رقم إلى أربعة أرقام؛ التكرار يُكشف بعد توحيد الحروف العربية/اللاتينية والأرقام',
};

/** سجل تجاري اصطناعي يحاكي خدمة التحقق من السجلات */
const REGISTRY: Record<string, CompanyRegistryRecord> = {
  '1010987654': { found: true, status: 'active', name: 'شركة الأفق للنقل المحدودة', managers: ['سالم عبدالله القحطاني'] },
  '2050333444': { found: true, status: 'active', name: 'شركة المدار للخدمات اللوجستية', managers: ['فهد ناصر الدوسري'] },
  '4030555123': { found: true, status: 'suspended', name: 'مؤسسة الساحل للتجارة', managers: ['ماجد علي الزهراني'] },
  '1010000001': { found: true, status: 'active', name: 'شركة الرواد للتوزيع', managers: ['خالد سعد العتيبي'] },
  '1010246810': { found: true, status: 'active', name: 'شركة النخبة للخدمات اللوجستية', managers: ['نورة محمد الشهري'] },
};

export class DemoCore {
  db: DatabaseSync;
  faults = new Faults();
  constructor(file: string, private latencyMs = Number(process.env.DEMO_LATENCY_MS ?? 120)) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`CREATE TABLE IF NOT EXISTS ent (kind TEXT NOT NULL, id TEXT NOT NULL, account_id TEXT, k TEXT, data TEXT NOT NULL, PRIMARY KEY(kind,id));
      CREATE UNIQUE INDEX IF NOT EXISTS ent_k ON ent(kind, account_id, k);
      CREATE TABLE IF NOT EXISTS ops (key TEXT PRIMARY KEY, result TEXT NOT NULL)`);
    if (!this.get('account', 'ACC-DEMO-1')) this.seed();
    // ترقية بيانات عرض قديمة إلى الأسطول الموسّع (٥٠ مركبة) دون مسح ما أُنشئ فيها
    else if (!this.get('vehicle', 'VH-51')) seedReporting(this, Date.now());
  }
  /** إعادة ضبط البيانات الاصطناعية للعرض (وضع العرض فقط) */
  reset() { this.db.exec('DELETE FROM ent; DELETE FROM ops;'); this.faults.clear(); this.seed(); }
  private sleep() { return new Promise((r) => setTimeout(r, this.latencyMs)); }
  put(kind: string, id: string, accountId: string | null, k: string | null, data: any) {
    this.db.prepare('INSERT OR REPLACE INTO ent(kind,id,account_id,k,data) VALUES(?,?,?,?,?)').run(kind, id, accountId, k, JSON.stringify(data));
    return data;
  }
  get<T = any>(kind: string, id: string): T | null {
    const r = this.db.prepare('SELECT data FROM ent WHERE kind=? AND id=?').get(kind, id) as any;
    return r ? JSON.parse(r.data) : null;
  }
  byKey<T = any>(kind: string, accountId: string | null, k: string): T | null {
    const r = (accountId === null
      ? this.db.prepare('SELECT data FROM ent WHERE kind=? AND account_id IS NULL AND k=?').get(kind, k)
      : this.db.prepare('SELECT data FROM ent WHERE kind=? AND account_id=? AND k=?').get(kind, accountId, k)) as any;
    return r ? JSON.parse(r.data) : null;
  }
  all<T = any>(kind: string, accountId?: string): T[] {
    const rows = (accountId ? this.db.prepare('SELECT data FROM ent WHERE kind=? AND account_id=? ORDER BY rowid').all(kind, accountId) : this.db.prepare('SELECT data FROM ent WHERE kind=? ORDER BY rowid').all(kind)) as any[];
    return rows.map((r) => JSON.parse(r.data));
  }
  private op(key: string) {
    const r = this.db.prepare('SELECT result FROM ops WHERE key=?').get(key) as any;
    return r ? { result: JSON.parse(r.result) } : null;
  }
  private saveOp(key: string, result: any) { this.db.prepare('INSERT OR IGNORE INTO ops(key,result) VALUES(?,?)').run(key, JSON.stringify(result)); return result; }

  /** تنفيذ متساوي الأثر مع حقن أعطال تجريبية */
  private async idempotent<T>(opName: string, key: string, subject: string, fn: () => T): Promise<T> {
    await this.sleep();
    const prev = this.op(key);
    if (prev) return prev.result as T;
    const fault = this.faults.take(opName, subject);
    if (fault === 'fail') throw new TransientError(`${opName} unavailable`);
    if (fault === 'business') throw new BusinessRuleError('REJECTED', 'رفض النظام العملية');
    const res = fn(); // متزامن بالكامل = ذري داخل عملية Node الواحدة
    this.saveOp(key, res);
    if (fault === 'timeout_after_commit') throw new AmbiguousOutcomeError(opName);
    return res;
  }

  seed() {
    const acc = (id: string, cr: string, name: string) => this.put('account', id, id, cr, { id, crNumber: cr, name, status: 'active' });
    acc('ACC-DEMO-1', '1010246810', 'شركة النخبة للخدمات اللوجستية');
    acc('ACC-RUWAD', '1010000001', 'شركة الرواد للتوزيع');
    const br = (id: string, a: string, code: string, name: string, maxLimits?: any) => this.put('branch', id, a, code, { id, accountId: a, code, name, maxLimits });
    br('BR-RUH', 'ACC-DEMO-1', 'RUH', 'فرع الرياض');
    br('BR-JED', 'ACC-DEMO-1', 'JED', 'فرع جدة', { liter: { daily: 100 } });
    br('BR-DMM', 'ACC-DEMO-1', 'DMM', 'فرع الدمام');
    br('BR-RW-HQ', 'ACC-RUWAD', 'HQ', 'الفرع الرئيسي');
    const user = (u: PortalUser) => this.put('user', u.id, u.accountId, u.id, u);
    user({ id: 'U-OWNER', accountId: 'ACC-DEMO-1', name: 'نورة الشهري (مالكة الحساب)', role: 'owner', branchIds: 'all', phone: '+966500000201', email: 'noura@alnokhba.example' });
    user({ id: 'U-RUH', accountId: 'ACC-DEMO-1', name: 'تركي الحربي (مدير فرع الرياض)', role: 'branch_manager', branchIds: ['BR-RUH'], phone: '+966500000202', email: 'turki.ruh@alnokhba.example' });
    user({ id: 'U-JED', accountId: 'ACC-DEMO-1', name: 'سارة القرشي (مديرة فرع جدة)', role: 'branch_manager', branchIds: ['BR-JED'], phone: '+966500000204', email: 'sara.jed@alnokhba.example' });
    user({ id: 'U-VIEW', accountId: 'ACC-DEMO-1', name: 'ريم العنزي (اطلاع فقط)', role: 'viewer', branchIds: 'all', phone: '+966500000203', email: 'reem@alnokhba.example' });
    user({ id: 'U-RUWAD', accountId: 'ACC-RUWAD', name: 'خالد العتيبي (الرواد)', role: 'owner', branchIds: 'all', phone: '+966500000301', email: 'khaled@alruwad.example' });
    const veh = (id: string, a: string, b: string, key: string, display: string, policy: FuelPolicy) =>
      this.put('vehicle', id, a, key, { id, accountId: a, branchId: b, plateKey: key, plateDisplay: display, status: 'active', policy });
    veh('VH-1', 'ACC-DEMO-1', 'BR-RUH', 'ABJ1234', 'ا ب ح 1234', { fuelType: 'diesel', value: 60, unit: 'liter', period: 'daily' });
    veh('VH-2', 'ACC-DEMO-1', 'BR-JED', 'DRS5678', 'د ر س 5678', { fuelType: '91', value: 300, unit: 'sar', period: 'weekly' });
    veh('VH-3', 'ACC-RUWAD', 'BR-RW-HQ', 'KLZ9999', 'ك ل م 9999', { fuelType: 'diesel', value: 80, unit: 'liter', period: 'daily' });
    veh('VH-4', 'ACC-DEMO-1', 'BR-DMM', 'TEN4321', 'ط ع ن 4321', { fuelType: 'diesel', value: 50, unit: 'liter', period: 'daily' });
    const v4 = this.get<Vehicle>('vehicle', 'VH-4')!; this.put('vehicle', 'VH-4', 'ACC-DEMO-1', 'TEN4321', { ...v4, status: 'inactive' });
    // سجل تعبئة اصطناعي لتفسير التعذر
    const day = 86_400_000, now = Date.now();
    const tx = (id: string, a: string, t: FuelTransaction) => this.put('fueltx', id, a, id, t);
    tx('TX-1', 'ACC-DEMO-1', { id: 'TX-1', vehicleId: 'VH-1', at: now - day - 3 * 3600_000, station: 'محطة الدائري الشمالي', fuelType: 'diesel', requested: { value: 40, unit: 'liter' }, status: 'approved', usage: { used: 40, limit: 60, unit: 'liter', period: 'daily' } });
    tx('TX-2', 'ACC-DEMO-1', { id: 'TX-2', vehicleId: 'VH-1', at: now - day - 3600_000, station: 'محطة طريق الخرج', fuelType: 'diesel', requested: { value: 30, unit: 'liter' }, status: 'declined', reason: 'limit_reached', usage: { used: 40, limit: 60, unit: 'liter', period: 'daily' } });
    tx('TX-3', 'ACC-DEMO-1', { id: 'TX-3', vehicleId: 'VH-2', at: now - 5 * 3600_000, station: 'محطة التحلية', fuelType: 'diesel', requested: { value: 50, unit: 'liter' }, status: 'declined', reason: 'fuel_type_mismatch' });
    tx('TX-4', 'ACC-DEMO-1', { id: 'TX-4', vehicleId: 'VH-4', at: now - 2 * 3600_000, station: 'محطة الكورنيش', fuelType: 'diesel', requested: { value: 20, unit: 'liter' }, status: 'declined', reason: 'vehicle_inactive' });
    this.put('driver', 'DR-1', 'ACC-DEMO-1', '+966500000101', { id: 'DR-1', accountId: 'ACC-DEMO-1', name: 'سعيد اليامي', phone: '+966500000101', inviteStatus: 'accepted' });
    this.put('link', 'VH-1', 'ACC-DEMO-1', 'VH-1', { vehicleId: 'VH-1', driverIds: ['DR-1'] });
    seedReporting(this, now);
  }

  // ---------------- Registration ----------------
  registration: RegistrationPort = {
    lookupCompany: async (cr) => { await this.sleep(); return REGISTRY[cr] ?? { found: false }; },
    getRegistration: async (key) => (this.op(key)?.result as RegisterCompanyResult) ?? null,
    registerCompany: async (req: RegisterCompanyRequest, key: string) =>
      this.idempotent('registerCompany', key, req.crNumber, (): RegisterCompanyResult => {
        const requestRef = shortRef('REQ');
        if (this.byKey('account', null, req.crNumber) || this.all('account').some((a: any) => a.crNumber === req.crNumber))
          return { outcome: 'existing_account', requestRef };
        if (this.all('pending_request').some((p: any) => p.crNumber === req.crNumber && p.draftRef !== req.draftRef))
          return { outcome: 'pending_request_exists', requestRef };
        const reg = REGISTRY[req.crNumber];
        const managerOk = !!reg?.managers?.some((m) => foldArabic(m) === foldArabic(req.representative.name));
        const autoActive = reg?.found && reg.status === 'active' && (req.representative.basis === 'not_required' || (req.representative.basis === 'cr_manager' && managerOk));
        const accountId = 'ACC-' + newId().slice(0, 8).toUpperCase();
        const userId = 'U-' + newId().slice(0, 8).toUpperCase();
        const status = autoActive ? 'active' : 'pending_review';
        this.put('account', accountId, accountId, req.crNumber, { id: accountId, crNumber: req.crNumber, name: req.companyName, status });
        this.put('user', userId, accountId, userId, { id: userId, accountId, name: req.representative.name, role: 'owner', branchIds: 'all' });
        this.put('branch', 'BR-' + accountId, accountId, 'HQ', { id: 'BR-' + accountId, accountId, code: 'HQ', name: 'الفرع الرئيسي' });
        if (status === 'pending_review') this.put('pending_request', requestRef, null, requestRef, { crNumber: req.crNumber, draftRef: req.draftRef });
        return {
          outcome: 'created', accountId, userId, accountStatus: status, requestRef,
          nextStep: status === 'pending_review' ? (req.representative.basis === 'authorization_letter' ? 'مراجعة خطاب التفويض من فريق التحقق خلال يوم عمل' : 'مراجعة بيانات السجل التجاري من فريق التحقق') : undefined,
        };
      }),
  };

  // ---------------- Identity ----------------
  identity: IdentityPort = {
    getUser: async (id) => this.get<PortalUser>('user', id),
    getAccount: async (id) => { const a = this.get<any>('account', id); return a ? { id: a.id, name: a.name, status: a.status, suspendedAt: a.suspendedAt } : null; },
    listAccountUsers: async (accountId) => this.all<PortalUser>('user', accountId),
    listDemoUsers: async () => this.all<PortalUser>('user').filter((u) => u.id.length < 10).map((u) => ({ ...u, accountName: this.get<any>('account', u.accountId)?.name })),
  };
  accountStatus(accountId: string) { return this.get<any>('account', accountId)?.status ?? null; }

  // ---------------- Fleet ----------------
  fleet: FleetPort = {
    getCapabilities: async () => CAPS,
    listBranches: async (a) => this.all<Branch>('branch', a),
    createBranch: async (a, b, key) => this.idempotent('createBranch', key, b.code, () => {
      if (this.byKey('branch', a, b.code)) throw new BusinessRuleError('BRANCH_EXISTS', 'رمز الفرع مستخدم');
      const id = 'BR-' + newId().slice(0, 8).toUpperCase();
      return this.put('branch', id, a, b.code, { id, accountId: a, code: b.code, name: b.name });
    }),
    listVehicles: async (a) => this.all<Vehicle>('vehicle', a),
    getVehicle: async (a, id) => { const v = this.get<Vehicle>('vehicle', id); return v && v.accountId === a ? v : null; },
    findVehicleByPlate: async (a, key) => this.byKey<Vehicle>('vehicle', a, key),
    createVehicle: async (a, v, key) => this.idempotent('createVehicle', key, v.plateKey, () => {
      if (this.byKey('vehicle', a, v.plateKey)) throw new BusinessRuleError('DUPLICATE_PLATE', 'اللوحة مكررة داخل حسابك');
      const br = this.get<Branch>('branch', v.branchId);
      if (!br || br.accountId !== a) throw new BusinessRuleError('BRANCH_NOT_FOUND', 'الفرع غير موجود');
      const id = 'VH-' + newId().slice(0, 8).toUpperCase();
      return this.put('vehicle', id, a, v.plateKey, { id, accountId: a, branchId: v.branchId, plateKey: v.plateKey, plateDisplay: v.plateDisplay, status: 'pending_policy', policy: null });
    }),
    setFuelPolicy: async (a, vid, p, key) => {
      const v0 = this.get<Vehicle>('vehicle', vid);
      return this.idempotent('setFuelPolicy', key, v0?.plateKey ?? vid, () => {
        const v = this.get<Vehicle>('vehicle', vid);
        if (!v || v.accountId !== a) throw new BusinessRuleError('VEHICLE_NOT_FOUND', 'المركبة غير موجودة');
        const br = this.get<Branch>('branch', v.branchId);
        const max = br?.maxLimits?.[p.unit]?.[p.period];
        if (max !== undefined && p.value > max) throw new BusinessRuleError('BRANCH_LIMIT', `يتجاوز الحد الأعلى المعتمد في ${br!.name} (${max})`);
        return this.put('vehicle', v.id, a, v.plateKey, { ...v, policy: p });
      });
    },
    activateVehicle: async (a, vid, key) => this.idempotent('activateVehicle', key, vid, () => {
      const v = this.get<Vehicle>('vehicle', vid);
      if (!v || v.accountId !== a) throw new BusinessRuleError('VEHICLE_NOT_FOUND', 'المركبة غير موجودة');
      if (!v.policy) throw new BusinessRuleError('NO_POLICY', 'لا تُفعّل المركبة قبل اعتماد سياسة الوقود');
      if (this.accountStatus(a) !== 'active') throw new BusinessRuleError('ACCOUNT_NOT_ACTIVE', 'الحساب قيد المراجعة');
      return this.put('vehicle', v.id, a, v.plateKey, { ...v, status: 'active' });
    }),
    findDriverByPhone: async (a, phone) => this.byKey<Driver>('driver', a, phone),
    createDriver: async (a, d, key) => this.idempotent('createDriver', key, d.phone, () => {
      const ex = this.byKey<Driver>('driver', a, d.phone);
      if (ex) return ex;
      const id = 'DR-' + newId().slice(0, 8).toUpperCase();
      return this.put('driver', id, a, d.phone, { id, accountId: a, name: d.name, phone: d.phone, inviteStatus: 'pending' });
    }),
    vehicleDrivers: async (a, vid) => {
      const l = this.get<any>('link', vid);
      return l && l.driverIds ? l.driverIds.map((id: string) => this.get<Driver>('driver', id)).filter((d: Driver | null) => d && d.accountId === a) : [];
    },
    linkDriver: async (a, did, vid, opts, key) => this.idempotent('linkDriver', key, vid, () => {
      const v = this.get<Vehicle>('vehicle', vid), d = this.get<Driver>('driver', did);
      if (!v || v.accountId !== a || !d || d.accountId !== a) throw new BusinessRuleError('NOT_FOUND', 'المركبة أو السائق غير موجود في الحساب');
      const l = this.get<any>('link', vid) ?? { vehicleId: vid, driverIds: [] };
      if (l.driverIds.includes(did)) return { linked: true as const, replaced: [] };
      let replaced: string[] = [];
      if (l.driverIds.length >= CAPS.maxDriversPerVehicle) {
        if (!opts.replaceExisting) throw new BusinessRuleError('LINK_CONFLICT', 'المركبة مرتبطة بسائق آخر');
        replaced = l.driverIds; l.driverIds = [];
      }
      l.driverIds.push(did);
      this.put('link', vid, a, vid, l);
      return { linked: true as const, replaced };
    }),
    moveVehicle: async (a, vid, target, opts, key) => {
      const v0 = this.get<Vehicle>('vehicle', vid);
      return this.idempotent('moveVehicle', key, v0?.plateKey ?? vid, () => {
        const v = this.get<Vehicle>('vehicle', vid);
        const br = this.get<Branch>('branch', target);
        if (!v || v.accountId !== a) throw new BusinessRuleError('VEHICLE_NOT_FOUND', 'المركبة غير موجودة');
        if (!br || br.accountId !== a) throw new BusinessRuleError('BRANCH_NOT_FOUND', 'الفرع غير موجود');
        const pol = opts.policy ?? v.policy;
        const max = pol ? br.maxLimits?.[pol.unit]?.[pol.period] : undefined;
        if (pol && max !== undefined && pol.value > max) throw new BusinessRuleError('BRANCH_LIMIT', `سياسة المركبة تتجاوز الحد الأعلى المعتمد في ${br.name} (${max})`);
        return this.put('vehicle', v.id, a, v.plateKey, { ...v, branchId: target, policy: pol });
      });
    },
    listFuelTransactions: async (a, vid, limit) =>
      this.all<FuelTransaction>('fueltx', a).filter((t) => t.vehicleId === vid).sort((x, y) => y.at - x.at).slice(0, limit),
    getOperation: async (key) => this.op(key),
  };
}
