/**
 * فهم الأسئلة الشائعة بقواعد ثابتة (بلا نموذج) لتقليل التكلفة والزمن:
 * طلبات التقارير، أسئلة أرقام الحساب، المحطات والتغطية، العملاء، مركز المساعدة، وخارج النطاق.
 * الأرقام دائمًا من أنظمة سيارة آب؛ هذا الملف يفهم الصياغة فقط.
 */
import { foldArabic, latinDigits } from '../util/arabic.js';
import type { Branch, HelpArticle, PortalUser, Station } from '../integrations/ports.js';
import type { Channel, Frequency } from './reports.js';

export const norm = (s: string) => foldArabic(latinDigits(String(s ?? '').slice(0, 500))).replace(/[ًٌٍَُِّْـ]/g, '').replace(/\s+/g, ' ').trim();

export const OUT_OF_SCOPE_REPLY = 'أقدر أساعدك في حسابك ومركباتك وتقاريرك وخدمات سيارة آب. وش تحتاج؟';

/** كلمات تدل على خدمات سيارة آب: أي منها يمنع اعتبار السؤال خارج النطاق */
const DOMAIN = /(سياره|سيارات|مركب|اسطول|سايق|سائق|سواق|وقود|بنزين|ديزل|ديزل|تعبي|تعبئه|عب|محط|حد|حدود|فرع|فروع|تقرير|تقارير|صرف|مصروف|لتر|ريال|محفظ|رصيد|فاتور|فواتير|تسجيل|سجل تجاري|ضريب|حساب|بوابه|مفتاح|سياره اب|syarah|عميل|عملاء|اشتراك|دعم|موظف|لوحه|تغطون|تغطي|منطقه|مدينه)/;
const OFF_TOPIC = /(طقس|الجو اليوم|مباراه|كوره|الهلال|النصر|الاتحاد|نكته|قصيده|شعر|طبخ|وصفه|اكله|فيلم|مسلسل|اغنيه|سياسه|انتخاب|ترجم|اكتب لي كود|برمجه|بايثون|رياضيات|عاصمه|تاريخ ميلاد|من انت|كم عمرك|تحبني|حظ|برج|سهم|اسهم|بيتكوين|عمله رقميه)/;
export function isOutOfScope(text: string) {
  const t = norm(text);
  if (!t) return false;
  if (DOMAIN.test(t)) return false;
  return OFF_TOPIC.test(t);
}

// ---------------- مركز المساعدة ----------------
export function matchHelp(text: string, articles: HelpArticle[]) {
  const t = norm(text);
  if (!/(كيف|وش الطريقه|طريقه|وين القى|وين الاقي|وش الاوراق|وش المطلوب|ابي اعرف كيف|شلون)/.test(t)) return null;
  let best: { a: HelpArticle; score: number } | null = null;
  for (const a of articles) {
    let score = 0;
    for (const k of a.keywords) {
      const words = norm(k).split(' ');
      const hit = words.filter((w) => t.includes(w)).length / words.length;
      score = Math.max(score, hit);
    }
    if (score >= 0.99 && (!best || score > best.score)) best = { a, score };
  }
  return best?.a ?? null;
}

// ---------------- أرقام الحساب ----------------
export type PeriodKey = 'today' | 'yesterday' | 'this_week' | 'last_week' | 'this_month' | 'last_month';
export function parsePeriod(t: string): PeriodKey | null {
  if (/(الشهر (اللي|الي|الذي) (راح|فات|طاف|قبل)|الشهر الماضي|الشهر السابق|الشهر الفائت)/.test(t)) return 'last_month';
  if (/(هذا الشهر|هالشهر|الشهر هذا|الشهر الحالي|من بدايه الشهر)/.test(t)) return 'this_month';
  if (/(الاسبوع (اللي|الي|الذي) (راح|فات|طاف|قبل)|الاسبوع الماضي|الاسبوع السابق)/.test(t)) return 'last_week';
  if (/(هذا الاسبوع|هالاسبوع|الاسبوع هذا|الاسبوع الحالي)/.test(t)) return 'this_week';
  if (/(امس|البارحه)/.test(t)) return 'yesterday';
  if (/(اليوم|هاليوم)/.test(t)) return 'today';
  return null;
}
export type AccountQuestion =
  | { kind: 'spend'; metric: 'total' | 'top_branch' | 'top_vehicle' | 'liters'; period: PeriodKey | null }
  | { kind: 'wallet' } | { kind: 'invoices' };
export function parseAccountQuestion(text: string): AccountQuestion | null {
  const t = norm(text);
  if (/(كم|وش|ايش|ابي|ابغى|عطني|اعرف)/.test(t) && /(رصيد|المحفظه)/.test(t) && !/(كيف|اشحن|شحن)/.test(t)) return { kind: 'wallet' };
  if (/(اخر|آخر|كم|وش|حاله|مستحق|عطني)/.test(t) && /(فاتوره|فواتير)/.test(t) && !/(وين|كيف)/.test(t)) return { kind: 'invoices' };
  const spend = /(صرف|صرفت|صرفنا|مصروف|المصاريف|استهلك|استهلاك|عبينا|عبيت|كلف|تكلفه|لتر)/.test(t);
  if (!spend || /(كيف|تقرير كل|ارسل|جدول)/.test(t)) return null;
  const period = parsePeriod(t);
  if (/(اي|أي|اكثر|اعلى|وش)\s*(فرع|الفروع)|فرع .*اكثر|الفرع (اللي|الي) صرف/.test(t)) return { kind: 'spend', metric: 'top_branch', period };
  if (/(اي|اكثر|اعلى|وش)\s*(مركبه|سياره|المركبات|السيارات)|(مركبه|سياره) .*اكثر/.test(t)) return { kind: 'spend', metric: 'top_vehicle', period };
  if (/(كم لتر|اللترات|كم عبينا)/.test(t)) return { kind: 'spend', metric: 'liters', period };
  if (/(كم|اجمالي|مجموع)/.test(t)) return { kind: 'spend', metric: 'total', period };
  return null;
}

// ---------------- التقارير المجدولة ----------------
export type ScheduleDraft = {
  frequency: Frequency | 'now' | null; weekday: number | null; monthday: number | null; time: string | null;
  scope: { type: 'account' } | { type: 'branches'; branchIds: string[] };
  recipients: { userId: string; channel: Channel | null }[];
  missing: string[];
};
const WD = [['الاحد', 'احد'], ['الاثنين', 'اثنين', 'الاثنين'], ['الثلاثاء', 'ثلاثاء', 'الثلاثا'], ['الاربعاء', 'اربعاء', 'الاربعا'], ['الخميس', 'خميس'], ['الجمعه', 'جمعه'], ['السبت', 'سبت']];
function weekdayOf(t: string) {
  for (let i = 0; i < WD.length; i++) if (WD[i].some((w) => new RegExp(`(^|\\s)(كل |يوم )?${w}(\\s|$|،|,)`).test(t))) return i;
  return null;
}
function timeOf(t: string) {
  const m = /(?:الساعه|ساعه|الساعة)?\s*(\d{1,2})(?::(\d{2}))?\s*(صباحا|صباح|الصبح|ص|مساء|مسا|المسا|م|الظهر|العصر|بالليل|الليل)?(?=\s|$|،|,)/.exec(t.replace(/(كل|يوم) \d{1,2} من/g, ''));
  if (!m || !/(الساعه|ساعه|صباح|الصبح|مساء|مسا|الظهر|العصر|الليل|:)/.test(m[0]) && !/الساعه/.test(t)) return null;
  let h = Number(m[1]); const mi = Number(m[2] ?? 0);
  const ap = m[3] ?? '';
  if (/(مساء|مسا|م$|العصر|الليل)/.test(ap) && h < 12) h += 12;
  if (/الظهر/.test(ap) && h < 12 && h !== 12) h = h < 5 ? h + 12 : h;
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}
function channelOf(t: string): Channel | null {
  if (/(واتساب|واتس|الواتس|whatsapp)/.test(t)) return 'whatsapp';
  if (/(ايميل|الايميل|الاميل|ايميلي|البريد|بريد|email|مييل)/.test(t)) return 'email';
  return null;
}
function branchesIn(t: string, branches: Branch[]) {
  return branches.filter((b) => {
    const n = foldArabic(b.name), short = n.replace(/^فرع\s*/, '');
    return t.includes(n) || new RegExp(`(^|\\s)(فرع |ب|ل)?${short}(\\s|$|،|,)`).test(t) || t.includes(b.code.toLowerCase());
  });
}
export function isReportRequest(text: string) {
  const t = norm(text);
  return /(تقرير|تقارير)/.test(t) && !/^(كيف|وش طريقه)/.test(t);
}
/** يحوّل الطلب إلى مسودة جدول أو أكثر؛ الناقص يُسأل عنه في بطاقة التأكيد */
export function parseReportRequest(text: string, ctx: { me: PortalUser; users: PortalUser[]; branches: Branch[] }): ScheduleDraft[] {
  const t = norm(text);
  const globalFreq: Frequency | 'now' | null =
    /(الحين|الان|هلا|حالا|دحين|توه)/.test(t) && !/كل/.test(t) ? 'now'
      : /(كل يوم|يومي|يوميا|كل صباح|كل مساء)/.test(t) ? 'daily'
        : /(كل شهر|شهري|شهريا|اول الشهر|بدايه الشهر|بدايه كل شهر|من كل شهر)/.test(t) ? 'monthly'
          : /(اسبوع|كل (الاحد|احد|الاثنين|اثنين|الثلاثاء|الاربعاء|الخميس|الجمعه|السبت))/.test(t) ? 'weekly' : null;
  const gWeekday = weekdayOf(t);
  const md = /(?:يوم|كل)\s*(\d{1,2})\s*(?:من|ب)?\s*(?:كل)?\s*(?:الشهر|شهر)/.exec(t);
  const gMonthday = md ? Number(md[1]) : /(اول الشهر|بدايه الشهر|بدايه كل شهر|اول كل شهر)/.test(t) ? 1 : null;
  const gTime = timeOf(t);
  // تقسيم الطلب: «…، وخلّ تقرير فرع جدة يوصل لمدير الفرع بالإيميل»
  const clauses = t.split(/،|,|\.|\s(?=و\s?(?:خل|خلي|ارسل|ابي|ابغى|تقرير))/).map((c) => c.trim()).filter(Boolean);
  const drafts: ScheduleDraft[] = [];
  const findUser = (c: string, branchIds: string[]) => {
    if (/(مدير|مديره|مسؤول)\s*(ال)?فرع/.test(c)) {
      const mgr = ctx.users.filter((u) => u.role === 'branch_manager' && Array.isArray(u.branchIds) && branchIds.length && branchIds.every((b) => (u.branchIds as string[]).includes(b)));
      return mgr.map((u) => u.id);
    }
    for (const u of ctx.users) { const first = foldArabic(u.name.split(' ')[0]); if (u.id !== ctx.me.id && first.length > 2 && new RegExp(`(^|\\s|ل)${first}(\\s|$)`).test(c)) return [u.id]; }
    if (/(لي|لنا|علي|عندي|جوالي|ايميلي|واتسابي)(\s|$|،)/.test(c) || /ارسل لي|ارسلي|ارسله لي|يوصلني/.test(c)) return [ctx.me.id];
    return [];
  };
  let lastFreq = globalFreq;
  for (const c of clauses) {
    if (!/(تقرير|تقارير|يوصل|ارسل|خل|خلي)/.test(c)) continue;
    const bs = branchesIn(c, ctx.branches).map((b) => b.id);
    const ch = channelOf(c);
    const ids = findUser(c, bs);
    const freq = (/(الحين|الان)/.test(c) ? 'now' : null) ?? lastFreq;
    const d: ScheduleDraft = {
      frequency: freq, weekday: freq === 'weekly' ? (weekdayOf(c) ?? gWeekday ?? 0) : null,
      monthday: freq === 'monthly' ? (gMonthday ?? 1) : null, time: timeOf(c) ?? gTime,
      scope: bs.length ? { type: 'branches', branchIds: bs } : { type: 'account' },
      recipients: (ids.length ? ids : [ctx.me.id]).map((userId) => ({ userId, channel: ch })),
      missing: [],
    };
    drafts.push(d);
  }
  if (!drafts.length) drafts.push({ frequency: globalFreq, weekday: globalFreq === 'weekly' ? gWeekday ?? 0 : null, monthday: globalFreq === 'monthly' ? gMonthday ?? 1 : null, time: gTime, scope: { type: 'account' }, recipients: [{ userId: ctx.me.id, channel: channelOf(t) }], missing: [] });
  for (const d of drafts) {
    if (!d.frequency) d.missing.push('frequency');
    if (d.frequency && d.frequency !== 'now' && !d.time) d.missing.push('time');
    if (d.frequency !== 'now' && d.recipients.some((r) => !r.channel)) d.missing.push('channel');
  }
  return drafts;
}

// ---------------- المحطات والتغطية والعملاء ----------------
const FUEL: [RegExp, string][] = [[/(ديزل|سولار|diesel)/, 'diesel'], [/(95|ممتاز|احمر)/, '95'], [/(91|اخضر)/, '91']];
const REGION_ALIASES: Record<string, string> = { الشرقيه: 'الشرقية', 'المنطقه الشرقيه': 'الشرقية', الغربيه: 'مكة المكرمة', الجنوب: 'عسير', القصيم: 'القصيم', 'منطقه الرياض': 'الرياض', تبوك: 'تبوك', عسير: 'عسير' };
export type PlaceMatch = { kind: 'district' | 'city' | 'region'; name: string; city?: string } | null;
export function matchPlace(text: string, stations: Station[]): PlaceMatch {
  const t = norm(text);
  for (const s of stations) if (s.district && new RegExp(`(^|\\s|ب|ل)${foldArabic(s.district)}(\\s|$|،|\\?|؟)`).test(t)) return { kind: 'district', name: s.district, city: s.city };
  for (const [k, v] of Object.entries(REGION_ALIASES)) if (t.includes(k) && !t.includes('مدينه ' + k)) {
    if (v === 'الرياض' && !/منطقه/.test(t)) break;
    return { kind: 'region', name: v };
  }
  const cities = [...new Set(stations.map((s) => s.city))].sort((a, b) => b.length - a.length);
  for (const c of cities) if (t.includes(foldArabic(c))) return { kind: 'city', name: c };
  return null;
}
/** مدن معروفة غير موجودة في الدليل (للرد بأن التغطية غير متاحة بدل «ما فهمت») */
const KNOWN_CITIES = ['ابها', 'نجران', 'جازان', 'حائل', 'الجوف', 'عرعر', 'سكاكا', 'الباحه', 'ينبع', 'رابغ', 'القريات', 'حفر الباطن', 'بيشه', 'الدوادمي', 'عنيزه', 'الرس', 'المجمعه', 'شروره', 'الوجه', 'ضباء', 'تيماء', 'العلا'];
export function unknownCity(text: string) { const t = norm(text); return KNOWN_CITIES.find((c) => t.includes(c)) ?? null; }

export type StationsQuery = { fuel: string | null; place: PlaceMatch; nearest: boolean };
export function parseStationsQuery(text: string, stations: Station[]): StationsQuery | null {
  const t = norm(text);
  if (!/(محطه|محطات|بنزينه|اعبي فيه|وين اعبي|وين اقرب|اقرب)/.test(t)) return null;
  if (/(كم محطه|كم عدد|عدد المحطات|تغطون|تغطي|موجودين في|عندكم في)/.test(t)) return null;
  const fuel = FUEL.find(([r]) => r.test(t))?.[1] ?? null;
  return { fuel, place: matchPlace(t, stations), nearest: /(اقرب|قريب|حولي|جنبي|حوالي)/.test(t) };
}
export function parseCoverageQuery(text: string, stations: Station[]) {
  const t = norm(text);
  if (!/(تغطون|تغطي|تغطيه|كم محطه|عدد المحطات|كم عدد المحطات|موجودين في|عندكم محطات|فيه محطات|انتشار|شبكه المحطات|الشبكه)/.test(t)) return null;
  return { place: matchPlace(t, stations), unknownCity: unknownCity(t) };
}
export function parseCustomersQuery(text: string) {
  const t = norm(text);
  if (!/(عملاء|عملائكم|زبائن|زباين|عميل)/.test(t) || !/(اكبر|ابرز|مين|من|اشهر|وش|قصص|نجاح)/.test(t)) return null;
  if (/(كم صرف|حسابي|فواتير)/.test(t)) return null;
  return { askedLargest: /(اكبر|اضخم)/.test(t) };
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371, r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
export const directionsUrl = (s: { lat: number; lng: number }) => `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}`;
