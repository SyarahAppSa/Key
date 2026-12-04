import { latinDigits, cleanText } from '../util/arabic.js';

/** حروف اللوحات السعودية ومقابلها اللاتيني المعتمد */
const AR_TO_LAT: Record<string, string> = {
  ا: 'A', ب: 'B', ح: 'J', د: 'D', ر: 'R', س: 'S', ص: 'X', ط: 'T', ع: 'E', ق: 'G', ك: 'K', ل: 'L', م: 'Z', ن: 'N', ه: 'H', و: 'U', ى: 'V',
};
const LAT_TO_AR = Object.fromEntries(Object.entries(AR_TO_LAT).map(([a, l]) => [l, a]));
const AR_VARIANTS: Record<string, string> = { أ: 'ا', إ: 'ا', آ: 'ا', ة: 'ه', ي: 'ى', ئ: 'ى' };

export type Plate = { key: string; letters: string; digits: string; display: string; latin: string };
export type PlateResult = { ok: true; plate: Plate } | { ok: false; error: string };

/**
 * يوحّد اللوحة لكشف التكرار: «أ ب ح ١٢٣٤» = «ABJ 1234» = «1234 ا ب ح» → المفتاح ABJ1234
 */
export function parsePlate(input: string): PlateResult {
  const s = latinDigits(cleanText(String(input ?? ''))).toUpperCase().replace(/[\s\-_|.]/g, '');
  if (!s) return { ok: false, error: 'رقم اللوحة مطلوب' };
  const digits = s.replace(/[^0-9]/g, '');
  const rawLetters = s.replace(/[0-9]/g, '');
  if (!digits) return { ok: false, error: 'اللوحة تحتاج أرقامًا' };
  // الأرقام متصلة في طرف واحد من اللوحة (قبل الحروف أو بعدها)
  if (!/^(\D+\d+|\d+\D+|\d+)$/.test(s)) return { ok: false, error: 'صيغة اللوحة غير صحيحة' };
  let latin = '';
  for (const ch of rawLetters) {
    const ar = AR_VARIANTS[ch] ?? ch;
    if (AR_TO_LAT[ar]) latin += AR_TO_LAT[ar];
    else if (LAT_TO_AR[ch]) latin += ch;
    else return { ok: false, error: `الحرف «${ch}» غير مستخدم في اللوحات` };
  }
  if (latin.length < 1 || latin.length > 3) return { ok: false, error: 'اللوحة تحتوي من حرف إلى ثلاثة أحرف' };
  if (digits.length < 1 || digits.length > 4) return { ok: false, error: 'اللوحة تحتوي من رقم إلى أربعة أرقام' };
  const arLetters = [...latin].map((l) => LAT_TO_AR[l]).join(' ');
  return {
    ok: true,
    plate: { key: latin + digits, letters: arLetters, digits, latin: `${latin} ${digits}`, display: `${arLetters} ${digits}` },
  };
}
