import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { newId, sha256 } from '../util/ids.js';
import { j } from '../db.js';
import { sniff, extensionMatches, safeDisplayName } from '../extraction/files.js';
import { readPdf } from '../extraction/pdf.js';
import { extractFields, type Line } from '../extraction/rules.js';
import { AppError, type Ctx } from './context.js';
import type { DraftRow, JourneyService } from './journey.js';
import { track } from './metrics.js';

const KIND_LABEL: Record<string, string> = { cr: 'السجل التجاري', vat: 'شهادة التسجيل الضريبي', address: 'العنوان الوطني', authorization: 'خطاب التفويض', unknown: 'مستند غير معروف' };

function rasterizePdf(buf: Buffer, pages: number): Promise<Buffer[] | null> {
  return new Promise(async (resolve) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mft-pdf-'));
    const f = path.join(dir, 'in.pdf');
    await fs.writeFile(f, buf, { mode: 0o600 });
    execFile('pdftoppm', ['-r', '200', '-png', '-f', '1', '-l', String(pages), f, path.join(dir, 'p')], { timeout: 60_000 }, async (e) => {
      if (e) { await fs.rm(dir, { recursive: true, force: true }); return resolve(null); }
      const files = (await fs.readdir(dir)).filter((x) => x.startsWith('p') && x.endsWith('.png')).sort();
      const out = await Promise.all(files.map((x) => fs.readFile(path.join(dir, x))));
      await fs.rm(dir, { recursive: true, force: true });
      resolve(out);
    });
  });
}

export class DocumentService {
  constructor(private ctx: Ctx, private journey: JourneyService) {}

  async upload(d: DraftRow, file: { filename: string; buffer: Buffer; truncated: boolean }, replaceId?: string) {
    const { cfg, db } = this.ctx;
    if (d.account) throw new AppError(409, 'locked', 'تم إرسال الطلب، لا يمكن إضافة مستندات له');
    const activeCount = (db.prepare('SELECT COUNT(*) c FROM documents WHERE draft_id=? AND replaced_by IS NULL').get(d.id) as any).c;
    if (!replaceId && activeCount >= cfg.upload.maxFilesPerDraft) throw new AppError(422, 'too_many_files', `الحد الأقصى ${cfg.upload.maxFilesPerDraft} ملفات`);
    if (replaceId) {
      const old = db.prepare('SELECT id FROM documents WHERE id=? AND draft_id=? AND replaced_by IS NULL').get(replaceId, d.id);
      if (!old) throw new AppError(404, 'doc_not_found', 'لم نجد المستند المراد استبداله');
    }
    const hadDocs = (db.prepare('SELECT COUNT(*) c FROM documents WHERE draft_id=?').get(d.id) as any).c > 0;
    if (!hadDocs) track(this.ctx, d.id, 'journey_started');
    const id = newId('doc_');
    const name = safeDisplayName(file.filename);
    const insert = (status: string, mime: string, error: string | null, extra: { pages?: number; storage?: string } = {}) =>
      db.prepare('INSERT INTO documents(id,draft_id,kind,display_name,mime,size,pages,storage_key,sha256,status,error,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, d.id, 'unknown', name, mime, file.buffer.length, extra.pages ?? null, extra.storage ?? null, sha256(file.buffer), status, error, Date.now());
    const reject = (msg: string, mime = 'application/octet-stream') => {
      insert('rejected', mime, msg);
      if (replaceId) db.prepare('UPDATE documents SET replaced_by=? WHERE id=?').run(id, replaceId);
      track(this.ctx, d.id, 'document_rejected');
      return this.result(id);
    };
    if (file.truncated || file.buffer.length > cfg.upload.maxBytes) return reject(`حجم الملف أكبر من ${Math.round(cfg.upload.maxBytes / 1048576)} ميجابايت`);
    if (!file.buffer.length) return reject('الملف فارغ');
    const s = sniff(file.buffer);
    if (!s) return reject('نوع الملف غير مدعوم. المقبول: PDF أو JPG أو PNG');
    if (!extensionMatches(name, s.mime)) return reject('امتداد الملف لا يطابق محتواه', s.mime);
    if (s.width && s.height && s.width * s.height > cfg.upload.maxImagePixels) return reject('أبعاد الصورة كبيرة جدًا', s.mime);
    const scan = await this.ctx.int.scanner.scan(file.buffer);
    if (!scan.clean) { this.ctx.log.warn({ docId: id, engine: scan.engine, sig: scan.signature }, 'upload blocked by scanner'); return reject('الملف لم يجتز الفحص الأمني', s.mime); }

    let lines: Line[] = [];
    let pages = 1, ocrUsed = false, meanConf: number | undefined;
    try {
      if (s.mime === 'application/pdf') {
        const info = await readPdf(file.buffer, cfg.upload.maxPages);
        if (info.encrypted) return reject('الملف محمي بكلمة مرور، ارفع نسخة غير محمية', s.mime);
        pages = info.pages;
        if (pages > cfg.upload.maxPages) return reject(`عدد الصفحات أكبر من ${cfg.upload.maxPages}`, s.mime);
        if (info.hasText) lines = info.pageTexts.flatMap((t, i) => t.split('\n').map((text) => ({ text, page: i + 1 })));
        else {
          const imgs = this.ctx.int.ocr ? await rasterizePdf(file.buffer, pages) : null;
          if (imgs) { ocrUsed = true; for (const [i, img] of imgs.entries()) { const r = await this.ctx.int.ocr!.recognize(img); meanConf = r.meanConfidence; lines.push(...r.lines.map((l) => ({ text: l.text, page: i + 1, confidence: l.confidence }))); } }
        }
      } else if (this.ctx.int.ocr) {
        ocrUsed = true;
        const r = await this.ctx.int.ocr.recognize(file.buffer);
        meanConf = r.meanConfidence;
        lines = r.lines.map((l) => ({ text: l.text, page: 1, confidence: l.confidence }));
      }
    } catch (e) {
      this.ctx.log.error({ docId: id, err: String(e) }, 'document read failed');
      return reject('تعذرت قراءة الملف، تأكد أنه غير تالف', s.mime);
    }
    // التخزين في مساحة خاصة باسم عشوائي بلا امتداد
    await fs.mkdir(cfg.uploadDir, { recursive: true, mode: 0o700 });
    const storage = newId();
    await fs.writeFile(path.join(cfg.uploadDir, storage), file.buffer, { mode: 0o600 });
    insert('processing', s.mime, null, { pages, storage });
    if (replaceId) db.prepare('UPDATE documents SET replaced_by=? WHERE id=?').run(id, replaceId);

    const ex = extractFields(lines);
    let status = 'read', error: string | null = null;
    if (!lines.length) { status = 'needs_review'; error = ocrUsed || s.mime === 'application/pdf' ? 'لم نجد نصًا مقروءًا. ارفع نسخة أوضح أو أدخل البيانات يدويًا' : 'القراءة الآلية للصور غير مفعلة. أدخل البيانات يدويًا'; }
    else if (ex.kind === 'unknown') { status = 'needs_review'; error = 'لم نتعرف على نوع المستند. المطلوب: السجل التجاري، شهادة الضريبة، العنوان الوطني، أو خطاب تفويض'; }
    else if (ocrUsed && meanConf !== undefined && meanConf < 50) { status = 'needs_review'; error = 'الصورة غير واضحة، أعد رفع نسخة أوضح من هذا المستند'; }
    else if (!ex.fields.length) { status = 'needs_review'; error = 'لم نستخرج حقولًا من المستند، أعد رفع نسخة أوضح'; }
    else if (ex.fields.some((f) => f.confidence !== undefined && f.confidence < cfg.ocr.minConfidence)) { status = 'needs_review'; error = 'بعض القيم غير مؤكدة، راجعها في بطاقة المراجعة'; }
    db.prepare('UPDATE documents SET kind=?, status=?, error=?, extraction=? WHERE id=?').run(ex.kind, status, error, j.str({ ...ex, ocr: ocrUsed, meanConfidence: meanConf }), id);
    track(this.ctx, d.id, status === 'read' ? 'document_read' : 'document_needs_correction', { kind: ex.kind, ocr: ocrUsed });
    if (status !== 'read') track(this.ctx, d.id, 'document_read', { kind: ex.kind, ocr: ocrUsed, partial: true });
    await this.journey.recompute(this.journey.load(d.id)!);
    return this.result(id);
  }

  async remove(d: DraftRow, docId: string) {
    if (d.account) throw new AppError(409, 'locked', 'تم إرسال الطلب');
    const doc = this.ctx.db.prepare('SELECT * FROM documents WHERE id=? AND draft_id=?').get(docId, d.id) as any;
    if (!doc) throw new AppError(404, 'doc_not_found', 'لم نجد المستند');
    if (doc.storage_key) await fs.rm(path.join(this.ctx.cfg.uploadDir, doc.storage_key), { force: true });
    this.ctx.db.prepare("UPDATE documents SET replaced_by='deleted', storage_key=NULL WHERE id=?").run(docId);
    await this.journey.recompute(this.journey.load(d.id)!);
  }

  result(id: string) {
    const x = this.ctx.db.prepare('SELECT id, kind, display_name, status, error, extraction, pages FROM documents WHERE id=?').get(id) as any;
    const ex = j.parse<any>(x.extraction);
    return { id: x.id, kind: x.kind, kindLabel: KIND_LABEL[x.kind], name: x.display_name, status: x.status, error: x.error, pages: x.pages, fieldsRead: (ex?.fields ?? []).map((f: any) => f.key), flags: ex?.flags ?? [] };
  }
}
