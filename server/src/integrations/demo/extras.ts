/**
 * محاكاة تجريبية لخدمات التقارير والرسائل ودليل المحطات والمحتوى المنشور والفوترة.
 * كل الأسماء والأرقام والمواقع اصطناعية للعرض، وتُستبدل بالمصادر المعتمدة في سيارة آب.
 */
import type {
  BillingPort, ContentPort, HelpArticle, Invoice, MessagingPort, NetworkPort, OfficialSummary, ReportTx, ReportingPort, Station,
} from '../ports.js';
import { AmbiguousOutcomeError, BusinessRuleError, TransientError } from '../ports.js';
import type { DemoCore } from './core.js';

const DAY = 86_400_000;
/** مولّد أرقام شبه عشوائي ثابت حتى تتكرر البيانات نفسها بعد إعادة الضبط */
function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const PRICE: Record<string, number> = { diesel: 1.66, '91': 2.18, '95': 2.33 };

/** أسطول تجريبي موسّع: يكمّل حساب النخبة إلى ٥٠ مركبة، لكل واحدة سائق وسجل تعبئة */
const PLATE_LETTERS: [string, string][] = [['ا','A'],['ب','B'],['ح','J'],['د','D'],['ر','R'],['س','S'],['ص','X'],['ط','T'],['ع','E'],['ق','G'],['ك','K'],['ل','L'],['م','Z'],['ن','N'],['ه','H'],['و','U'],['ى','V']];
const FIRST = ['محمد','عبدالله','فهد','سلطان','ناصر','بندر','ماجد','يوسف','عمر','خالد','سعد','فيصل','حمد','راشد','منصور','عادل','هاني','وليد','طلال','ياسر','زياد'];
const LAST = ['القحطاني','الغامدي','الدوسري','الشمري','المطيري','العتيبي','الزهراني','الحربي','السبيعي','البقمي','الشهراني','العنزي','الرشيدي','المالكي','الجهني','السهلي'];
export const DEMO_FLEET_SIZE = 50;
export function extraFleet() {
  const r = rng(5050);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const branches = ['BR-RUH', 'BR-RUH', 'BR-JED', 'BR-DMM'];
  const out: { id: string; b: string; key: string; display: string; fuel: string; limit: number; perDay: number; from: number; driver: { id: string; name: string; phone: string } }[] = [];
  for (let i = 9; i <= DEMO_FLEET_SIZE + 1; i++) { // ٧ مركبات أصلية في حساب النخبة + ٤٣ = ٥٠
    const l = [pick(PLATE_LETTERS), pick(PLATE_LETTERS), pick(PLATE_LETTERS)];
    const num = String(8100 + i);
    const roll = r();
    const fuel = roll < 0.6 ? 'diesel' : roll < 0.85 ? '91' : '95';
    out.push({
      id: `VH-${i}`, b: branches[i % branches.length], key: l.map((x) => x[1]).join('') + num, display: l.map((x) => x[0]).join(' ') + ' ' + num,
      fuel, limit: fuel === 'diesel' ? 60 + Math.round(r() * 4) * 10 : 40 + Math.round(r() * 6) * 10, // ضمن سقف الفروع (جدة ١٠٠ لتر يوميًا)
      perDay: 0.4 + r() * 0.6, from: 30 + Math.floor(r() * 110),
      driver: { id: `DR-${i}`, name: `${pick(FIRST)} ${pick(LAST)}`, phone: `+9665000005${String(i).padStart(2, '0')}` },
    });
  }
  return out;
}

/** مركبات وسجل عمليات اصطناعي للتقارير؛ تُستدعى من DemoCore.seed */
export function seedReporting(core: DemoCore, now = Date.now()) {
  const veh = (id: string, a: string, b: string, key: string, display: string, fuelType: string, value: number) =>
    core.put('vehicle', id, a, key, { id, accountId: a, branchId: b, plateKey: key, plateDisplay: display, status: 'active', policy: { fuelType, value, unit: 'liter', period: 'daily' } });
  veh('VH-5', 'ACC-DEMO-1', 'BR-DMM', 'HSL7001', 'ح س ل 7001', 'diesel', 120);
  veh('VH-6', 'ACC-DEMO-1', 'BR-JED', 'KSN7002', 'ك س ن 7002', 'diesel', 90);
  veh('VH-7', 'ACC-DEMO-1', 'BR-JED', 'ADR7003', 'ا د ر 7003', '95', 60);
  veh('VH-8', 'ACC-DEMO-1', 'BR-DMM', 'BSA7004', 'ب ص ا 7004', 'diesel', 100);
  const extra = extraFleet();
  for (const v of extra) {
    veh(v.id, 'ACC-DEMO-1', v.b, v.key, v.display, v.fuel, v.limit);
    core.put('driver', v.driver.id, 'ACC-DEMO-1', v.driver.phone, { id: v.driver.id, accountId: 'ACC-DEMO-1', name: v.driver.name, phone: v.driver.phone, inviteStatus: 'accepted' });
    core.put('link', v.id, 'ACC-DEMO-1', v.id, { vehicleId: v.id, driverIds: [v.driver.id] });
  }
  // حساب متوقف مع سجل سابق (لطلب تقرير فترة الاستخدام)
  core.put('account', 'ACC-SAHEL', 'ACC-SAHEL', '4030777888', { id: 'ACC-SAHEL', crNumber: '4030777888', name: 'مؤسسة الساحل للتجارة', status: 'suspended', suspendedAt: now - 60 * DAY });
  core.put('branch', 'BR-SH-HQ', 'ACC-SAHEL', 'HQ', { id: 'BR-SH-HQ', accountId: 'ACC-SAHEL', code: 'HQ', name: 'الفرع الرئيسي' });
  core.put('user', 'U-SAHEL', 'ACC-SAHEL', 'U-SAHEL', { id: 'U-SAHEL', accountId: 'ACC-SAHEL', name: 'ماجد الزهراني (حساب متوقف)', role: 'owner', branchIds: 'all', phone: '+966500000209', email: 'majed@alsahel.example' });
  core.put('vehicle', 'VH-S1', 'ACC-SAHEL', 'SHL1001', { id: 'VH-S1', accountId: 'ACC-SAHEL', branchId: 'BR-SH-HQ', plateKey: 'SHL1001', plateDisplay: 'س ه ل 1001', status: 'inactive', policy: null });
  core.put('vehicle', 'VH-S2', 'ACC-SAHEL', 'SHL1002', { id: 'VH-S2', accountId: 'ACC-SAHEL', branchId: 'BR-SH-HQ', plateKey: 'SHL1002', plateDisplay: 'س ه ل 1002', status: 'inactive', policy: null });

  const fleet: { id: string; a: string; b: string; plate: string; fuel: string; perDay: number; from: number; to: number }[] = [
    { id: 'VH-1', a: 'ACC-DEMO-1', b: 'BR-RUH', plate: 'ا ب ح 1234', fuel: 'diesel', perDay: 0.9, from: 140, to: 0 },
    { id: 'VH-5', a: 'ACC-DEMO-1', b: 'BR-DMM', plate: 'ح س ل 7001', fuel: 'diesel', perDay: 1.1, from: 140, to: 0 },
    { id: 'VH-2', a: 'ACC-DEMO-1', b: 'BR-JED', plate: 'د ر س 5678', fuel: '91', perDay: 0.7, from: 140, to: 0 },
    { id: 'VH-6', a: 'ACC-DEMO-1', b: 'BR-JED', plate: 'ك س ن 7002', fuel: 'diesel', perDay: 1.0, from: 140, to: 0 },
    { id: 'VH-7', a: 'ACC-DEMO-1', b: 'BR-JED', plate: 'ا د ر 7003', fuel: '95', perDay: 0.6, from: 60, to: 0 },
    { id: 'VH-4', a: 'ACC-DEMO-1', b: 'BR-DMM', plate: 'ط ع ن 4321', fuel: 'diesel', perDay: 0.8, from: 140, to: 3 },
    { id: 'VH-8', a: 'ACC-DEMO-1', b: 'BR-DMM', plate: 'ب ص ا 7004', fuel: 'diesel', perDay: 0.9, from: 140, to: 0 },
    { id: 'VH-3', a: 'ACC-RUWAD', b: 'BR-RW-HQ', plate: 'ك ل م 9999', fuel: 'diesel', perDay: 1.0, from: 90, to: 0 },
    { id: 'VH-S1', a: 'ACC-SAHEL', b: 'BR-SH-HQ', plate: 'س ه ل 1001', fuel: 'diesel', perDay: 1.0, from: 400, to: 62 },
    { id: 'VH-S2', a: 'ACC-SAHEL', b: 'BR-SH-HQ', plate: 'س ه ل 1002', fuel: '91', perDay: 0.8, from: 330, to: 62 },
    ...extra.map((v) => ({ id: v.id, a: 'ACC-DEMO-1', b: v.b, plate: v.display, fuel: v.fuel, perDay: v.perDay, from: v.from, to: 0 })),
  ];
  const r = rng(20261204);
  const stmt = core.db.prepare('INSERT OR REPLACE INTO ent(kind,id,account_id,k,data) VALUES(?,?,?,?,?)');
  core.db.exec('BEGIN');
  let n = 0;
  for (const v of fleet) {
    for (let d = v.from; d >= v.to; d--) {
      // جدة ترتفع في آخر أسبوعين لتظهر «أكبر زيادة» في المقارنة
      const boost = v.b === 'BR-JED' && d <= 13 ? 1.35 : 1;
      if (r() > v.perDay * boost * 0.85) continue;
      const at = now - d * DAY - Math.floor(r() * 10 + 6) * 3600_000;
      const liters = Math.round((25 + r() * 55) * boost);
      const amount = Math.round(liters * PRICE[v.fuel] * 100) / 100;
      const roll = r();
      const status: ReportTx['status'] = d <= 0 && roll < 0.5 ? 'pending' : roll < 0.03 ? 'declined' : roll < 0.05 ? 'reversed' : 'completed';
      const id = `RTX-${++n}`;
      const t: ReportTx = { id, accountId: v.a, branchId: v.b, vehicleId: v.id, plateDisplay: v.plate, at, liters, amountSar: amount, fuelType: v.fuel, kind: 'purchase', status };
      stmt.run('rtx', id, v.a, id, JSON.stringify(t));
      // تسوية لاحقة (فرق سعر) على بعض العمليات المكتملة
      if (status === 'completed' && r() < 0.06) {
        const sid = `RTX-${++n}`;
        const adj = -Math.round(amount * 0.1 * 100) / 100;
        const s: ReportTx = { id: sid, accountId: v.a, branchId: v.b, vehicleId: v.id, plateDisplay: v.plate, at: at + 2 * DAY, liters: 0, amountSar: adj, fuelType: v.fuel, kind: 'settlement', status: 'completed', settlesTxId: id };
        stmt.run('rtx', sid, v.a, sid, JSON.stringify(s));
      }
    }
  }
  core.db.exec('COMMIT');
  core.put('wallet', 'ACC-DEMO-1', 'ACC-DEMO-1', 'wallet', { balanceSar: 18450.75, updatedAt: now - 2 * 3600_000 });
  core.put('wallet', 'ACC-RUWAD', 'ACC-RUWAD', 'wallet', { balanceSar: 3200, updatedAt: now - 5 * 3600_000 });
  const inv = (id: string, a: string, period: string, amountSar: number, status: Invoice['status'], dueAt: number) => core.put('invoice', id, a, id, { id, period, amountSar, status, dueAt });
  inv('INV-2026-10', 'ACC-DEMO-1', 'أكتوبر ٢٠٢٦', 21480.5, 'paid', now - 30 * DAY);
  inv('INV-2026-11', 'ACC-DEMO-1', 'نوفمبر ٢٠٢٦', 23915.25, 'due', now + 10 * DAY);
}

export class DemoReporting implements ReportingPort {
  constructor(private core: DemoCore) {}
  private txs(accountId: string) { return this.core.all<ReportTx>('rtx', accountId); }
  async dataRange(accountId: string) {
    const ts = this.txs(accountId).map((t) => t.at);
    return { from: ts.length ? Math.min(...ts) : null, to: ts.length ? Math.max(...ts) : null };
  }
  async listTransactions(accountId: string, from: number, to: number) {
    return this.txs(accountId).filter((t) => t.at >= from && t.at < to).sort((a, b) => a.at - b.at);
  }
  /** «تقرير سيارة آب» كما يحسبه النظام: المكتملة + التسويات المكتملة في الفترة. حساب مستقل للمطابقة */
  async officialSummary(accountId: string, from: number, to: number, branchIds: string[] | null): Promise<OfficialSummary> {
    let amount = 0, liters = 0, count = 0;
    const veh = new Set<string>();
    for (const t of this.txs(accountId)) {
      if (t.at < from || t.at >= to || t.status !== 'completed') continue;
      if (branchIds && !branchIds.includes(t.branchId)) continue;
      amount += t.amountSar; liters += t.liters;
      if (t.kind === 'purchase') { count++; veh.add(t.vehicleId); }
    }
    return { amountSar: Math.round(amount * 100) / 100, liters: Math.round(liters * 100) / 100, transactions: count, vehicles: veh.size };
  }
}

/** صندوق رسائل تجريبي يحاكي واتساب للأعمال والبريد: لا يرسل شيئًا خارج النظام */
export class DemoMessaging implements MessagingPort {
  constructor(private core: DemoCore, private approvedTemplates: string[]) {}
  private async idem(op: string, key: string, msg: any) {
    await new Promise((r) => setTimeout(r, 20));
    const prev = this.core.get<any>('msg', key);
    if (prev) return { messageId: prev.messageId };
    const fault = this.core.faults.take(op, msg.to);
    if (fault === 'fail') throw new TransientError(`${op} unavailable`);
    if (fault === 'business') throw new BusinessRuleError('REJECTED', 'رفض مزوّد الرسائل الإرسال');
    const messageId = 'MSG-' + Math.random().toString(36).slice(2, 10).toUpperCase();
    this.core.put('msg', key, null, key, { ...msg, op, messageId, at: Date.now() });
    if (fault === 'timeout_after_commit') throw new AmbiguousOutcomeError(op);
    return { messageId };
  }
  async sendWhatsAppTemplate(m: Parameters<MessagingPort['sendWhatsAppTemplate']>[0], key: string) {
    if (!this.approvedTemplates.includes(m.template)) throw new BusinessRuleError('TEMPLATE_NOT_APPROVED', 'قالب واتساب غير معتمد');
    return this.idem('sendWhatsApp', key, { channel: 'whatsapp', ...m });
  }
  async sendEmail(m: Parameters<MessagingPort['sendEmail']>[0], key: string) { return this.idem('sendEmail', key, { channel: 'email', ...m }); }
  async getMessage(key: string) { const p = this.core.get<any>('msg', key); return p ? { messageId: p.messageId } : null; }
  /** للعرض فقط: آخر الرسائل */
  outbox(limit = 50) { return this.core.all<any>('msg').sort((a, b) => b.at - a.at).slice(0, limit); }
}

const STATIONS: [string, string, string, string, number, number, string[], string | null][] = [
  // [id, city, district, region, lat, lng, fuels, hours]
  ['ST-01', 'الرياض', 'العليا', 'الرياض', 24.6907, 46.6855, ['91', '95', 'diesel'], '٢٤ ساعة'],
  ['ST-02', 'الرياض', 'العليا', 'الرياض', 24.7012, 46.6791, ['91', '95'], '٥ص – ١٢م'],
  ['ST-03', 'الرياض', 'الملز', 'الرياض', 24.6603, 46.7362, ['91', 'diesel'], '٢٤ ساعة'],
  ['ST-04', 'الرياض', 'النرجس', 'الرياض', 24.8455, 46.6640, ['91', '95', 'diesel'], null],
  ['ST-05', 'الرياض', 'السلي', 'الرياض', 24.6091, 46.8173, ['diesel'], '٢٤ ساعة'],
  ['ST-06', 'الرياض', 'الصحافة', 'الرياض', 24.8034, 46.6402, ['91', '95'], '٦ص – ١١م'],
  ['ST-07', 'الخرج', 'السيح', 'الرياض', 24.1554, 47.3346, ['91', 'diesel'], null],
  ['ST-08', 'جدة', 'الروضة', 'مكة المكرمة', 21.5630, 39.1590, ['91', '95', 'diesel'], '٢٤ ساعة'],
  ['ST-09', 'جدة', 'الصفا', 'مكة المكرمة', 21.5866, 39.2185, ['91', 'diesel'], '٢٤ ساعة'],
  ['ST-10', 'جدة', 'الحمدانية', 'مكة المكرمة', 21.7610, 39.1980, ['diesel'], null],
  ['ST-11', 'مكة المكرمة', 'العوالي', 'مكة المكرمة', 21.3600, 39.8930, ['91', '95'], '٢٤ ساعة'],
  ['ST-12', 'الطائف', 'الحوية', 'مكة المكرمة', 21.4250, 40.4850, ['91', 'diesel'], null],
  ['ST-13', 'الدمام', 'الفيصلية', 'الشرقية', 26.4060, 50.0290, ['91', '95', 'diesel'], '٢٤ ساعة'],
  ['ST-14', 'الدمام', 'الشاطئ', 'الشرقية', 26.4600, 50.1100, ['91', 'diesel'], '٦ص – ١٢م'],
  ['ST-15', 'الخبر', 'العقربية', 'الشرقية', 26.2870, 50.2050, ['91', '95'], '٢٤ ساعة'],
  ['ST-16', 'الجبيل', 'الفناتير', 'الشرقية', 27.0790, 49.5600, ['diesel'], null],
  ['ST-17', 'الأحساء', 'المبرز', 'الشرقية', 25.4100, 49.5800, ['91', 'diesel'], '٢٤ ساعة'],
  ['ST-18', 'المدينة المنورة', 'العزيزية', 'المدينة المنورة', 24.4400, 39.6300, ['91', '95', 'diesel'], '٢٤ ساعة'],
  ['ST-19', 'بريدة', 'الريان', 'القصيم', 26.3600, 43.9900, ['91', 'diesel'], null],
  ['ST-20', 'أبها', 'المنسك', 'عسير', 18.2290, 42.5050, ['91', 'diesel'], '٢٤ ساعة'],
  ['ST-21', 'خميس مشيط', 'الموسى', 'عسير', 18.3000, 42.7300, ['91', '95', 'diesel'], null],
  ['ST-22', 'تبوك', 'المروج', 'تبوك', 28.3900, 36.5600, ['91', 'diesel'], null],
];
export class DemoNetwork implements NetworkPort {
  private updatedAt = Date.parse('2026-12-01T06:00:00Z');
  async listStations() {
    const stations: Station[] = STATIONS.map(([id, city, district, region, lat, lng, fuelTypes, hours]) =>
      ({ id, name: `محطة تجريبية — ${district}`, city, district, region, lat, lng, fuelTypes, hours, active: true }));
    stations.push({ id: 'ST-99', name: 'محطة تجريبية — الملقا (متوقفة)', city: 'الرياض', district: 'الملقا', region: 'الرياض', lat: 24.81, lng: 46.61, fuelTypes: ['91'], hours: null, active: false });
    return { stations, updatedAt: this.updatedAt };
  }
}

const HELP: HelpArticle[] = [
  { id: 'add-vehicle', title: 'كيف أضيف مركبة؟', keywords: ['اضيف مركبه', 'اضافه مركبه', 'اضيف سياره', 'اضافه سياره', 'مركبه جديده', 'سياره جديده', 'تسجيل مركبه'], answer: 'من البوابة اختر «أضف مركبة»، اكتب اللوحة ونوع الوقود والحد، راجع المعاينة ثم احفظ. تتفعّل المركبة بعد اعتماد سياستها.', action: { label: 'أضف مركبة', target: 'vehicle' } },
  { id: 'add-driver', title: 'كيف أضيف سائق وأربطه بمركبة؟', keywords: ['اضيف سايق', 'اضيف سائق', 'اضافه سائق', 'اربط سائق', 'ربط السائق'], answer: 'اختر «أضف سائقًا»، أدخل الاسم والجوال والمركبة. يصل السائق دعوة، ويظهر «بانتظار القبول» حتى يقبلها.', action: { label: 'أضف سائقًا', target: 'drivers' } },
  { id: 'limits', title: 'كيف أغير حد الوقود؟', keywords: ['اغير الحد', 'تغيير الحد', 'حد الوقود', 'اعدل الحد', 'سياسه الوقود'], answer: 'اكتب مثلًا «غيّر حد مركبات فرع الرياض إلى ١٥٠ لتر أسبوعيًا»، أو اختر «عدّل الحدود». تظهر معاينة بالحد الحالي والجديد لكل مركبة قبل الاعتماد.', action: { label: 'عدّل الحدود', target: 'limits' } },
  { id: 'wallet-topup', title: 'كيف أشحن المحفظة؟', keywords: ['اشحن المحفظه', 'شحن المحفظه', 'شحن الرصيد', 'اعبي الرصيد', 'تعبئه المحفظه', 'ادفع'], answer: 'تشحن المحفظة من «المحفظة» في البوابة بالتحويل البنكي أو مدى، ويظهر الرصيد بعد تأكيد الدفع.', action: { label: 'افتح المحفظة', target: 'wallet' } },
  { id: 'invoices', title: 'وين ألقى الفواتير؟', keywords: ['الفاتوره', 'الفواتير', 'فاتوره ضريبيه', 'فواتيري'], answer: 'الفواتير الشهرية في «الفواتير» بالبوابة، وتقدر تنزّلها PDF. أقدر أعرض لك آخر فاتورة وحالتها.', action: { label: 'آخر الفواتير', target: 'invoices' } },
  { id: 'reports', title: 'كيف أحصل على تقارير الصرف؟', keywords: ['تقرير', 'تقارير', 'تقرير الصرف', 'تقرير اسبوعي', 'تقرير شهري'], answer: 'من «تقارير مفتاح» تختار يومي أو أسبوعي أو شهري، الوقت، النطاق، والمستلمين بالواتساب أو الإيميل.', action: { label: 'تقارير مفتاح', target: 'reports' } },
  { id: 'refuel-failed', title: 'ليش تتعذر التعبئة؟', keywords: ['تتعذر التعبئه', 'رفضت التعبئه', 'ما تعبي'], answer: 'أشهر الأسباب: الحد استُنفد، نوع الوقود غير مطابق لسياسة المركبة، أو المركبة موقوفة. أعطني رقم المركبة وأشوف لك آخر عملية.', action: { label: 'ليش ما عبّت؟', target: 'refuel' } },
  { id: 'registration-docs', title: 'وش الأوراق المطلوبة للتسجيل؟', keywords: ['الاوراق المطلوبه', 'المستندات المطلوبه', 'اوراق التسجيل', 'وش احتاج للتسجيل'], answer: 'السجل التجاري، شهادة التسجيل الضريبي، والعنوان الوطني. ترفعها PDF أو تصوّرها، ومفتاح يقرأها ويعبّي الطلب.', action: { label: 'سجّل مع مفتاح', target: 'register' } },
];
const CUSTOMERS = {
  customers: [
    { name: 'شركة الوادي للنقل (اسم تجريبي)', sector: 'النقل', story: 'وحّدت حدود الوقود لـ٢٠٠ مركبة في ثلاث مناطق (قصة تجريبية).' },
    { name: 'مجموعة الريف الغذائية (اسم تجريبي)', sector: 'الأغذية', story: 'خفّضت عمليات التعبئة غير المصرّحة بعد ضبط الحدود اليومية (قصة تجريبية).' },
    { name: 'مؤسسة البناء الحديث (اسم تجريبي)', sector: 'المقاولات' },
    { name: 'شركة السحاب اللوجستية (اسم تجريبي)', sector: 'الخدمات اللوجستية' },
  ],
  rankingApproved: false,
  updatedAt: Date.parse('2026-11-20T06:00:00Z'),
};
export class DemoContent implements ContentPort {
  async helpArticles() { return HELP; }
  async publishedCustomers() { return CUSTOMERS; }
}

export class DemoBilling implements BillingPort {
  constructor(private core: DemoCore) {}
  async getWallet(accountId: string) { return this.core.get<any>('wallet', accountId) ?? { balanceSar: 0, updatedAt: Date.now() }; }
  async listInvoices(accountId: string, limit: number) { return this.core.all<Invoice>('invoice', accountId).sort((a, b) => b.dueAt - a.dueAt).slice(0, limit); }
}
