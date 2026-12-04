import { Component, OnInit, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError } from '../core/api';
import { ACTION_TEXT, AdminState, ConfirmDialog, ago, ar, clock, minutes, type Cmd } from './shared';

const DOC: Record<string, string> = { cr: 'السجل التجاري', vat: 'الشهادة الضريبية', address: 'العنوان الوطني', authorization: 'خطاب التفويض', bundle: 'ملف مجمّع', unknown: 'مستند' };
const DOC_STATUS: Record<string, string> = { read: 'مقروء', needs_review: 'يحتاج مراجعة', rejected: 'مرفوض', pending_read: 'محفوظ بانتظار القراءة', processing: 'قيد القراءة', split: 'مقسّم' };
const FIELD_STATUS: Record<string, { l: string; c: string }> = { ok: { l: 'سليم', c: 'ok' }, needs_review: { l: 'يحتاج مراجعة', c: 'warn' }, missing: { l: 'ناقص', c: 'warn' }, conflict: { l: 'تعارض', c: 'err' }, invalid: { l: 'صيغة غير صحيحة', c: 'err' } };
const EVENT: Record<string, string> = { journey_started: 'بدأ الرفع', document_read: 'قُرئ مستند', document_needs_correction: 'مستند يحتاج تصحيحًا', document_pending_read: 'مستند محفوظ بانتظار القراءة', field_corrected: 'صُحح حقل', contact_completed: 'اكتمل التواصل', review_confirmed: 'أكّد المراجعة', otp_sent: 'أُرسل رمز', otp_failed: 'رمز خاطئ', phone_verified: 'تحقق الجوال', account_submitted: 'أرسل الطلب', account_opened: 'فُتح الحساب', account_pending_review: 'قيد المراجعة', redirect_existing: 'حساب قائم', support_requested: 'طلب دعم', first_vehicle_preview: 'معاينة أول مركبة', first_vehicle_saved: 'حُفظت أول مركبة', resumed: 'استأنف من جهاز آخر', classic_path: 'التسجيل المعتاد', staff_claimed: 'استلمه موظف', staff_resolved: 'أغلقه موظف' };

/** طلبات العملاء: القائمة حسب الدور والتكليف، والتفاصيل للمكلّف فقط */
@Component({
  selector: 'adm-cases',
  imports: [FormsModule, ConfirmDialog],
  template: `
    <div class="row filters" role="group" aria-label="تصفية الطلبات">
      @for (f of filters; track f.v) { <button class="choice" [attr.aria-pressed]="only() === f.v" (click)="only.set(f.v); load()">{{ f.l }}</button> }
      <span class="spacer"></span>
      <input class="q ltr" placeholder="رقم الطلب" [(ngModel)]="q" (keyup.enter)="load()" aria-label="بحث برقم الطلب" />
    </div>
    @if (!st.can('cases.view')) { <div class="note warn">دورك لا يتيح عرض طلبات العملاء.</div> }
    <div class="layout" [class.open]="!!detail()">
      <section class="card list">
        @if (rows().length) {
          <div class="scroll-x"><table class="t" data-testid="cases">
            <thead><tr><th>الطلب</th><th>الخطوة</th><th>متوقف</th><th>السبب</th><th>المتابع</th><th></th></tr></thead>
            <tbody>@for (r of rows(); track r.ref) {
              <tr [class.sel]="detail()?.ref === r.ref" [attr.data-ref]="r.ref">
                <td><span class="num">{{ r.ref }}</span>@if (r.handoffRef) { <br><span class="chip violet">طلب موظف</span> }@if (r.stuck) { <br><span class="chip warn">متوقف</span> }</td>
                <td>{{ r.step }}</td><td>{{ minutes(r.stoppedMinutes) }}</td><td class="small">{{ r.reason }}</td>
                <td>{{ r.assignee?.name ?? '—' }}</td>
                <td class="acts">
                  @if (!r.assignee && st.can('cases.claim')) { <button class="btn small" (click)="claim(r.ref)" data-testid="claim">استلم</button> }
                  @if (r.assignee?.id === st.me()?.id || wide()) { <button class="btn secondary small" (click)="open(r.ref)" data-testid="open">افتح</button> }
                </td>
              </tr>
            }</tbody>
          </table></div>
        } @else if (loading()) { <div class="row"><span class="spinner"></span> تحميل…</div> } @else { <p class="muted">لا طلبات في هذا التصنيف.</p> }
      </section>

      @if (detail(); as d) {
        <section class="card stack detail" data-testid="case-detail" aria-label="تفاصيل الطلب">
          <div class="row"><h2 class="num">{{ d.ref }}</h2><span class="chip">{{ d.step }}</span><span class="spacer"></span><button class="btn ghost small" (click)="detail.set(null)" aria-label="إغلاق التفاصيل">✕</button></div>
          <div class="note {{ d.stuck ? 'warn' : 'info' }}"><b>سبب التوقف:</b> {{ d.reason }} · متوقف منذ {{ minutes(d.stoppedMinutes) }}<br><b>الإجراء المتاح:</b> {{ d.actionLabel }}</div>
          <div class="small muted">المتابع: {{ d.assignee?.name ?? '—' }}@if (d.assignee) { · منذ {{ ago(d.assignee.since) }} }</div>

          <div class="row acts">
            @if (d.pendingRead && st.can('steps.retry')) { <button class="btn small" data-testid="retry-reading" (click)="ask('إعادة قراءة مستندات ' + d.ref, '/retry-reading', {})">أعد قراءة المستندات المحفوظة</button> }
            @if (st.can('cases.work')) {
              <select [(ngModel)]="notifyCode" aria-label="رسالة للعميل" class="sel">@for (o of d.notifyOptions; track o.code) { <option [value]="o.code">{{ o.label }}</option> }</select>
              <button class="btn secondary small" data-testid="notify" (click)="ask('تذكير العميل على واتساب', '/notify', { code: notifyCode })">أرسل للعميل</button>
              <button class="btn secondary small" data-testid="resolve" (click)="ask('إغلاق متابعة ' + d.ref, '/resolve', {})">أغلق المتابعة</button>
              <button class="btn ghost small" (click)="ask('ترك الطلب ' + d.ref, '/release', {})">اترك الطلب</button>
            }
            @if (st.can('cases.assign')) {
              <select [(ngModel)]="assignTo" aria-label="تكليف موظف" class="sel"><option value="">كلّف موظفًا…</option>@for (s of staff(); track s.id) { <option [value]="s.id">{{ s.name }}</option> }</select>
              <button class="btn ghost small" [disabled]="!assignTo" (click)="ask('تكليف بالطلب ' + d.ref, '/assign', { staffId: assignTo })">كلّف</button>
            }
          </div>

          <h3>البيانات</h3>
          <p class="small muted">تصحيحك يعيد المراجعة للعميل ليؤكدها بنفسه. الجوال والإيميل يغيّرهما العميل ويتحقق منهما.</p>
          <div class="scroll-x"><table class="t" data-testid="fields">
            <thead><tr><th>الحقل</th><th>القيمة</th><th>الحالة</th><th></th></tr></thead>
            <tbody>@for (f of d.fields; track f.key) {
              <tr [attr.data-field]="f.key"><td>{{ f.label }}</td>
                <td class="name">@if (editing() === f.key) {
                    <input [(ngModel)]="editValue" [attr.aria-label]="f.label" />
                    @for (c of f.candidates; track c.value) { <button class="choice small-choice" (click)="editValue = c.value">{{ c.value }} <small>({{ c.docName }})</small></button> }
                  } @else { {{ f.value ?? '—' }} @if (f.note) { <div class="small muted">{{ f.note }}</div> } }</td>
                <td><span class="chip {{ FS[f.status]?.c }}">{{ FS[f.status]?.l ?? f.status }}</span></td>
                <td>@if (f.editable && st.can('cases.work')) {
                  @if (editing() === f.key) { <button class="btn small" [disabled]="!editValue.trim()" (click)="ask('تصحيح «' + f.label + '»', '/field', { key: f.key, value: editValue })">احفظ</button><button class="btn ghost small" (click)="editing.set(null)">إلغاء</button> }
                  @else if (f.status !== 'ok' || f.candidates.length) { <button class="btn ghost small" data-testid="edit" (click)="edit(f)">صحّح</button> } }</td></tr>
            }</tbody>
          </table></div>

          <h3>المستندات</h3>
          <ul class="docs">@for (x of d.documents; track x.id) { <li>{{ DOC[x.kind] ?? x.kind }} — <span class="chip {{ x.status === 'read' ? 'ok' : x.status === 'pending_read' ? 'violet' : 'warn' }}">{{ DS[x.status] ?? x.status }}</span>@if (x.error) { <span class="small muted"> · {{ x.error }}</span> }</li> } @empty { <li class="muted">لا مستندات.</li> }</ul>
          <p class="small muted">لا يُعرض محتوى المستندات هنا.</p>

          @if (d.handoff) {
            <h3>طلب التحويل {{ d.handoff.ref }} <span class="chip">{{ d.handoff.status === 'open' ? 'مفتوح' : 'مغلق' }}</span></h3>
            <div class="small">بموافقة العميل · {{ clock(d.handoff.at) }}@if (d.handoff.summary.reason) { · السبب: {{ d.handoff.summary.reason }} }</div>
            @if (d.handoff.summary.stuck.length) { <div class="small">عالق في: {{ d.handoff.summary.stuck.join('، ') }}</div> }
          }

          <h3>المسار</h3>
          <ol class="tl small">@for (e of d.timeline; track $index) { <li>{{ EV[e.event] ?? e.event }} · {{ clock(e.at) }}</li> }</ol>
          @if (d.history.length) {
            <h3>إجراءات الموظفين</h3>
            <ul class="small">@for (h of d.history; track $index) { <li>{{ clock(h.at) }} — {{ h.staff }}: {{ AT[h.action] ?? h.action }}@if (h.reason) { («{{ h.reason }}») }</li> }</ul>
          }
        </section>
      }
    </div>
    @if (err()) { <div class="note err" role="alert">{{ err() }}</div> }
    @if (cmd(); as c) { <adm-confirm [cmd]="c" (closed)="cmd.set(null)" (done)="after($event)" /> }
    @if (toast()) { <div class="toast" role="status">{{ toast() }}</div> }
  `,
  styles: `
    .filters { margin-bottom: 10px; } .q { width: 160px; }
    .layout { display: grid; gap: 12px; } .layout.open { grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); }
    @media (max-width: 960px) { .layout.open { grid-template-columns: 1fr; } }
    tr.sel { background: var(--brand-soft); } .acts { white-space: nowrap; } .row.acts { gap: 6px; }
    .sel { width: auto; min-height: 36px; padding: 4px 8px; }
    .btn.small { min-height: 36px; padding: 6px 12px; font-size: .9rem; }
    .small-choice { min-height: 30px; padding: 2px 10px; font-size: .8rem; margin-top: 4px; }
    .docs { margin: 0; padding-inline-start: 18px; } .tl { margin: 0; padding-inline-start: 18px; max-height: 180px; overflow: auto; }
    .toast { position: fixed; bottom: 16px; inset-inline-start: 16px; background: var(--night); color: #fff; padding: 10px 14px; border-radius: 12px; z-index: 60; }
  `,
})
export class AdminCases implements OnInit {
  private api = inject(Api);
  st = inject(AdminState);
  focus = input<string | null>(null);
  filters = [{ v: 'all', l: 'الكل' }, { v: 'stuck', l: 'المتوقفة' }, { v: 'mine', l: 'طلباتي' }, { v: 'unassigned', l: 'غير مستلمة' }, { v: 'handoff', l: 'طلب موظف' }];
  only = signal('all');
  q = '';
  rows = signal<any[]>([]);
  staff = signal<any[]>([]);
  detail = signal<any>(null);
  loading = signal(false);
  err = signal('');
  cmd = signal<Cmd | null>(null);
  toast = signal('');
  editing = signal<string | null>(null);
  editValue = '';
  notifyCode = 'continue';
  assignTo = '';
  FS = FIELD_STATUS; DS = DOC_STATUS; DOC = DOC; EV = EVENT; AT = ACTION_TEXT;
  ar = ar; ago = ago; clock = clock; minutes = minutes;
  wide = () => ['admin', 'ops'].includes(this.st.me()?.role ?? '');
  constructor() {
    effect(() => { const f = this.focus(); if (f) { this.q = f; this.load().then(() => { const r = this.rows().find((x) => x.ref === f); if (r && (r.assignee?.id === this.st.me()?.id || this.wide())) this.open(f); }); } });
  }
  ngOnInit() { if (!this.focus()) this.load(); }
  async load() {
    if (!this.st.can('cases.view')) return;
    this.loading.set(true);
    try {
      const r = await this.api.get(`/api/admin/cases?only=${this.only()}&q=${encodeURIComponent(this.q.trim())}`);
      this.rows.set(r.cases); this.staff.set(r.staff); this.err.set('');
    } catch (e) { this.err.set((e as ApiError).message); } finally { this.loading.set(false); }
  }
  async open(ref: string) {
    try { this.detail.set(await this.api.get(`/api/admin/cases/${ref}`)); this.editing.set(null); this.err.set(''); } catch (e) { this.err.set((e as ApiError).message); }
  }
  async claim(ref: string) {
    try { await this.api.post(`/api/admin/cases/${ref}/claim`, {}); await this.load(); await this.open(ref); this.flash('استلمت الطلب. التفاصيل والإجراءات متاحة لك الآن.'); }
    catch (e) { this.err.set((e as ApiError).message); await this.load(); }
  }
  edit(f: any) { this.editing.set(f.key); this.editValue = f.value ?? f.candidates[0]?.value ?? ''; }
  ask(title: string, path: string, body: Record<string, unknown>) { this.cmd.set({ title, url: `/api/admin/cases/${this.detail().ref}${path}`, body, preview: false }); }
  async after(r: any) {
    const ref = this.detail()?.ref;
    this.flash(r?.duplicate ? 'هذه الرسالة أُرسلت اليوم؛ ما كررناها' : r?.results ? `أُعيدت قراءة ${ar(r.results.length)} مستند` : 'تم وسُجّل باسمك');
    this.editing.set(null);
    await this.load();
    if (ref && (r?.fields || this.rows().some((x) => x.ref === ref && (x.assignee?.id === this.st.me()?.id || this.wide())))) await this.open(ref); else this.detail.set(null);
  }
  flash(m: string) { this.toast.set(m); setTimeout(() => this.toast.set(''), 4500); }
}
