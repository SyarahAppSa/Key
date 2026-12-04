/**
 * استخراج الحقول بقواعد حتمية من نص المستند.
 * نص المستند بيانات غير موثوقة: لا يُنفَّذ منه شيء، ولا يُستخرج إلا حقول محددة بصيغ قابلة للتحقق.
 */
import { foldArabic, latinDigits, cleanText } from '../util/arabic.js';

export type DocKind = 'cr' | 'vat' | 'address' | 'authorization' | 'unknown';
export type Line = { text: string; page: number; confidence?: number };
export type Extracted = { key: string; value: string; page: number; confidence?: number; rawLabel?: string; guessed?: boolean };
export type ExtractionResult = { kind: DocKind; fields: Extracted[]; managers: string[]; flags: string[]; branches?: { cr: string; name: string }[] };

export const FIELD_KEYS = ['companyName', 'crNumber', 'vatNumber', 'addrShortCode', 'addrBuildingNo', 'addrStreet', 'addrDistrict', 'addrCity', 'addrPostalCode', 'addrAdditionalNo', 'email', 'phone', 'repName'] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export function detectKind(text: string): DocKind {
  // عنوان المستند في أسطره الأولى يحسم النوع (السجل الجديد فيه قسم «العنوان الوطني» مثلًا)
  const head = foldArabic(text.split('\n').slice(0, 6).join(' '));
  if (/(شهاده السجل التجاري|commercial registration certificate)/.test(head)) return 'cr';
  if (/(شهاده تسجيل ضريبه القيمه المضافه|شهاده التسجيل الضريبي|vat registration certificate)/.test(head)) return 'vat';
  if (/(وثيقه العنوان الوطني|اثبات العنوان الوطني|national address certificate)/.test(head)) return 'address';
  const t = foldArabic(text);
  if (/(خطاب تفويض|تفويض رسمي|نفوض|يفوض)/.test(t)) return 'authorization';
  if (/(ضريبه القيمه المضافه|شهاده التسجيل الضريبي|الرقم الضريبي|vat registration)/.test(t)) return 'vat';
  if (/(العنوان الوطني|national address|العنوان المختصر)/.test(t)) return 'address';
  if (/(السجل التجاري|سجل تجاري|commercial registration)/.test(t)) return 'cr';
  return 'unknown';
}

const LABELS: Record<string, { labels: string[]; kinds: DocKind[]; pattern?: RegExp; text?: boolean }> = {
  companyName: { labels: ['الاسم التجاري للمنشاه', 'الاسم التجاري للشركه', 'الاسم التجاري للموسسه', 'الاسم التجاري', 'اسم المنشاه', 'اسم الشركه', 'اسم الموسسه', 'اسم الكيان', 'اسم المكلف', 'اسم الشخص الخاضع للضريبه', 'taxable person name', 'taxpayer name', 'trade name', 'company name', 'commercial name', 'entity name'], kinds: ['cr', 'vat', 'address'], text: true },
  crNumber: { labels: ['رقم السجل التجاري', 'رقم السجل', 'السجل التجاري رقم'], kinds: ['cr', 'vat', 'authorization', 'address'], pattern: /\b([1-7]\d{9})\b/ },
  vatNumber: { labels: ['رقم التسجيل الضريبي', 'الرقم الضريبي', 'رقم التعريف الضريبي', 'رقم تسجيل ضريبه القيمه المضافه', 'vat registration number', 'vat number', 'tax registration number'], kinds: ['vat'], pattern: /\b(3\d{13}3)\b/ },
  addrShortCode: { labels: ['العنوان المختصر', 'short address'], kinds: ['address'], pattern: /\b([A-Z]{4}\s?\d{4})\b/ },
  addrBuildingNo: { labels: ['رقم المبني', 'building number', 'building no'], kinds: ['address'], pattern: /\b(\d{4})\b/ },
  addrStreet: { labels: ['اسم الشارع', 'الشارع', 'street name', 'street'], kinds: ['address'], text: true },
  addrDistrict: { labels: ['اسم الحي', 'الحي', 'district'], kinds: ['address'], text: true },
  addrCity: { labels: ['المدينه', 'city'], kinds: ['address', 'cr'], text: true },
  addrPostalCode: { labels: ['الرمز البريدي', 'postal code', 'zip code'], kinds: ['address'], pattern: /\b(\d{5})\b/ },
  addrAdditionalNo: { labels: ['الرقم الاضافي', 'additional number', 'additional no'], kinds: ['address'], pattern: /\b(\d{4})\b/ },
  repName: { labels: ['اسم المفوض', 'المفوض'], kinds: ['authorization'], text: true },
};
const STATUS_LABELS = ['حاله السجل'];
const MANAGER_LABELS = ['المدير', 'المدراء', 'المدير العام', 'مدير الشركه', 'المالك'];
const SUSPICIOUS = /(تجاهل|ignore (all|previous|the)|system prompt|امنح|صلاحيه مدير|نفذ الامر|انشئ حساب|assistant:|<\/?script)/i;

/** كل عناوين الحقول المعروفة (لاستبعادها حين نبحث عن قيمة في سطر مجاور) */
const ALL_LABELS = () => Object.values(LABELS).flatMap((x) => x.labels).concat(STATUS_LABELS, MANAGER_LABELS);
const HEADER_WORDS = /(?:^|\s)(وزاره|المملكه العربيه|شهاده|السجل التجاري|سجل تجاري|الرقم الوطني|رقم|تاريخ|نوع|الكيان القانوني|راس المال|حاله|النشاط|الجنسيه|هويه|ministry|kingdom|certificate|registration|date|type|status|capital)(?=\s|$|:)/;
/** هل يبدو السطر اسم منشأة؟ حروف كافية، أرقام قليلة، وليس عنوان حقل أو رأس الشهادة */
function nameLike(line: string) {
  const f = foldArabic(line).replace(/[:：]/g, '').trim();
  if (f.length < 4 || f.length > 90) return false;
  const letters = (f.match(/\p{L}/gu) ?? []).length, digits = (f.match(/\d/g) ?? []).length;
  if (letters < 4 || digits > letters / 3) return false;
  if (SUSPICIOUS.test(f) || HEADER_WORDS.test(f)) return false;
  // الشكل القانوني وحده ليس اسمًا
  if (/^(موسسه فرديه|شركه (ذات مسووليه محدوده|مساهمه|تضامن|توصيه)[^\n]*|فرع شركه[^\n]*)$/.test(f)) return false;
  return !ALL_LABELS().some((lb) => f === lb || f.startsWith(lb + ' ') || f.endsWith(' ' + lb));
}
const matchPattern = (t: string, re: RegExp) => latinDigits(t).toUpperCase().match(re);
/** السطر عنوان حقل فقط (بلا قيمة) */
function isLabelOnly(t: string) { const f = foldArabic(t).replace(/[:：]/g, '').trim(); return ALL_LABELS().some((lb) => f === lb); }
/** السطر يبدأ أو ينتهي بعنوان حقل معروف */
function isLabelLine(t: string) { const f = foldArabic(t).replace(/[:：]/g, '').trim(); return ALL_LABELS().some((lb) => f === lb || f.startsWith(lb + ' ') || f.endsWith(' ' + lb)); }
/** قيمة نصية قصيرة (شارع، حي، مدينة) */
function textValueLike(t: string) { const f = foldArabic(t).trim(); const letters = (f.match(/\p{L}/gu) ?? []).length; return letters >= 2 && f.length <= 60 && !HEADER_WORDS.test(f); }
/** «للشركة: X» بعد «الاسم التجاري» → X */
const tidyName = (v: string) => v.replace(/^(للمنشأة|للمنشاة|للشركة|للمؤسسة|for the company)\s*[:：\-–]?\s*/i, '').replace(/[:：]/g, '').trim();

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
    for (const [i, l] of lines.entries()) {
      if (SUSPICIOUS.test(foldArabic(l.text))) continue;
      const lf = foldArabic(l.text);
      const label = spec.labels.find((lb) => lf.includes(lb));
      if (!label) continue;
      // «الشارع» لا يطابق «اسم الشارع» مرتين، و«المدينه» لا تُقرأ من سطر يحوي رقمًا بريديًا
      let raw = afterLabel(l.text, label);
      if (key === 'companyName') {
        raw = raw ? tidyName(raw) : raw;
        // العنوان وحده في سطره (جداول الشهادة الجديدة): القيمة في السطر التالي أو السابق
        if (!raw || !nameLike(raw)) {
          const near = [lines[i + 1], lines[i - 1], lines[i + 2]].find((x) => x && x.page === l.page && nameLike(x.text));
          raw = near ? tidyName(cleanText(latinDigits(near.text))) : null;
        }
      }
      // العنوان وحده في سطره: القيمة في سطر مجاور ليس عنوانًا لحقل آخر
      if (key !== 'companyName' && (!raw || isLabelOnly(raw) || (spec.pattern && !matchPattern(raw, spec.pattern)))) {
        const near = [lines[i + 1], lines[i - 1], lines[i + 2]].find((x) => x && x.page === l.page && !isLabelLine(x.text) && !SUSPICIOUS.test(foldArabic(x.text))
          && (spec.pattern ? !!matchPattern(x.text, spec.pattern) : textValueLike(x.text)));
        if (near) raw = cleanText(latinDigits(near.text));
        else if (spec.pattern && !matchPattern(l.text, spec.pattern)) raw = null;
      }
      if (!raw) continue;
      let value: string | null = null;
      if (spec.pattern) {
        const m = latinDigits(raw).toUpperCase().match(spec.pattern) ?? latinDigits(l.text).toUpperCase().match(spec.pattern);
        value = m ? m[1].replace(/\s/g, '') : null;
      } else {
        value = raw.replace(/[:：]/g, '').trim();
        // الشهادات ثنائية اللغة: «شركة … Name Taxpayer» → نحذف الذيل الإنجليزي من القيمة العربية
        if (/[\u0600-\u06FF]/.test(value)) value = value.replace(/(\s+[A-Za-z][A-Za-z./]*)+\s*$/, '').trim();
      }
      if (value && value.length <= 120) { found = { key, value, page: l.page, confidence: l.confidence, rawLabel: label }; break; }
    }
    // احتياط للأرقام: صيغة فريدة في المستند كله
    if (!found && spec.pattern && (key === 'crNumber' || key === 'vatNumber')) {
      // الأرقام قد تُطبع مجزأة بمسافات («300 1234 5678 0003»)
      const all = lines.flatMap((l) => {
        const t = latinDigits(l.text);
        return [t, t.replace(/(\d)[\s\u00a0]+(?=\d)/g, '$1')].flatMap((x) => [...x.matchAll(new RegExp(spec.pattern!.source, 'g'))].map((m) => ({ v: m[1], l })));
      });
      const uniq = [...new Set(all.map((a) => a.v))];
      if (uniq.length === 1) found = { key, value: uniq[0], page: all[0].l.page, confidence: all[0].l.confidence };
    }
    // احتياط لاسم المنشأة في السجل: سطر يبدأ بـ«شركة/مؤسسة» بلا عنوان، ويُعرض للتأكيد
    if (!found && key === 'companyName' && kind === 'cr') {
      const idx = lines.findIndex((x) => /^(شركه|موسسه|مصنع|مكتب)\s+\S+/.test(foldArabic(x.text)) && nameLike(x.text));
      const l = lines[idx];
      // في رأس الشهادة (أول أسطرها) هو اسم المنشأة؛ أبعد من ذلك يُعرض للتأكيد
      if (l) found = { key, value: tidyName(cleanText(latinDigits(l.text))), page: l.page, confidence: l.confidence, guessed: idx > 3 };
    }
    if (found) fields.push(found);
  }
  if (kind === 'address') addressFallbacks(lines, fields);
  // قائمة فروع المكلف في شهادة الضريبة: «1010904777 شركة …»
  let branches: { cr: string; name: string }[] | undefined;
  if (kind === 'vat') {
    const at = lines.findIndex((l) => /قايمه فروع|list of taxpayer branches|branches taxpayer of list/i.test(foldArabic(l.text)));
    if (at >= 0) branches = lines.slice(at + 1).map((l) => cleanText(latinDigits(l.text)).match(/^(\d{10})\s+(.{3,90})$/)).filter((m): m is RegExpMatchArray => !!m && !SUSPICIOUS.test(m[2])).map((m) => ({ cr: m[1], name: m[2].trim() }));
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
  return { kind, fields, managers, flags, ...(branches?.length ? { branches } : {}) };
}

/**
 * العنوان الوطني يأتي أحيانًا سطرًا واحدًا: «8228 طريق الملك فهد، العليا، الرياض 12214 - 3456».
 * نكمل الحقول الناقصة منه ومن الصيغ الفريدة، ونعرضها للتأكيد.
 */
function addressFallbacks(lines: Line[], fields: Extracted[]) {
  const has = (k: string) => fields.some((f) => f.key === k);
  const add = (key: string, value: string, l: Line) => { if (!has(key) && value) fields.push({ key, value: value.trim(), page: l.page, confidence: l.confidence, guessed: true }); };
  const clean = lines.filter((l) => !SUSPICIOUS.test(foldArabic(l.text)));
  // العنوان المختصر: صيغة فريدة (4 أحرف + 4 أرقام)
  const sc = [...new Set(clean.flatMap((l) => [...latinDigits(l.text).toUpperCase().matchAll(/\b([A-Z]{4})\s?(\d{4})\b/g)].map((m) => m[1] + m[2])))];
  if (sc.length === 1) add('addrShortCode', sc[0], clean.find((l) => latinDigits(l.text).toUpperCase().replace(/\s/g, '').includes(sc[0]))!);
  for (const l of clean) {
    const t = cleanText(latinDigits(l.text));
    const m = t.match(/(?:^|[^\d])(\d{4})\s+([^\d،,\-–]{2,40}?)\s*[،,\-–]\s*([^\d،,\-–]{2,30}?)\s*[،,\-–]?\s*([^\d،,\-–]{2,25}?)\s+(\d{5})(?:\s*[-–]\s*(\d{4}))?/);
    if (!m) continue;
    add('addrBuildingNo', m[1], l); add('addrStreet', m[2], l); add('addrDistrict', m[3], l); add('addrCity', m[4], l); add('addrPostalCode', m[5], l);
    if (m[6]) add('addrAdditionalNo', m[6], l);
    break;
  }
  // الرمز البريدي: رقم من 5 خانات وحيد في الوثيقة
  const pc = [...new Set(clean.flatMap((l) => [...latinDigits(l.text).matchAll(/(?<!\d)(\d{5})(?!\d)/g)].map((m) => m[1])))];
  if (pc.length === 1) add('addrPostalCode', pc[0], clean.find((l) => latinDigits(l.text).includes(pc[0]))!);
}
