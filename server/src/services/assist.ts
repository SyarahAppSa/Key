/**
 * فهم رسائل العميل الحرة إلى نوايا محددة ومسموحة فقط.
 * المخرجات بيانات منظمة؛ أي تنفيذ يمر ببطاقة معاينة واعتماد صريح على الخادم.
 */
import { foldArabic, latinDigits } from '../util/arabic.js';
import { parsePolicyText, type FuelCapabilities } from '../domain/policy.js';

export type Intent =
  | { intent: 'policy'; policy: ReturnType<typeof parsePolicyText> }
  | { intent: 'add_vehicle' | 'import_vehicles' | 'add_driver' | 'import_drivers' | 'registration_status' | 'help' | 'classic_path' | 'support' }
  | { intent: 'phase3'; topic: 'change_limits' | 'move_vehicles' | 'refuel_failure' }
  | { intent: 'unknown' };

export function interpret(text: string, caps: FuelCapabilities): Intent {
  const t = foldArabic(latinDigits(String(text ?? '').slice(0, 500)));
  if (/(كم باقي|وين وصل|حاله (الطلب|التسجيل)|باقي من التسجيل)/.test(t)) return { intent: 'registration_status' };
  if (/(ليش|لماذا).*(تعب|التعبئه|ما قدر)/.test(t)) return { intent: 'phase3', topic: 'refuel_failure' };
  if (/(انقل|نقل).*(فرع)/.test(t)) return { intent: 'phase3', topic: 'move_vehicles' };
  if (/(غير|عدل|تعديل).*(حد)/.test(t)) return { intent: 'phase3', topic: 'change_limits' };
  if (/(اكسل|excel|ملف|استيراد|استورد)/.test(t)) return { intent: /سايق|سائق/.test(t) ? 'import_drivers' : 'import_vehicles' };
  if (/(سايق|سائق|سواق)/.test(t)) return { intent: 'add_driver' };
  if (/(اضف|ضيف|اضافه|سجل).*(مركبه|سياره|عربيه)/.test(t)) return { intent: 'add_vehicle' };
  if (/(الطريقه المعتاده|النموذج العادي|بدون مفتاح)/.test(t)) return { intent: 'classic_path' };
  if (/(دعم|موظف|اتصل|مساعده بشريه)/.test(t)) return { intent: 'support' };
  const p = parsePolicyText(text, caps);
  if (p.fuelType || p.value !== undefined || p.unit || p.period) return { intent: 'policy', policy: p };
  if (/(مساعده|وش تقدر|كيف)/.test(t)) return { intent: 'help' };
  return { intent: 'unknown' };
}
