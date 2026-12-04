import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { newId, sha256 } from '../util/ids.js';
import { j } from '../db.js';
import { sniff, extensionMatches, safeDisplayName } from '../extraction/files.js';
import { readPdf } from '../extraction/pdf.js';
import { extractFields, type Line, type ExtractionResult } from '../extraction/rules.js';
import { splitByPages } from '../extraction/split.js';
import { isAddressProof, ocrAddressProof, parseAddressProof } from '../extraction/address-proof.js';
import { AppError, type Ctx } from './context.js';
import type { DraftRow, JourneyService } from './journey.js';
import { track } from './metrics.js';

export const KIND_LABEL: Record<string, string> = { cr: 'السجل التجاري', vat: 'شهادة التسجيل الضريبي', address: 'العنوان الوطني', authorization: 'خطاب التفويض', bundle: 'ملف فيه أكثر من مستند', unknown: 'مستند غير معروف' };
const AR_NUM = (n: number) => String(n).replace(/[0-9]/g, (x) => '٠١٢٣٤٥٦٧٨٩'[+x]);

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

/** خدمة القراءة الآلية غير متاحة (انقطاع أو مهلة): لا نرفض الملف، نحفظه للاستئناف */
export class ReadingUnavailable extends Error {}

export class DocumentService {
  constructor(private ctx: Ctx, private journey: JourneyService) {}
  private async ocr(img: Buffer) {
    try { return await this.ctx.int.ocr!.recognize(img); }
    catch (e) { throw new ReadingUnavailable(String((e as Error)?.message ?? e)); }
  }

  async upload(d: DraftRow, file: { filename: string; buffer: Buffer; truncated: boolean }, replaceId?: string) {
    const { cfg, db } = this.ctx;
    if (d.account) throw new AppError(409, 'locked', 'تم إرسال الطلب، لا يمكن إضافة مستندات له');
    // الحد بعدد الملفات المرفوعة، لا بالأجزاء المكتشفة داخل ملف مجمّع
    const activeCount = (db.prepare('SELECT COUNT(*) c FROM documents WHERE draft_id=? AND replaced_by IS NULL AND parent_id IS NULL').get(d.id) as any).c;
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
      if (replaceId) this.markReplaced(replaceId, id);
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

    // التخزين أولًا في مساحة خاصة باسم عشوائي بلا امتداد: لو توقفت القراءة يبقى الملف ويُستأنف بلا إعادة رفع
    await fs.mkdir(cfg.uploadDir, { recursive: true, mode: 0o700 });
    const storage = newId();
    await fs.writeFile(path.join(cfg.uploadDir, storage), file.buffer, { mode: 0o600 });
    insert('processing', s.mime, null, { storage });
    if (replaceId) this.markReplaced(replaceId, id);
    const paused = this.readingGate();
    if (paused) return this.holdForReading(id, d.id, paused);
    return this.process(id, file.buffer);
  }

  /** قراءة المستندات متوقفة (عطل أو إيقاف من لوحة الطوارئ): الملف محفوظ ويُقرأ عند الاستئناف */
  readingGate: () => string | null = () => null;
  private async holdForReading(id: string, draftId: string, why: string) {
    this.ctx.db.prepare("UPDATE documents SET status='pending_read', error=? WHERE id=?").run(why, id);
    track(this.ctx, draftId, 'document_pending_read');
    await this.journey.recompute(this.journey.load(draftId)!);
    return this.result(id);
  }
  /** المستندات المحفوظة بانتظار القراءة (لعرض الطلبات المتأثرة) */
  pendingReads() {
    return this.ctx.db.prepare("SELECT d.id, d.draft_id, d.created_at, d.error, r.ref FROM documents d JOIN drafts r ON r.id=d.draft_id WHERE d.status='pending_read' AND d.replaced_by IS NULL ORDER BY d.created_at").all() as any[];
  }
  /** إعادة تشغيل قراءة مستند محفوظ وحدها (لا تمس المستندات المقروءة ولا بقية الطلب) */
  async reprocess(docId: string) {
    const doc = this.ctx.db.prepare('SELECT * FROM documents WHERE id=?').get(docId) as any;
    if (!doc || doc.replaced_by) throw new AppError(404, 'doc_not_found', 'لم نجد المستند');
    if (!['pending_read', 'needs_review', 'processing'].includes(doc.status) || doc.parent_id) throw new AppError(409, 'not_retriable', 'هذا المستند لا يحتاج إعادة قراءة');
    if (!doc.storage_key) throw new AppError(409, 'no_file', 'الملف الأصلي غير محفوظ؛ يلزم رفعه من جديد');
    const paused = this.readingGate();
    if (paused) throw new AppError(503, 'reading_paused', 'قراءة المستندات ما زالت متوقفة');
    const buf = await fs.readFile(path.join(this.ctx.cfg.uploadDir, doc.storage_key));
    this.ctx.db.prepare("UPDATE documents SET status='processing', error=NULL WHERE id=?").run(docId);
    return this.process(docId, buf);
  }

  /** قراءة ملف محفوظ واستخراج حقوله */
  private async process(id: string, buffer: Buffer) {
    const { cfg, db } = this.ctx;
    const row = db.prepare('SELECT draft_id, display_name, mime, storage_key FROM documents WHERE id=?').get(id) as any;
    const d = this.journey.load(row.draft_id)!;
    const name = row.display_name as string;
    const s = { mime: row.mime as string };
    const file = { buffer };
    const storage = row.storage_key as string;
    const reject = async (msg: string) => {
      db.prepare("UPDATE documents SET status='rejected', error=?, storage_key=NULL WHERE id=?").run(msg, id);
      await fs.rm(path.join(cfg.uploadDir, storage), { force: true });
      track(this.ctx, d.id, 'document_rejected');
      await this.journey.recompute(this.journey.load(d.id)!);
      return this.result(id);
    };
    let lines: Line[] = [];
    let pages = 1, ocrUsed = false, meanConf: number | undefined;
    try {
      if (s.mime === 'application/pdf') {
        const info = await readPdf(file.buffer, cfg.upload.maxPages);
        if (info.encrypted) return reject('الملف محمي بكلمة مرور، ارفع نسخة غير محمية');
        pages = info.pages;
        if (pages > cfg.upload.maxPages) return reject(`عدد الصفحات أكبر من ${cfg.upload.maxPages}`);
        if (info.hasText) lines = info.pageTexts.flatMap((t, i) => t.split('\n').map((text) => ({ text, page: i + 1 })));
        else {
          const imgs = this.ctx.int.ocr ? await rasterizePdf(file.buffer, pages) : null;
          if (imgs) { ocrUsed = true; for (const [i, img] of imgs.entries()) { const r = await this.ocr(img); meanConf = r.meanConfidence; lines.push(...r.lines.map((l) => ({ text: l.text, page: i + 1, confidence: l.confidence }))); } }
        }
      } else if (this.ctx.int.ocr) {
        ocrUsed = true;
        const r = await this.ocr(file.buffer);
        meanConf = r.meanConfidence;
        lines = r.lines.map((l) => ({ text: l.text, page: 1, confidence: l.confidence }));
      }
    } catch (e) {
      if (e instanceof ReadingUnavailable) { this.ctx.log.warn({ docId: id, err: e.message }, 'reading service unavailable'); return this.holdForReading(id, d.id, 'خدمة قراءة المستندات متوقفة مؤقتًا. ملفك محفوظ وسنكمل قراءته تلقائيًا.'); }
      this.ctx.log.error({ docId: id, err: String(e) }, 'document read failed');
      return reject('تعذرت قراءة الملف، تأكد أنه غير تالف');
    }
    db.prepare('UPDATE documents SET pages=? WHERE id=?').run(pages, id);

    // ملف فيه أكثر من مستند (سجل + ضريبة + عنوان في PDF واحد): كل جزء مكتشف يُقرأ ويُعرض وحده
    const segments = splitByPages(lines, pages);
    if (segments.length >= 2) {
      const parts: string[] = [];
      for (const seg of segments) {
        const pid = newId('doc_');
        const ex = extractFields(seg.lines);
        const a = this.assess(ex, seg.lines, ocrUsed, meanConf, s.mime);
        const range = seg.from === seg.to ? `ص${AR_NUM(seg.from)}` : `ص${AR_NUM(seg.from)}–${AR_NUM(seg.to)}`;
        db.prepare('INSERT INTO documents(id,draft_id,kind,display_name,mime,size,pages,storage_key,sha256,status,error,extraction,created_at,parent_id,page_from,page_to) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(pid, d.id, ex.kind, `${KIND_LABEL[ex.kind]} · ${name} (${range})`.slice(0, 160), s.mime, 0, seg.to - seg.from + 1, storage, sha256(file.buffer), a.status, a.error, j.str({ ...ex, ocr: ocrUsed, meanConfidence: meanConf }), Date.now(), id, seg.from, seg.to);
        track(this.ctx, d.id, a.status === 'read' ? 'document_read' : 'document_needs_correction', { kind: ex.kind, ocr: ocrUsed, combined: true });
        parts.push(pid);
      }
      db.prepare("UPDATE documents SET kind='bundle', status='split', error=NULL, extraction=? WHERE id=?").run(j.str({ kind: 'bundle', fields: [], managers: [], flags: [], parts: segments.map((x) => ({ kind: x.kind, from: x.from, to: x.to })) }), id);
      await this.journey.recompute(this.journey.load(d.id)!);
      return { ...this.result(id), parts: parts.map((p) => this.result(p)) };
    }

    let ex = extractFields(lines);
    // «إثبات العنوان الوطني» الممسوح: قارئ مخصص يزيل حدود المربعات ويصوّت بين عدة قراءات
    const proofLike = isAddressProof(lines.map((l) => l.text).join('\n'));
    if (ocrUsed && s.mime === 'application/pdf' && (proofLike || ex.kind === 'address')) {
      try {
        const r = await ocrAddressProof(file.buffer);
        const pf = parseAddressProof(r.latin, r.arabic);
        this.ctx.log.info({ docId: id, proofLike, kind: ex.kind, proofFields: pf.length, genericFields: ex.fields.length }, 'address proof reader');
        if (pf.length >= (proofLike ? 1 : 3)) {
          // نعتمد حقول القارئ المخصص فقط: القراءة العامة لهذه الوثيقة تلتقط أرقامًا مشوهة (رقم الحساب مثلًا)، والاسم يُؤخذ من السجل
          ex = { ...ex, kind: 'address', fields: pf };
          meanConf = Math.max(meanConf ?? 0, 80);
        }
      } catch (e) { this.ctx.log.warn({ docId: id, err: String(e) }, 'address proof reader failed'); }
    }
    const { status, error } = this.assess(ex, lines, ocrUsed, meanConf, s.mime);
    db.prepare('UPDATE documents SET kind=?, status=?, error=?, extraction=? WHERE id=?').run(ex.kind, status, error, j.str({ ...ex, ocr: ocrUsed, meanConfidence: meanConf }), id);
    track(this.ctx, d.id, status === 'read' ? 'document_read' : 'document_needs_correction', { kind: ex.kind, ocr: ocrUsed });
    if (status !== 'read') track(this.ctx, d.id, 'document_read', { kind: ex.kind, ocr: ocrUsed, partial: true });
    await this.journey.recompute(this.journey.load(d.id)!);
    return this.result(id);
  }

  /** حكم القراءة لمستند واحد (أو جزء من ملف مجمّع) */
  private assess(ex: ExtractionResult, lines: Line[], ocrUsed: boolean, meanConf: number | undefined, mime: string): { status: string; error: string | null } {
    const cfg = this.ctx.cfg;
    if (!lines.length) return { status: 'needs_review', error: ocrUsed || mime === 'application/pdf' ? 'لم نجد نصًا مقروءًا. ارفع نسخة أوضح أو أدخل البيانات يدويًا' : 'القراءة الآلية للصور غير مفعلة. أدخل البيانات يدويًا' };
    if (ex.kind === 'unknown') return { status: 'needs_review', error: 'لم نتعرف على نوع المستند. المطلوب: السجل التجاري، شهادة الضريبة، العنوان الوطني، أو خطاب تفويض' };
    if (ocrUsed && meanConf !== undefined && meanConf < 50) return { status: 'needs_review', error: 'الصورة غير واضحة، أعد رفع نسخة أوضح من هذا المستند' };
    if (!ex.fields.length) return { status: 'needs_review', error: 'لم نستخرج حقولًا من المستند، أعد رفع نسخة أوضح' };
    if (ex.fields.some((f) => f.confidence !== undefined && f.confidence < cfg.ocr.minConfidence)) return { status: 'needs_review', error: 'بعض القيم غير مؤكدة، راجعها في بطاقة المراجعة' };
    return { status: 'read', error: null };
  }

  /** استبدال مستند: إن كان ملفًا مجمّعًا تُستبدل أجزاؤه معه */
  private markReplaced(oldId: string, newId_: string) {
    this.ctx.db.prepare('UPDATE documents SET replaced_by=? WHERE id=? OR (parent_id=? AND replaced_by IS NULL)').run(newId_, oldId, oldId);
  }

  async remove(d: DraftRow, docId: string) {
    if (d.account) throw new AppError(409, 'locked', 'تم إرسال الطلب');
    const { db } = this.ctx;
    const doc = db.prepare('SELECT * FROM documents WHERE id=? AND draft_id=?').get(docId, d.id) as any;
    if (!doc) throw new AppError(404, 'doc_not_found', 'لم نجد المستند');
    // الملف الأصلي مشترك بين أجزاء الملف المجمّع: لا يُحذف إلا إذا لم يبق جزء فعّال
    const ids = [docId, ...(db.prepare('SELECT id FROM documents WHERE parent_id=? AND replaced_by IS NULL').all(docId) as any[]).map((x) => x.id)];
    for (const x of ids) db.prepare("UPDATE documents SET replaced_by='deleted' WHERE id=?").run(x);
    const key = doc.storage_key as string | null;
    if (key) {
      const stillUsed = (db.prepare("SELECT COUNT(*) c FROM documents WHERE storage_key=? AND replaced_by IS NULL AND status <> 'split'").get(key) as any).c > 0;
      if (!stillUsed) {
        await fs.rm(path.join(this.ctx.cfg.uploadDir, key), { force: true });
        db.prepare("UPDATE documents SET storage_key=NULL WHERE storage_key=?").run(key);
        if (doc.parent_id) db.prepare("UPDATE documents SET replaced_by='deleted' WHERE id=? AND replaced_by IS NULL").run(doc.parent_id);
      }
    }
    await this.journey.recompute(this.journey.load(d.id)!);
  }

  result(id: string) {
    const x = this.ctx.db.prepare('SELECT id, kind, display_name, status, error, extraction, pages, parent_id, page_from, page_to FROM documents WHERE id=?').get(id) as any;
    const ex = j.parse<any>(x.extraction);
    return { id: x.id, kind: x.kind, kindLabel: KIND_LABEL[x.kind], name: x.display_name, status: x.status, error: x.error, pages: x.pages, fieldsRead: (ex?.fields ?? []).map((f: any) => f.key), flags: ex?.flags ?? [], parentId: x.parent_id ?? null, pageFrom: x.page_from ?? null, pageTo: x.page_to ?? null };
  }
}
