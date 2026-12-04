/**
 * «ساعدني هنا»: جملة واحدة ثابتة لكل خطوة أو حقل (بلا استدعاء نموذج)، مع إبراز العنصر المقصود في الشاشة نفسها.
 */
export type HelpTip = { text: string; target: string };

export const STEP_HELP: Record<string, HelpTip> = {
  upload: { text: 'ارفع السجل التجاري وشهادة الضريبة والعنوان الوطني، PDF أو صور، ولو كانت كلها في ملف واحد نفرزها لك.', target: '[data-help="upload-start"]' },
  processing: { text: 'نقرأ أوراقك الآن، وتقدر تكمل رفع أو تصوير الباقي بنفس الوقت.', target: '[data-help="upload-list"]' },
  verify_phone: { text: 'اكتب الرمز المكوّن من ٦ أرقام اللي وصلك على جوالك، وإذا ما وصل اضغط «أعد إرسال الرمز».', target: '[data-testid="otp-input"]' },
  verify_email: { text: 'اكتب الرمز اللي وصلك على بريدك الإلكتروني.', target: '[data-testid="otp-email-input"]' },
  submit: { text: 'نفتح حسابك الآن عبر خدمة التسجيل، انتظر ثواني.', target: '.card' },
  submitting: { text: 'نفتح حسابك الآن عبر خدمة التسجيل، انتظر ثواني.', target: '.card' },
  first_vehicle: { text: 'اكتب رقم اللوحة وسياسة الوقود بجملة مثل «ديزل، ٦٠ لتر يوميًا»، وتراجعها قبل الحفظ.', target: '[data-testid="plate"]' },
  pending_review: { text: 'طلبك عند فريق التحقق، ويوصلك إشعار عند التفعيل.', target: '.card' },
  existing_account: { text: 'لهذه المنشأة حساب قائم، ادخل البوابة أو استرجع الوصول.', target: '.card' },
  done: { text: 'حسابك جاهز؛ تقدر تستورد أسطولك من Excel أو تضيف مركبة أو سائق.', target: '.card' },
};

export const FIELD_HELP: Record<string, string> = {
  companyName: 'اسم المنشأة كما هو مكتوب في السجل التجاري.',
  crNumber: 'رقم السجل التجاري ١٠ أرقام، تلقاه أعلى السجل.',
  vatNumber: 'الرقم الضريبي ١٥ رقمًا يبدأ وينتهي بـ٣، تلقاه في شهادة التسجيل الضريبي.',
  addrShortCode: 'العنوان المختصر ٤ أحرف و٤ أرقام، في وثيقة العنوان الوطني.',
  addrBuildingNo: 'رقم المبنى ٤ أرقام من وثيقة العنوان الوطني.',
  addrStreet: 'اسم الشارع من وثيقة العنوان الوطني.',
  addrDistrict: 'اسم الحي من وثيقة العنوان الوطني.',
  addrCity: 'المدينة من وثيقة العنوان الوطني.',
  addrPostalCode: 'الرمز البريدي ٥ أرقام من وثيقة العنوان الوطني.',
  addrAdditionalNo: 'الرقم الإضافي ٤ أرقام من وثيقة العنوان الوطني.',
  email: 'بريد المنشأة اللي توصله إشعارات الحساب.',
  phone: 'جوال سعودي يبدأ بـ05، نرسل عليه رمز التحقق.',
  repName: 'اسم اللي يسجّل عن المنشأة؛ لازم يكون مديرًا في السجل أو عنده خطاب تفويض.',
};

/** إبراز عنصر في الشاشة الحالية وتمريره للعرض */
export function highlight(selector: string) {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return false;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('mft-hl'); void el.offsetWidth; el.classList.add('mft-hl');
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.focus({ preventScroll: true });
  setTimeout(() => el.classList.remove('mft-hl'), 3000);
  return true;
}
