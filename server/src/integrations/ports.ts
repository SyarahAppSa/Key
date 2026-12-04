/**
 * حدود التكامل مع أنظمة سيارة آب.
 * كل واجهة هنا لها تنفيذ تجريبي في integrations/demo ويُستبدل بمحوّل يستدعي الخدمة الفعلية.
 * راجع docs/INTEGRATIONS.md لعقد كل عملية والمعلومة اللازمة لتفعيلها.
 */
import type { FuelCapabilities, FuelPolicy } from '../domain/policy.js';

/** نتيجة غامضة: لا نعرف هل نُفّذت العملية أم لا (انقطاع/مهلة) — يجب الاستعلام عن العملية الأصلية بمفتاحها */
export class AmbiguousOutcomeError extends Error {
  constructor(public op: string) { super(`ambiguous outcome for ${op}`); }
}
/** رفض صريح من النظام (قاعدة عمل) — لا تُعاد المحاولة تلقائيًا */
export class BusinessRuleError extends Error {
  constructor(public code: string, message: string) { super(message); }
}
/** تعذر مؤقت مؤكد أنه لم يُنفَّذ — يمكن إعادة المحاولة */
export class TransientError extends Error {}

export type CompanyRegistryRecord = { found: boolean; status?: 'active' | 'suspended' | 'expired'; name?: string; managers?: string[] };

export type RegisterCompanyRequest = {
  companyName: string; crNumber: string; vatNumber?: string | null;
  address: { shortCode?: string; buildingNo?: string; street?: string; district?: string; city?: string; postalCode?: string; additionalNo?: string };
  email: string; phone: string; phoneVerified: true; emailVerified: boolean;
  representative: { name: string; basis: 'cr_manager' | 'authorization_letter' | 'not_required' };
  draftRef: string;
};
export type RegisterCompanyResult =
  | { outcome: 'created'; accountId: string; userId: string; accountStatus: 'active' | 'pending_review'; requestRef: string; nextStep?: string }
  | { outcome: 'existing_account'; requestRef: string }
  | { outcome: 'pending_request_exists'; requestRef: string };

export interface RegistrationPort {
  /** التحقق من السجل التجاري عبر المصدر المعتمد (مثل خدمة السجل التجاري) */
  lookupCompany(crNumber: string): Promise<CompanyRegistryRecord>;
  /** خدمة التسجيل الرسمية: تنشئ الحساب ومستخدمه الأول — يجب أن تكون متساوية الأثر بالمفتاح */
  registerCompany(req: RegisterCompanyRequest, idempotencyKey: string): Promise<RegisterCompanyResult>;
  /** الاستعلام عن نتيجة عملية سابقة بمفتاحها عند غموض النتيجة */
  getRegistration(idempotencyKey: string): Promise<RegisterCompanyResult | null>;
}

export type Role = 'owner' | 'admin' | 'branch_manager' | 'viewer';
export type PortalUser = { id: string; accountId: string; name: string; role: Role; branchIds: string[] | 'all' };
export interface IdentityPort {
  getUser(userId: string): Promise<PortalUser | null>;
  /** للعرض التجريبي فقط: قائمة مستخدمين لتسجيل الدخول بدل الدخول الموحد للبوابة */
  listDemoUsers?(): Promise<(PortalUser & { accountName: string })[]>;
}

export type Branch = { id: string; accountId: string; code: string; name: string; maxLimits?: Record<string, Record<string, number>> };
export type Vehicle = { id: string; accountId: string; branchId: string; plateKey: string; plateDisplay: string; status: 'pending_policy' | 'active' | 'inactive'; policy: FuelPolicy | null };
export type Driver = { id: string; accountId: string; name: string; phone: string; inviteStatus: 'pending' | 'accepted' | 'not_required' };

/** عملية تعبئة من سجل النظام (للتفسير فقط) */
export type FuelTransaction = {
  id: string; vehicleId: string; at: number; station: string; fuelType: string; requested: { value: number; unit: string };
  status: 'approved' | 'declined';
  reason?: 'limit_reached' | 'vehicle_inactive' | 'fuel_type_mismatch' | 'no_policy' | 'station_not_supported' | 'unknown';
  /** الاستهلاك ضمن الدورية الحالية وقت العملية */
  usage?: { used: number; limit: number; unit: string; period: string };
};

export interface FleetPort {
  getCapabilities(accountId: string): Promise<FuelCapabilities & { maxDriversPerVehicle: number; plateRules: string }>;
  listBranches(accountId: string): Promise<Branch[]>;
  createBranch(accountId: string, b: { code: string; name: string }, idempotencyKey: string): Promise<Branch>;
  listVehicles(accountId: string): Promise<Vehicle[]>;
  getVehicle(accountId: string, vehicleId: string): Promise<Vehicle | null>;
  findVehicleByPlate(accountId: string, plateKey: string): Promise<Vehicle | null>;
  /** تُنشأ المركبة بحالة pending_policy ولا تُفعّل قبل اعتماد سياستها */
  createVehicle(accountId: string, v: { branchId: string; plateKey: string; plateDisplay: string }, idempotencyKey: string): Promise<Vehicle>;
  setFuelPolicy(accountId: string, vehicleId: string, p: FuelPolicy, idempotencyKey: string): Promise<Vehicle>;
  activateVehicle(accountId: string, vehicleId: string, idempotencyKey: string): Promise<Vehicle>;
  findDriverByPhone(accountId: string, phone: string): Promise<Driver | null>;
  createDriver(accountId: string, d: { name: string; phone: string }, idempotencyKey: string): Promise<Driver>;
  vehicleDrivers(accountId: string, vehicleId: string): Promise<Driver[]>;
  linkDriver(accountId: string, driverId: string, vehicleId: string, opts: { replaceExisting: boolean }, idempotencyKey: string): Promise<{ linked: true; replaced: string[] }>;
  /** نقل مركبة لفرع آخر؛ إن تجاوزت سياستها حد الفرع الجديد يرفض النظام إلا إذا مُررت سياسة بديلة معتمدة */
  moveVehicle(accountId: string, vehicleId: string, targetBranchId: string, opts: { policy?: FuelPolicy | null }, idempotencyKey: string): Promise<Vehicle>;
  /** سجل عمليات التعبئة للمركبة (الأحدث أولًا) */
  listFuelTransactions(accountId: string, vehicleId: string, limit: number): Promise<FuelTransaction[]>;
  /** نتيجة عملية سابقة بمفتاحها (null = لم تُنفذ) */
  getOperation(idempotencyKey: string): Promise<{ result: any } | null>;
}

export type VerifyCheck = 'approved' | 'invalid' | 'expired' | 'max_attempts' | 'used' | 'superseded';
export interface VerificationPort {
  /** يرسل رمزًا عبر القناة المعتمدة؛ لا يعيد الرمز أبدًا */
  start(input: { channel: 'sms' | 'email'; target: string; purpose: string; sessionId: string; draftId: string }): Promise<
    { ok: true; challengeId: string; expiresIn: number; resendAfter: number } | { ok: false; reason: 'cooldown' | 'rate_limited'; retryAfter: number }
  >;
  check(input: { challengeId: string; code: string; sessionId: string; draftId: string; purpose: string; target: string }): Promise<VerifyCheck>;
}

export type OcrResult = { text: string; meanConfidence: number; lines: { text: string; confidence: number }[] };
export interface OcrPort { recognize(image: Buffer): Promise<OcrResult> }
export interface ScannerPort { scan(buf: Buffer): Promise<{ clean: boolean; signature?: string; engine: string }> }

export type Integrations = { registration: RegistrationPort; identity: IdentityPort; fleet: FleetPort; verification: VerificationPort; ocr: OcrPort | null; scanner: ScannerPort };
