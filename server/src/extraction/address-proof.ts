/**
 * قارئ «إثبات العنوان الوطني» (Address Proof) الصادر من سبل.
 * الوثيقة صورة ممسوحة، وأرقامها داخل مربعات بحدود رمادية تُربك القراءة الآلية.
 * الحل: نزيل الرمادي (نُبقي الحبر الداكن فقط) بعدة عتبات، ونقرأ كل نسخة، ثم نصوّت على كل قيمة
 * ونتحقق منها تقاطعيًا (رقم المبنى مكرر، وأرقام العنوان المختصر = رقم المبنى، والرمز البريدي مكرر).
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Extracted } from './rules.js';
import { foldArabic } from '../util/arabic.js';

export function isAddressProof(text: string) {
  const t = foldArabic(text);
  return /(address proof|address details|short address|اثبات عنوان|تفاصيل العنوان)/.test(t) && /(العنوان الوطني|national address)/.test(t);
}

const run = (cmd: string, args: string[], timeout = 60_000) =>
  new Promise<string>((res, rej) => execFile(cmd, args, { timeout, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, OMP_THREAD_LIMIT: '1' } }, (e, out) => (e ? rej(e) : res(out))));

/** صورة رمادية PGM (P5): نُبقي ما هو أغمق من العتبة */
export function thresholdPgm(pgm: Buffer, t: number): Buffer {
  let i = 0; const f: string[] = [];
  const ws = (c: number) => c === 32 || c === 10 || c === 13 || c === 9;
  while (f.length < 4) {
    while (ws(pgm[i])) i++;
    if (pgm[i] === 35) { while (pgm[i] !== 10) i++; continue; }
    let s = ''; while (!ws(pgm[i])) s += String.fromCharCode(pgm[i++]); f.push(s);
  }
  i++;
  const w = Number(f[1]), h = Number(f[2]);
  if (f[0] !== 'P5' || !w || !h) throw new Error('bad pgm');
  const px = pgm.subarray(i), o = Buffer.alloc(w * h);
  for (let k = 0; k < w * h; k++) o[k] = px[k] < t ? 0 : 255;
  return Buffer.concat([Buffer.from(`P5\n${w} ${h}\n255\n`), o]);
}

const LATIN_WL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 ./';
const THRESHOLDS = [110, 120, 135];

/** يقرأ الصفحة الأولى من PDF: نسخ إنجليزية بعدة عتبات ونسخة عربية */
export async function ocrAddressProof(pdf: Buffer): Promise<{ latin: string[]; arabic: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mft-na-'));
  try {
    const f = path.join(dir, 'in.pdf');
    await fs.writeFile(f, pdf, { mode: 0o600 });
    await run('pdftoppm', ['-r', '300', '-gray', '-f', '1', '-l', '1', f, path.join(dir, 'g')]);
    const g = (await fs.readdir(dir)).find((x) => x.startsWith('g') && x.endsWith('.pgm'));
    if (!g) throw new Error('no page');
    const pgm = await fs.readFile(path.join(dir, g));
    const files = await Promise.all(THRESHOLDS.map(async (t) => { const p = path.join(dir, `t${t}.pgm`); await fs.writeFile(p, thresholdPgm(pgm, t), { mode: 0o600 }); return p; }));
    const [latin, arabic] = await Promise.all([
      Promise.all(files.map((p) => run('tesseract', [p, '-', '-l', 'eng', '--psm', '6', '-c', `tessedit_char_whitelist=${LATIN_WL}`]))),
      run('tesseract', [files[1], '-', '-l', 'ara+eng', '--psm', '6']),
    ]);
    return { latin, arabic };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

// ---------- التحليل (دالة نقية قابلة للاختبار) ----------
const toDigit = (c: string) => ({ O: '0', o: '0', D: '0', Q: '0', S: '5', s: '5', I: '1', l: '1', i: '1', '|': '1', Z: '2', z: '2', B: '8', G: '6', b: '6', g: '9', q: '9', A: '4', T: '7' } as Record<string, string>)[c] ?? c;
const toLetter = (c: string) => ({ '0': 'O', '8': 'B', '5': 'S', '1': 'I', '2': 'Z', '6': 'G', '4': 'A', '7': 'T' } as Record<string, string>)[c] ?? c.toUpperCase();

/** رموز المربعات: كلمة من حرف واحد (أو حرفين متكررين مثل «oO» و«Ss») */
function boxTokens(line: string) {
  return line.split(/\s+/).map((t) => t.replace(/[.,]+$/, '')).map((t) => {
    if (t.length === 1 && /[A-Za-z0-9|]/.test(t)) return t;
    if (t.length === 2 && t[0].toLowerCase() === t[1].toLowerCase()) return t[1];
    return null;
  });
}
/** سلاسل متتالية من المربعات (تنقطع عند الكلمات) */
function runs(line: string) {
  const out: string[][] = []; let cur: string[] = [];
  for (const t of boxTokens(line)) { if (t) cur.push(t); else { if (cur.length) out.push(cur); cur = []; } }
  if (cur.length) out.push(cur);
  return out;
}
const digitsRun = (r: string[]) => r.map(toDigit).join('');
const vote = (xs: (string | undefined | null)[]) => {
  const c = new Map<string, number>();
  for (const x of xs) if (x) c.set(x, (c.get(x) ?? 0) + 1);
  const best = [...c].sort((a, b) => b[1] - a[1])[0];
  return best ? { value: best[0], votes: best[1] } : null;
};

type Rows = { short?: string; building: string[]; street?: string; secondary: string[]; districtEn?: string; postal: string[]; cityEn?: string };

function rowsOf(text: string): Rows | null {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const start = lines.findIndex((l) => /address\s*details/i.test(l));
  const r: Rows = { building: [], secondary: [], postal: [] };
  let i = lines.findIndex((l, k) => k > start && /short/i.test(l));
  if (i < 0) return null;
  // العنوان المختصر: 4 أحرف + 4 أرقام بعد كلمة Short
  const sr = runs(lines[i].replace(/^.*?short\s+\S+/i, '')).find((x) => x.length >= 8);
  if (sr) r.short = sr.slice(0, 4).map(toLetter).join('') + digitsRun(sr.slice(4, 8));
  // الصف التالي: رقم المبنى (مرتين) والشارع
  const next = () => { i++; while (i < lines.length && !runs(lines[i]).some((x) => x.length >= 4) && !/\b\d{5}\b/.test(lines[i])) i++; return lines[i] ?? ''; };
  const b = next();
  r.building = runs(b).filter((x) => x.length === 4).map(digitsRun);
  r.street = b.match(/\bNo\.?\s?(\d{1,4})\b/i)?.[1];
  const s = next();
  r.secondary = runs(s).filter((x) => x.length === 4).map(digitsRun);
  r.districtEn = s.match(/([A-Z][A-Za-z ]{2,40}?)\s*Dist\b/)?.[1]?.replace(/^Al\s?/i, 'Al ').trim();
  const p = next();
  r.postal = [...runs(p).filter((x) => x.length === 5).map(digitsRun), ...(p.match(/\b\d{5}\b/g) ?? [])];
  r.cityEn = lines[i + 1]?.match(/^([A-Z][A-Z ]{2,30})\b/)?.[1]?.trim();
  return r;
}

const ok = (re: RegExp) => (v?: string) => !!v && re.test(v);

/** يحلل نصوص القراءة إلى حقول العنوان، مع التحقق التقاطعي */
export function parseAddressProof(latin: string[], arabic: string): Extracted[] {
  const rows = latin.map(rowsOf).filter((x): x is Rows => !!x);
  if (!rows.length) return [];
  const building = vote(rows.flatMap((r) => r.building).filter(ok(/^\d{4}$/)));
  const secondary = vote(rows.flatMap((r) => r.secondary).filter(ok(/^\d{4}$/)));
  const postal = vote(rows.flatMap((r) => r.postal).filter(ok(/^\d{5}$/)));
  // العنوان المختصر يُقبل فقط إن طابقت أرقامه رقم المبنى
  const short = vote(rows.map((r) => r.short).filter((v) => ok(/^[A-Z]{4}\d{4}$/)(v) && (!building || v!.slice(4) === building.value)));
  const out: Extracted[] = [];
  // القيمة المؤكدة: ظهرت في أكثر من قراءة (كل قيمة مطبوعة مرتين في الوثيقة)
  const add = (key: string, v: { value: string; votes: number } | null | undefined, sure = (v?.votes ?? 0) >= 2) => {
    if (v) out.push({ key, value: v.value, page: 1, confidence: sure ? 95 : 60, guessed: !sure });
  };
  add('addrBuildingNo', building);
  add('addrAdditionalNo', secondary);
  add('addrPostalCode', postal);
  add('addrShortCode', short, !!short && !!building && short.votes >= 1 && building.votes >= 2);

  // الحقول النصية من القراءة العربية (والإنجليزية احتياطًا)
  const ar = arabic.split('\n').map((l) => l.replace(/[‎‏]/g, '').trim());
  const arWords = (l: string) => (l.match(/[؀-ۿ][؀-ۿ\s]*[؀-ۿ]|[؀-ۿ]/g) ?? []).map((w) => w.trim());
  // الحي: كلمة تبدأ بـ«حي» في سطر الرقم الفرعي
  const secLine = ar.find((l) => secondary && l.replace(/\D/g, '').includes(secondary.value)) ?? '';
  let district = arWords(secLine).map((w) => w.replace(/\s/g, '')).find((w) => /^حي.{2,}/.test(w))?.replace(/^حي/, '');
  const districtEn = vote(rows.map((r) => r.districtEn))?.value;
  if (!district && districtEn) district = districtEn;
  if (district) out.push({ key: 'addrDistrict', value: district, page: 1, confidence: 85 });
  // الشارع: «رقم 92» أو اسم عربي في سطر رقم المبنى
  const bLine = ar.find((l) => /No\.?\s?\d|رقم\s?\d/.test(l)) ?? ar.find((l) => !/short|المختصر/i.test(l) && !!building && l.replace(/\s/g, '').includes(building.value)) ?? '';
  const streetNo = vote(rows.map((r) => r.street))?.value;
  const streetAr = arWords(bLine).find((w) => w.length >= 3 && !/^رقم$/.test(w));
  const street = streetNo && (!streetAr || /^رقم/.test(streetAr.replace(/\s/g, ''))) ? `رقم ${streetNo}` : streetAr;
  if (street) out.push({ key: 'addrStreet', value: street, page: 1, confidence: 85 });
  // المدينة: السطر العربي الذي يحمل اسم المدينة بالإنجليزية
  const cityEn = vote(rows.map((r) => r.cityEn))?.value;
  const cityLine = cityEn ? ar.find((l) => l.toUpperCase().includes(cityEn)) : undefined;
  const city = (cityLine && arWords(cityLine).filter((w) => w.length >= 3).pop()) || (cityEn ? CITY_AR[cityEn] ?? cityEn : undefined);
  if (city) out.push({ key: 'addrCity', value: city, page: 1, confidence: 85 });
  return out;
}

const CITY_AR: Record<string, string> = { RIYADH: 'الرياض', JEDDAH: 'جدة', DAMMAM: 'الدمام', MAKKAH: 'مكة المكرمة', MADINAH: 'المدينة المنورة', KHOBAR: 'الخبر', DHAHRAN: 'الظهران', TAIF: 'الطائف', ABHA: 'أبها', TABUK: 'تبوك', BURAIDAH: 'بريدة', HAIL: 'حائل', JAZAN: 'جازان', NAJRAN: 'نجران', JUBAIL: 'الجبيل', AHSA: 'الأحساء', 'AL AHSA': 'الأحساء', HOFUF: 'الهفوف', YANBU: 'ينبع', QATIF: 'القطيف', KHARJ: 'الخرج' };
