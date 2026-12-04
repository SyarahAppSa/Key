/**
 * محتوى مفتاح المُدار: الإجابات المعتمدة، مصادر المحطات، والعملاء القابلون للنشر.
 * كل تعديل نسخة جديدة «مقترحة»، ولا يظهر للعملاء إلا بعد اعتماد صاحب صلاحية، ويُسجَّل من اقترح ومن اعتمد ومتى.
 */
import { AppError, type Ctx } from './context.js';
import type { ContentPort, HelpArticle, NetworkPort, PublishedCustomers } from '../integrations/ports.js';
import { adminAudit, type Staff } from './staff.js';
import { j } from '../db.js';

export type ContentKind = 'answer' | 'station_source' | 'customer';
export const CONTENT_KIND_LABEL: Record<ContentKind, string> = { answer: 'إجابة معتمدة', station_source: 'مصدر محطات', customer: 'عميل قابل للنشر' };

type Row = { id: string; version: number; kind: ContentKind; data: string; status: 'proposed' | 'approved' | 'superseded' | 'rejected'; proposed_by: string | null; proposed_at: number; approved_by: string | null; approved_at: number | null; note: string | null };

export class ManagedContent implements ContentPort {
  private seeded: Promise<void> | null = null;
  constructor(private ctx: Ctx, private base: ContentPort) {}

  /** أول تشغيل: نسخ المحتوى الحالي كنسخة أولى معتمدة من «النظام» */
  private seed() {
    return (this.seeded ??= (async () => {
      const n = (this.ctx.db.prepare('SELECT COUNT(*) c FROM content_items').get() as any).c;
      if (n) return;
      const now = Date.now();
      const ins = this.ctx.db.prepare("INSERT INTO content_items(id,version,kind,data,status,proposed_by,proposed_at,approved_by,approved_at,note) VALUES(?,?,?,?,'approved','system',?,'system',?,'نسخة أولى')");
      for (const a of await this.base.helpArticles()) ins.run(`answer:${a.id}`, 1, 'answer', JSON.stringify(a), now, now);
      const pc = await this.base.publishedCustomers();
      pc.customers.forEach((c, i) => ins.run(`customer:${i + 1}`, 1, 'customer', JSON.stringify({ ...c, ranked: pc.rankingApproved }), now, now));
      ins.run('station_source:syarah-directory', 1, 'station_source', JSON.stringify({ name: 'دليل محطات سيارة آب', provider: 'syarah_directory', active: true }), now, now);
    })());
  }
  private approved<T>(kind: ContentKind): { id: string; data: T; approvedAt: number }[] {
    return (this.ctx.db.prepare("SELECT * FROM content_items WHERE kind=? AND status='approved' ORDER BY id").all(kind) as Row[])
      .map((r) => ({ id: r.id, data: j.parse<T>(r.data)!, approvedAt: r.approved_at ?? r.proposed_at }));
  }

  // ---- منفذ المحتوى للمحادثة: المعتمد فقط ----
  async helpArticles(): Promise<HelpArticle[]> {
    await this.seed();
    return this.approved<HelpArticle & { hidden?: boolean }>('answer').map((x) => x.data).filter((a) => !a.hidden);
  }
  async publishedCustomers(): Promise<PublishedCustomers> {
    await this.seed();
    const list = this.approved<{ name: string; sector?: string; story?: string; ranked?: boolean; hidden?: boolean }>('customer').filter((x) => !x.data.hidden);
    return {
      customers: list.map(({ data: { name, sector, story } }) => ({ name, sector, story })),
      rankingApproved: list.length > 0 && list.every((x) => x.data.ranked),
      updatedAt: Math.max(0, ...list.map((x) => x.approvedAt)),
    };
  }
  /** مصدر المحطات المعتمد والفعّال؛ إن أوقفه المسؤول لا نجيب من الدليل */
  async stationSourceActive() {
    await this.seed();
    return this.approved<{ active: boolean }>('station_source').some((s) => s.data.active);
  }

  // ---- الإدارة ----
  async list(kind?: ContentKind) {
    await this.seed();
    const rows = (kind ? this.ctx.db.prepare('SELECT * FROM content_items WHERE kind=? ORDER BY id, version DESC').all(kind) : this.ctx.db.prepare('SELECT * FROM content_items ORDER BY kind, id, version DESC').all()) as Row[];
    const byId = new Map<string, Row[]>();
    for (const r of rows) (byId.get(r.id) ?? byId.set(r.id, []).get(r.id)!).push(r);
    return [...byId.values()].map((vs) => {
      const live = vs.find((v) => v.status === 'approved');
      const pending = vs.find((v) => v.status === 'proposed');
      const fmt = (v?: Row) => v && { version: v.version, data: j.parse(v.data), proposedBy: v.proposed_by, proposedAt: v.proposed_at, approvedBy: v.approved_by, approvedAt: v.approved_at, note: v.note };
      return { id: vs[0].id, kind: vs[0].kind, label: CONTENT_KIND_LABEL[vs[0].kind], live: fmt(live), pending: fmt(pending), history: vs.map((v) => ({ version: v.version, status: v.status, proposedBy: v.proposed_by, approvedBy: v.approved_by, at: v.approved_at ?? v.proposed_at, note: v.note })) };
    });
  }
  async propose(staff: Staff, input: { id?: string; kind: ContentKind; data: Record<string, unknown>; note: string }) {
    await this.seed();
    if (!(input.kind in CONTENT_KIND_LABEL)) throw new AppError(422, 'bad_kind', 'نوع محتوى غير معروف');
    const data = validate(input.kind, input.data);
    const id = input.id ?? `${input.kind}:${slug(String((data as any).id ?? (data as any).name ?? (data as any).title ?? Date.now()))}`;
    if (!id.startsWith(input.kind + ':')) throw new AppError(422, 'bad_id', 'المعرّف لا يطابق النوع');
    if (input.kind === 'answer') (data as any).id = id.slice('answer:'.length);
    const v = ((this.ctx.db.prepare('SELECT MAX(version) v FROM content_items WHERE id=?').get(id) as any).v ?? 0) + 1;
    // اقتراح واحد مفتوح لكل عنصر: الاقتراح الجديد يحل محل القديم
    this.ctx.db.prepare("UPDATE content_items SET status='superseded' WHERE id=? AND status='proposed'").run(id);
    this.ctx.db.prepare("INSERT INTO content_items(id,version,kind,data,status,proposed_by,proposed_at,note) VALUES(?,?,?,?,'proposed',?,?,?)").run(id, v, input.kind, JSON.stringify(data), staff.id, Date.now(), input.note.slice(0, 200));
    adminAudit(this.ctx, staff, 'content.propose', { target: `${id}@${v}`, reason: input.note, result: 'ok' });
    return { id, version: v, status: 'proposed' };
  }
  decide(staff: Staff, id: string, version: number, approve: boolean, note: string) {
    const r = this.ctx.db.prepare("SELECT * FROM content_items WHERE id=? AND version=? AND status='proposed'").get(id, version) as Row | undefined;
    if (!r) throw new AppError(409, 'not_pending', 'لا يوجد اقتراح مفتوح بهذه النسخة');
    const now = Date.now();
    if (approve) {
      this.ctx.db.prepare("UPDATE content_items SET status='superseded' WHERE id=? AND status='approved'").run(id);
      this.ctx.db.prepare("UPDATE content_items SET status='approved', approved_by=?, approved_at=?, note=COALESCE(note,'') || ? WHERE id=? AND version=?").run(staff.id, now, note ? ` — ${note.slice(0, 100)}` : '', id, version);
    } else this.ctx.db.prepare("UPDATE content_items SET status='rejected', approved_by=?, approved_at=? WHERE id=? AND version=?").run(staff.id, now, id, version);
    adminAudit(this.ctx, staff, approve ? 'content.approve' : 'content.reject', { target: `${id}@${version}`, reason: note, impact: { proposedBy: r.proposed_by }, result: 'ok' });
    return { id, version, status: approve ? 'approved' : 'rejected' };
  }
}

/** منفذ المحطات يمر عبر مصدر معتمد */
export class ManagedNetwork implements NetworkPort {
  constructor(private base: NetworkPort, private content: ManagedContent) {}
  async listStations() {
    if (!(await this.content.stationSourceActive())) return { stations: [], updatedAt: 0 };
    return this.base.listStations();
  }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || String(Date.now());
const str = (v: unknown, max: number, label: string, required = true) => {
  const s = String(v ?? '').trim();
  if (required && s.length < 2) throw new AppError(422, 'bad_content', `${label} مطلوب`);
  return s.slice(0, max);
};
function validate(kind: ContentKind, d: Record<string, any>) {
  if (kind === 'answer') {
    const kw = (Array.isArray(d.keywords) ? d.keywords : String(d.keywords ?? '').split(/[,،\n]/)).map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 20);
    if (!kw.length) throw new AppError(422, 'bad_content', 'أضف كلمة مفتاحية واحدة على الأقل');
    return { id: d.id, title: str(d.title, 120, 'العنوان'), answer: str(d.answer, 800, 'الإجابة'), keywords: kw, ...(d.action?.label ? { action: { label: str(d.action.label, 40, 'زر الإجراء'), target: str(d.action.target, 30, 'وجهة الزر') } } : {}), ...(d.hidden ? { hidden: true } : {}) };
  }
  if (kind === 'customer') return { name: str(d.name, 80, 'اسم العميل'), sector: str(d.sector, 40, 'القطاع', false) || undefined, story: str(d.story, 240, 'القصة', false) || undefined, ranked: !!d.ranked, ...(d.hidden ? { hidden: true } : {}) };
  return { name: str(d.name, 80, 'اسم المصدر'), provider: str(d.provider ?? 'syarah_directory', 40, 'المزوّد'), active: d.active !== false };
}
