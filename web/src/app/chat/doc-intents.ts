/**
 * قواعد بسيطة لفهم «الورقة عند شخص ثاني» من النص الحر قبل إرسال الرسالة للمساعد.
 * مثال: «الشهادة عند المحاسب»، «السجل مع شريكي»، «اطلب العنوان الوطني من صاحبه».
 */
export type DocKind = 'cr' | 'vat' | 'address' | 'authorization';
const fold = (s: string) => s.replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ًٌٍَُِّْـ]/g, '').toLowerCase();

const HOLDER = /(عند|مع|لدي|لدى)\s+(ال)?(محاسب|مكتب|شريك|مدير|صاحب|موظف|مالك|استشاري|مسؤول|مسوول|ابوي|اخوي|الوالد|اخوي)/;
const ASK = /(اطلب|ارسل|ابعث|رسل|ودّ?ي|شارك)\S*\s+.*(ورقه|الورقه|شهاده|المستند|مستند|رابط|السجل|العنوان|التفويض)/;
const FROM_OWNER = /(من\s+صاحب|من\s+المحاسب|من\s+الشريك|من\s+المكتب)/;
const NOT_WITH_ME = /(مو|ما|مب|ليست|ليس)\s+(عندي|معي|معاي)/;

export function kindFromText(t: string): DocKind | null {
  const f = fold(t);
  if (/(ضريب|vat|القيمه المضافه)/.test(f)) return 'vat';
  if (/(تفويض)/.test(f)) return 'authorization';
  if (/(عنوان|وطني)/.test(f)) return 'address';
  if (/(سجل)/.test(f)) return 'cr';
  return null;
}

/** null إذا لم تكن الرسالة عن طلب ورقة من شخص آخر */
export function detectDocRequest(text: string): { kind: DocKind | null } | null {
  const f = fold(text);
  const docWord = /(شهاده|ورقه|اوراق|سجل|عنوان|تفويض|مستند|ضريب)/.test(f);
  const hit = HOLDER.test(f) || FROM_OWNER.test(f) || (ASK.test(f) && /(صاحب|محاسب|شريك|مكتب|رابط)/.test(f)) || (NOT_WITH_ME.test(f) && docWord);
  if (!hit || !docWord) return null;
  return { kind: kindFromText(text) };
}
