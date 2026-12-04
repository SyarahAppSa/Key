import { latinDigits, cleanText } from '../util/arabic.js';

/** قواعد التسجيل المحاكية للنظام الحالي — تُستبدل بقواعد خدمة التسجيل الفعلية عند الربط */
export function normalizeDigits(s: string) {
  return latinDigits(cleanText(s)).replace(/[\s\-–]/g, '');
}
export function normalizeSaudiMobile(input: string): string | null {
  let d = latinDigits(String(input ?? '')).replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('966')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  return /^5\d{8}$/.test(d) ? '+966' + d : null;
}
export function isValidCR(v: string) {
  return /^[1-7]\d{9}$/.test(v);
}
export function isValidVAT(v: string) {
  return /^3\d{13}3$/.test(v);
}
export function normalizeEmail(v: string): string | null {
  const e = cleanText(String(v ?? '')).toLowerCase();
  return /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(e) && e.length <= 254 ? e : null;
}
export const addressRules = {
  shortCode: (v: string) => /^[A-Z]{4}\d{4}$/.test(v),
  buildingNo: (v: string) => /^\d{4}$/.test(v),
  postalCode: (v: string) => /^\d{5}$/.test(v),
  additionalNo: (v: string) => /^\d{4}$/.test(v),
};
