/**
 * «ورّني من وين جبت الرقم»: صورة الصفحة ومكان القيمة فيها.
 * - PDF نصي: مواقع عناصر النص من pdf.js
 * - صورة أو PDF ممسوح: مربعات الكلمات من Tesseract (TSV)
 * - إن لم نجد القيمة بدقة: السطر الذي فيه عنوان الحقل
 * الإحداثيات نسبية (0..1) من أعلى يسار الصفحة. لا تُعاد أي قيمة غير القيمة المطلوبة نفسها.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { foldArabic, latinDigits } from '../util/arabic.js';
import { AppError, type Ctx } from './context.js';
import type { DraftRow } from './journey.js';
import { LABELS as FIELD_LABELS } from './journey.js';
import type { FieldKey } from '../extraction/rules.js';

export type Box = { x: number; y: number; w: number; h: number };
type Token = { text: string; box: Box; line: string };

const LABEL_WORDS: Record<string, string[]> = {
  companyName: ['الاسم التجاري', 'اسم المنشاه', 'اسم الشركه', 'اسم المكلف'], crNumber: ['رقم السجل'], vatNumber: ['الرقم الضريبي', 'رقم التسجيل الضريبي'],
  addrShortCode: ['العنوان المختصر'], addrBuildingNo: ['رقم المبني'], addrStreet: ['الشارع'], addrDistrict: ['الحي'], addrCity: ['المدينه'],
  addrPostalCode: ['الرمز البريدي'], addrAdditionalNo: ['الرقم الاضافي'], repName: ['المفوض'],
};
/** صيغة مقارنة: أرقام لاتينية، بلا مسافات أو ترقيم، بحروف موحّدة */
export const norm = (s: string) => foldArabic(latinDigits(s)).replace(/[^\p{L}\p{N}]+/gu, '').toUpperCase();
const rev = (s: string) => [...s].reverse().join('');

function union(bs: Box[]): Box {
  const x1 = Math.min(...bs.map((b) => b.x)), y1 = Math.min(...bs.map((b) => b.y));
  const x2 = Math.max(...bs.map((b) => b.x + b.w)), y2 = Math.max(...bs.map((b) => b.y + b.h));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** يختار مربعات القيمة من عناصر مجمّعة بالأسطر (دالة صافية قابلة للاختبار) */
export function locateValue(tokens: Token[], value: string, labels: string[]): { boxes: Box[]; method: 'exact' | 'line' | 'none' } {
  const v = norm(value);
  if (!v) return { boxes: [], method: 'none' };
  // ١) عنصر واحد يحوي القيمة كاملة
  const whole = tokens.filter((t) => { const n = norm(t.text); return n.includes(v) || rev(n).includes(v); });
  if (whole.length) return { boxes: [whole[0].box], method: 'exact' };
  // ٢) سطر يحوي القيمة موزعة على عدة عناصر
  const byLine = new Map<string, Token[]>();
  for (const t of tokens) (byLine.get(t.line) ?? byLine.set(t.line, []).get(t.line)!).push(t);
  for (const [, ts] of byLine) {
    const joined = norm(ts.map((t) => t.text).join(''));
    const joinedRev = norm([...ts].reverse().map((t) => t.text).join(''));
    if (!(joined.includes(v) || joinedRev.includes(v) || rev(joined).includes(v))) continue;
    const parts = ts.filter((t) => { const n = norm(t.text); return n.length >= 2 && (v.includes(n) || v.includes(rev(n))); });
    if (parts.length) return { boxes: [union(parts.map((p) => p.box))], method: 'exact' };
  }
  // ٣) سطر عنوان الحقل
  const fl = labels.map((l) => norm(l));
  for (const [, ts] of byLine) {
    const joined = norm(ts.map((t) => t.text).join(' ')), jr = norm([...ts].reverse().map((t) => t.text).join(''));
    if (fl.some((l) => joined.includes(l) || jr.includes(l) || rev(joined).includes(l))) return { boxes: [union(ts.map((t) => t.box))], method: 'line' };
  }
  return { boxes: [], method: 'none' };
}

async function pdfTokens(buf: Buffer, pageNo: number): Promise<Token[]> {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  try {
    const page = await doc.getPage(pageNo);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const out: Token[] = [];
    for (const it of tc.items as any[]) {
      if (!it.str?.trim()) continue;
      const [, , , d, e, f] = it.transform;
      const h = Math.abs(it.height || d || 10);
      out.push({ text: it.str, line: String(Math.round(f / 3)), box: { x: e / vp.width, y: (vp.height - f - h * 0.85) / vp.height, w: it.width / vp.width, h: (h * 1.25) / vp.height } });
    }
    return out;
  } finally { await doc.destroy(); }
}

function run(cmd: string, args: string[], timeout = 60_000): Promise<Buffer> {
  return new Promise((res, rej) => execFile(cmd, args, { timeout, encoding: 'buffer', maxBuffer: 40 * 1024 * 1024, env: { ...process.env, OMP_THREAD_LIMIT: '1' } }, (e, out) => (e ? rej(e) : res(out as Buffer))));
}
async function withTmp<T>(buf: Buffer, fn: (file: string, dir: string) => Promise<T>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mft-src-'));
  const f = path.join(dir, 'in');
  try { await fs.writeFile(f, buf, { mode: 0o600 }); return await fn(f, dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
export function rasterPage(buf: Buffer, page: number, dpi = 110): Promise<Buffer> {
  return withTmp(buf, async (f, dir) => {
    await run('pdftoppm', ['-r', String(dpi), '-png', '-f', String(page), '-l', String(page), '-singlefile', f, path.join(dir, 'p')]);
    return fs.readFile(path.join(dir, 'p.png'));
  });
}
function pngSize(b: Buffer) { return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; }
async function ocrTokens(img: Buffer, size: { w: number; h: number }): Promise<Token[]> {
  const tsv = (await withTmp(img, (f) => run('tesseract', [f, '-', '-l', 'ara+eng', '--psm', '4', 'tsv']))).toString('utf8');
  const out: Token[] = [];
  for (const row of tsv.split('\n').slice(1)) {
    const c = row.split('\t');
    if (c.length < 12 || c[0] !== '5' || !c[11].trim()) continue;
    const [l, t, w, h] = [c[6], c[7], c[8], c[9]].map(Number);
    out.push({ text: c[11], line: `${c[2]}-${c[3]}-${c[4]}`, box: { x: l / size.w, y: t / size.h, w: w / size.w, h: h / size.h } });
  }
  return out;
}
function imageSize(buf: Buffer, mime: string) {
  if (mime === 'image/png') return pngSize(buf);
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return { w: 1, h: 1 };
}

export class SourceService {
  private cache = new Map<string, { boxes: Box[]; method: string }>();
  constructor(private ctx: Ctx) {}

  private docRow(d: DraftRow, docId: string) {
    const doc = this.ctx.db.prepare('SELECT id, draft_id, display_name, mime, pages, storage_key, page_from, page_to FROM documents WHERE id=? AND draft_id=?').get(docId, d.id) as any;
    if (!doc || !doc.storage_key) throw new AppError(404, 'not_found', 'غير موجود');
    return doc;
  }
  private file(doc: any) { return fs.readFile(path.join(this.ctx.cfg.uploadDir, doc.storage_key)); }

  /** مكان قيمة الحقل في مستنده — للمالك فقط (التحقق في المسار) */
  async locate(d: DraftRow, key: string) {
    if (!(key in d.fields)) throw new AppError(404, 'not_found', 'غير موجود');
    const f = d.fields[key as FieldKey];
    const docId = f.docId ?? (f.status === 'conflict' ? undefined : f.candidates?.[0]?.docId);
    if (!docId || !f.value || f.source === 'customer') return { key, label: FIELD_LABELS[key as FieldKey], available: false as const };
    const doc = this.docRow(d, docId);
    const page = f.page ?? doc.page_from ?? 1;
    const ck = `${doc.id}:${page}:${key}:${f.value}`;
    let hit = this.cache.get(ck);
    if (!hit) {
      const buf = await this.file(doc);
      let tokens: Token[] = [];
      if (doc.mime === 'application/pdf') {
        tokens = await pdfTokens(buf, page).catch(() => []);
        if (!tokens.length && this.ctx.int.ocr) { const img = await rasterPage(buf, page, 200); tokens = await ocrTokens(img, pngSize(img)).catch(() => []); }
      } else if (this.ctx.int.ocr) tokens = await ocrTokens(buf, imageSize(buf, doc.mime)).catch(() => []);
      hit = locateValue(tokens, f.value, LABEL_WORDS[key] ?? []);
      if (this.cache.size > 200) this.cache.clear();
      this.cache.set(ck, hit);
    }
    return {
      key, label: FIELD_LABELS[key as FieldKey], available: true as const, value: f.value, status: f.status, docName: doc.display_name, page,
      boxes: hit.boxes, method: hit.method, image: `/api/drafts/${d.id}/documents/${doc.id}/pages/${page}`,
    };
  }

  /** صورة صفحة من مستند المسودة — للمالك فقط */
  async pageImage(d: DraftRow, docId: string, page: number): Promise<{ type: string; body: Buffer }> {
    const doc = this.docRow(d, docId);
    const buf = await this.file(doc);
    if (doc.mime === 'application/pdf') {
      const from = doc.page_from ?? 1, to = doc.page_to ?? doc.pages ?? 1;
      if (!Number.isInteger(page) || page < from || page > to) throw new AppError(404, 'not_found', 'غير موجود');
      return { type: 'image/png', body: await rasterPage(buf, page) };
    }
    if (page !== 1) throw new AppError(404, 'not_found', 'غير موجود');
    return { type: doc.mime, body: buf };
  }
}
