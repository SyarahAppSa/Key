const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** تحويل الأرقام العربية/الفارسية إلى لاتينية */
export function latinDigits(s: string) {
  return s.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));
}
export function arabicDigits(s: string | number) {
  return String(s).replace(/[0-9]/g, (d) => AR_DIGITS[Number(d)]);
}
/** إزالة علامات الاتجاه والتطويل والتشكيل وتوحيد المسافات */
export function cleanText(s: string) {
  return s
    .normalize('NFKC')
    .replace(/[‎‏‪-‮⁦-⁩؜﻿]/g, '')
    .replace(/ـ/g, '')
    .replace(/[ً-ْ]/g, '')
    .replace(/[ \t ]+/g, ' ')
    .trim();
}
/** صيغة مقارنة مرنة: توحيد الهمزات والتاء المربوطة والياء */
export function foldArabic(s: string) {
  return cleanText(latinDigits(s))
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase();
}
/** مقارنة أسماء المنشآت دون الشكل القانوني والكلمات العامة: متطابقة إن كانت كلمات أحدهما ضمن الآخر */
export function sameCompanyName(a: string, b: string) {
  const tokens = (s: string) =>
    foldArabic(s)
      .replace(/(شركه شخص واحد|شخص واحد|ذات المسووليه المحدوده|ذات مسووليه محدوده|مساهمه مقفله|مساهمه مبسطه|مساهمه|المحدوده|محدوده|فرع)/g, ' ')
      .replace(/\b(co|company|ltd|llc|est|corp|inc|limited)\b\.?/g, ' ')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .filter((w) => w && !['شركه', 'موسسه', 'مصنع', 'مكتب'].includes(w));
  const ta = tokens(a), tb = tokens(b);
  if (!ta.length || !tb.length) return false;
  if (ta.join('') === tb.join('')) return true;
  const [small, big] = ta.length <= tb.length ? [ta, new Set(tb)] : [tb, new Set(ta)];
  return small.length >= 2 && small.every((w) => big.has(w));
}
