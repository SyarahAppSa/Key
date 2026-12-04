import { latinDigits, foldArabic } from '../util/arabic.js';

export type FuelCapabilities = {
  fuelTypes: { code: string; label: string; aliases: string[] }[];
  units: { code: string; label: string }[];
  periods: { code: string; label: string }[];
  /** limits[unit][period] = {min,max} */
  limits: Record<string, Record<string, { min: number; max: number }>>;
  sharedLimitSupported: boolean;
};
export type FuelPolicy = { fuelType: string; value: number; unit: string; period: string };
export type PolicyDraft = Partial<FuelPolicy> & { scope?: 'per_vehicle' | 'shared' | 'ambiguous' };
export type ParsedPolicy = PolicyDraft & { missing: (keyof FuelPolicy)[]; questions: string[]; options?: Record<string, { code: string; label: string }[]> };

const UNIT_WORDS: [RegExp, string][] = [
  [/(لتر|ليتر|litre|liter|\bl\b|لترات)/, 'liter'],
  [/(ريال|ر\.?س|sar|﷼)/, 'sar'],
];
const PERIOD_WORDS: [RegExp, string][] = [
  [/(يومي|يوميا|باليوم|في اليوم|كل يوم|daily|يوم)/, 'daily'],
  [/(اسبوعي|اسبوعيا|بالاسبوع|في الاسبوع|كل اسبوع|weekly|اسبوع)/, 'weekly'],
  [/(شهري|شهريا|بالشهر|في الشهر|كل شهر|monthly|شهر)/, 'monthly'],
];

/** فهم جواب مثل «ديزل، ٦٠ لتر يوميًا» إلى سياسة منظمة، مع تحديد الناقص والغامض */
export function parsePolicyText(text: string, caps: FuelCapabilities): ParsedPolicy {
  const t = foldArabic(latinDigits(text)).replace(/[،,]/g, ' ');
  const out: ParsedPolicy = { missing: [], questions: [] };
  // نوع الوقود
  const has = (a: string) => new RegExp(`(^|\\s)${escape(foldArabic(a))}(\\s|$)`).test(t);
  const GENERIC = ['بنزين'];
  const specific = caps.fuelTypes.filter((f) => f.aliases.some((a) => !GENERIC.includes(foldArabic(a)) && has(a)));
  if (specific.length === 1) out.fuelType = specific[0].code;
  else if (specific.length > 1) out.questions.push('ذكرت أكثر من نوع وقود، أي نوع تقصد لهذه السياسة؟');
  else if (GENERIC.some(has)) out.questions.push('أي نوع بنزين تقصد؟ ٩١ أو ٩٥');
  // الرقم: نتجنب الأرقام الملاصقة لكلمة بنزين (91/95)
  let nums = [...t.matchAll(/(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  // «بنزين 91، 60 لتر»: الرقم المطابق لنوع الوقود ليس قيمة الحد
  if (out.fuelType && nums.length > 1) nums = nums.filter((n) => String(n) !== out.fuelType);
  if (nums.length) out.value = nums[0];
  for (const [re, code] of UNIT_WORDS) if (re.test(t)) { out.unit = code; break; }
  for (const [re, code] of PERIOD_WORDS) if (re.test(t)) { out.period = code; break; }
  // النطاق
  if (/(لكل (مركبه|سياره|عربيه)|للمركبه الواحده|للسياره الواحده)/.test(t)) out.scope = 'per_vehicle';
  else if (/(مشترك|اجمالي|مجموع|للاسطول كامل|لكل الاسطول مع بعض)/.test(t)) out.scope = 'shared';
  else if (/(لكل (السيارات|المركبات|الاسطول)|للجميع|لكلها|للكل)/.test(t)) out.scope = 'ambiguous';
  if (!out.fuelType) out.missing.push('fuelType');
  if (out.value === undefined) out.missing.push('value');
  if (!out.unit) out.missing.push('unit');
  if (!out.period) out.missing.push('period');
  if (out.scope === 'ambiguous') out.questions.push('تقصد الحد لكل مركبة، أو حدًا مشتركًا لكل المركبات؟');
  if (out.scope === 'shared' && !caps.sharedLimitSupported)
    out.questions.push('الحد المشترك بين المركبات غير متاح حاليًا في النظام. نقدر نطبق الحد لكل مركبة.');
  if (out.missing.includes('fuelType')) out.questions.push('وش نوع الوقود؟');
  if (out.missing.includes('value') || out.missing.includes('unit')) out.questions.push('كم الحد لكل مركبة وبأي وحدة؟');
  if (out.missing.includes('period')) out.questions.push('الحد يومي أو أسبوعي أو شهري؟');
  return out;
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function validatePolicy(p: Partial<FuelPolicy>, caps: FuelCapabilities): string[] {
  const errs: string[] = [];
  if (!p.fuelType || !caps.fuelTypes.some((f) => f.code === p.fuelType)) errs.push('نوع الوقود غير مدعوم');
  if (!p.unit || !caps.units.some((u) => u.code === p.unit)) errs.push('وحدة الحد غير مدعومة');
  if (!p.period || !caps.periods.some((x) => x.code === p.period)) errs.push('دورية الحد غير مدعومة');
  if (typeof p.value !== 'number' || !Number.isFinite(p.value)) errs.push('قيمة الحد مطلوبة');
  else if (p.unit && p.period && caps.limits[p.unit]?.[p.period]) {
    const { min, max } = caps.limits[p.unit][p.period];
    if (p.value < min || p.value > max)
      errs.push(`القيمة خارج المدعوم: ${label(caps, 'units', p.unit)} ${label(caps, 'periods', p.period)} بين ${min} و${max}`);
  }
  return errs;
}
export function label(caps: FuelCapabilities, kind: 'units' | 'periods' | 'fuelTypes', code?: string) {
  return (caps[kind] as { code: string; label: string }[]).find((x) => x.code === code)?.label ?? code ?? '';
}
export function describePolicy(p: FuelPolicy, caps: FuelCapabilities) {
  return `${label(caps, 'fuelTypes', p.fuelType)}، ${p.value} ${label(caps, 'units', p.unit)} ${label(caps, 'periods', p.period)}`;
}
export function samePolicy(a?: FuelPolicy | null, b?: FuelPolicy | null) {
  return !!a && !!b && a.fuelType === b.fuelType && a.value === b.value && a.unit === b.unit && a.period === b.period;
}
