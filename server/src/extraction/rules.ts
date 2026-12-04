/**
 * استخراج الحقول بقواعد حتمية من نص المستند.
 * نص المستند بيانات غير موثوقة: لا يُنفَّذ منه شيء، ولا يُستخرج إلا حقول محددة بصيغ قابلة للتحقق.
 */
import { foldArabic, latinDigits, cleanText } from '../util/arabic.js';

export type DocKind = 'cr' | 'vat' | 'address' | 'authorization' | 'unknown';
export type Line = { text: string; page: number; confidence?: number };
export type Extracted = { key: string; value: string; page: number; confidence?: number; rawLabel?: string };
export type ExtractionResult = { kind: DocKind; fields: Extracted[]; managers: string[]; flags: string[] };

export const FIELD_KEYS = ['companyName', 'crNumber', 'vatNumber', 'addrShortCode', 'addrBuildingNo', 'addrStreet', 'addrDistrict', 'addrCity', 'addrPostalCode', 'addrAdditionalNo', 'email', 'phone', 'repName'] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export function detectKind(text: string): DocKind {
  const t = foldArabic(text);
  if (/(خطاب تفويض|تفويض رسمي|نفوض|يفوض)/.test(t)) return 'authorization';
  if (/(ضريبه القيمه المضافه|شهاده التسجيل الضريبي|الرقم الضريبي|vat registration)/.test(t)) return 'vat';
  if (/(العنوان الوطني|national address|العنوان المختصر)/.test(t)) return 'address';
  if (/(السجل التجاري|سجل تجاري|commercial registration)/.test(t)) return 'cr';
  return 'unknown';
}

const LABELS: Record<string, { labels: string[]; kinds: DocKind[]; pattern?: RegExp; text?: boolean }> = {
  companyName: { labels: ['الاسم التجاري', 'اسم المنشاه', 'اسم الشركه', 'اسم المكلف'], kinds: ['cr', 'vat', 'address'], text: true },
  crNumber: { labels: ['رقم السجل التجاري', 'رقم السجل', 'السجل التجاري رقم'], kinds: ['cr', 'vat', 'authorization', 'address'], pattern: /\b([1-7]\d{9})\b/ },
  vatNumber: { labels: ['الرقم الضريبي', 'رقم التسجيل الضريبي', 'رقم التعريف الضريبي'], kinds: ['vat'], pattern: /\b(3\d{13}3)\b/ },
  addrShortCode: { labels: ['العنوان المختصر'], kinds: ['address'], pattern: /\b([A-Z]{4}\s?\d{4})\b/ },
  addrBuildingNo: { labels: ['رقم المبنى', 'رقم المبني'], kinds: ['address'], pattern: /\b(\d{4})\b/ },
  addrStreet: { labels: ['اسم الشارع', 'الشارع'], kinds: ['address'], text: true },
  addrDistrict: { labels: ['الحي'], kinds: ['address'], text: true },
  addrCity: { labels: ['المدينه'], kinds: ['address', 'cr'], text: true },
  addrPostalCode: { labels: ['الرمز البريدي'], kinds: ['address'], pattern: /\b(\d{5})\b/ },
  addrAdditionalNo: { labels: ['الرقم الاضافي'], kinds: ['address'], pattern: /\b(\d{4})\b/ },
  repName: { labels: ['اسم المفوض', 'المفوض'], kinds: ['authorization'], text: true },
};
const STATUS_LABELS = ['حاله السجل'];
const MANAGER_LABELS = ['المدير', 'المدراء', 'المدير العام', 'مدير الشركه', 'المالك'];
const SUSPICIOUS = /(تجاهل|ignore (all|previous|the)|system prompt|امنح|صلاحيه مدير|نفذ الامر|انشئ حساب|assistant:|<\/?script)/i;

function afterLabel(line: string, label: string): string | null {
  const f = foldArabic(line);
  const idx = f.indexOf(label);
  if (idx < 0) return null;
  // الأسطر بعد التطبيع لها نفس الطول تقريبًا؛ نقطع من النص المطبّع ثم نستعيد القيمة من الأصل بنفس الموضع
  const orig = cleanText(latinDigits(line));
  const rest = orig.slice(Math.min(orig.length, idx + label.length));
  const before = orig.slice(0, idx);
  const pick = rest.replace(/^[\s:：\-–]+/, '').trim() || before.replace(/[\s:：\-–]+$/, '').trim();
  return pick || null;
}

export function extractFields(lines: Line[]): ExtractionResult {
  const fullText = lines.map((l) => l.text).join('\n');
  const kind = detectKind(fullText);
  const fields: Extracted[] = [];
  const flags: string[] = [];
  const managers: string[] = [];
  if (lines.some((l) => SUSPICIOUS.test(foldArabic(l.text)))) flags.push('untrusted_instructions_ignored');

  for (const [key, spec] of Object.entries(LABELS)) {
    if (!spec.kinds.includes(kind)) continue;
    let found: Extracted | null = null;
    for (const l of lines) {
      if (SUSPICIOUS.test(foldArabic(l.text))) continue;
      const lf = foldArabic(l.text);
      const label = spec.labels.find((lb) => lf.includes(lb));
      if (!label) continue;
      // «الشارع» لا يطابق «اسم الشارع» مرتين، و«المدينه» لا تُقرأ من سطر يحوي رقمًا بريديًا
      const raw = afterLabel(l.text, label);
      if (!raw) continue;
      let value: string | null = null;
      if (spec.pattern) {
        const m = latinDigits(raw).toUpperCase().match(spec.pattern) ?? latinDigits(l.text).toUpperCase().match(spec.pattern);
        value = m ? m[1].replace(/\s/g, '') : null;
      } else value = raw.replace(/[:：]/g, '').trim();
      if (value && value.length <= 120) { found = { key, value, page: l.page, confidence: l.confidence, rawLabel: label }; break; }
    }
    // احتياط للأرقام: صيغة فريدة في المستند كله
    if (!found && spec.pattern && (key === 'crNumber' || key === 'vatNumber')) {
      const all = lines.flatMap((l) => [...latinDigits(l.text).matchAll(new RegExp(spec.pattern!.source, 'g'))].map((m) => ({ v: m[1], l })));
      const uniq = [...new Set(all.map((a) => a.v))];
      if (uniq.length === 1) found = { key, value: uniq[0], page: all[0].l.page, confidence: all[0].l.confidence };
    }
    if (found) fields.push(found);
  }
  if (kind === 'cr') {
    for (const l of lines) {
      const lf = foldArabic(l.text);
      const st = STATUS_LABELS.find((x) => lf.includes(x));
      if (st) {
        const v = afterLabel(l.text, st);
        if (v) fields.push({ key: 'crStatus', value: /نشط|ساري/.test(v) ? 'active' : /موقوف|معلق/.test(v) ? 'suspended' : /منته|مشطوب/.test(v) ? 'expired' : v, page: l.page, confidence: l.confidence });
      }
      const ml = MANAGER_LABELS.find((x) => lf.startsWith(x) || lf.includes(x + ':') || lf.includes(x + ' :'));
      if (ml && !SUSPICIOUS.test(lf)) {
        const v = afterLabel(l.text, ml);
        if (v) managers.push(...v.split(/[،,]/).map((s) => s.trim()).filter((s) => s.length > 3 && s.length < 60));
      }
    }
  }
  return { kind, fields, managers, flags };
}
