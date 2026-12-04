/**
 * تقليل البيانات قبل إرسالها لأي مزوّد نموذج (أساسي أو احتياطي):
 * - رموز التحقق والمفاتيح تُحذف نهائيًا.
 * - الجوال والبريد والسجل والرقم الضريبي والآيبان تُستبدل بمراجع مؤقتة.
 * - اللوحات تُستبدل بـ P1، P2… ويحتفظ الخادم بالجدول لإعادتها بعد الرد.
 */
import { latinDigits } from '../util/arabic.js';
import { parsePlate } from '../domain/plate.js';

export type Redaction = { text: string; plates: Map<string, string>; counts: Record<string, number> };

const RULES: [string, RegExp][] = [
  ['SECRET', /\b(sk-[A-Za-z0-9_-]{8,}|sk-ant-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g],
  ['EMAIL', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
  ['IBAN', /\bSA\d{2}[0-9A-Z]{18,22}\b/gi],
  ['VAT', /\b3\d{13}3\b/g],
  ['PHONE', /(?:\+?966|00966|0)?5\d{8}\b/g],
  ['CR', /\b[1-7]\d{9}\b/g],
  ['NATIONAL_ID', /\b[12]\d{9}\b/g],
];
/** أي رمز تحقق قريب من كلمة «رمز/كود/OTP» يُحذف بالكامل */
const OTP = /(رمز|الرمز|كود|الكود|otp|code|التحقق)\s*[:：]?\s*\d{4,8}/gi;
/** لوحة سعودية: ٣ حروف من حروف اللوحات (متباعدة أو ملاصقة للأرقام) + ١-٤ أرقام، أو صيغتها اللاتينية.
 *  نتجنب كلمات عادية مثل «لكل 500» بطلب حروف مفردة متباعدة أو ملاصقة للأرقام مباشرة. */
const L = '[ابحدرسصطعقكلمنهوىأإآةي]';
const PLATE = new RegExp([
  `(?:${L}\\s){2}${L}\\s*\\d{1,4}`, `${L}{3}\\d{1,4}`, `\\d{1,4}\\s*(?:${L}\\s){2}${L}(?!${L})`, `\\d{1,4}${L}{3}(?!${L})`,
  `\\b[A-Za-z]{3}\\s?-?\\s?\\d{1,4}\\b`, `\\b\\d{1,4}\\s?-?\\s?[A-Za-z]{3}\\b`,
].join('|'), 'g');
const NOT_PLATES = /^(SAR|LTR|USD|AED|KWD|DAY|PER)$/i;

export function redactForProvider(input: string): Redaction {
  let text = latinDigits(String(input ?? '')).slice(0, 1000);
  const counts: Record<string, number> = {};
  text = text.replace(OTP, (m) => { counts.OTP = (counts.OTP ?? 0) + 1; return m.replace(/\d{4,8}/, '[محذوف]'); });
  for (const [name, re] of RULES) {
    let n = 0;
    text = text.replace(re, () => { n++; return `[${name}_${n}]`; });
    if (n) counts[name] = n;
  }
  const plates = new Map<string, string>();
  text = text.replace(PLATE, (m) => {
    const p = parsePlate(m.trim());
    if (!p.ok || NOT_PLATES.test(m.replace(/[\d\s-]/g, ''))) return m;
    if (p.plate.letters.replace(/\s/g, '').length !== 3) return m;
    const ref = `P${plates.size + 1}`;
    plates.set(ref, p.plate.key);
    return ` ${ref} `;
  });
  if (plates.size) counts.PLATE = plates.size;
  return { text: text.replace(/\s{2,}/g, ' ').trim(), plates, counts };
}

/** فحص أخير: لا يغادر الخادم نص فيه رقم جوال أو بريد أو رمز تحقق */
export function assertClean(s: string) {
  const bad = /(?:\+?966|0)5\d{8}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|sk-[A-Za-z0-9]/.test(s);
  if (bad) throw new Error('outbound_payload_not_redacted');
}
