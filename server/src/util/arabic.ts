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
/** مقارنة أسماء المنشآت دون الكلمات العامة */
export function sameCompanyName(a: string, b: string) {
  const strip = (s: string) =>
    foldArabic(s)
      .replace(/\b(شركه|مؤسسه|ذات المسووليه المحدوده|المحدوده|للتجاره)\b/g, ' ')
      .replace(/[^\p{L}\p{N}]+/gu, '');
  return strip(a) === strip(b);
}
