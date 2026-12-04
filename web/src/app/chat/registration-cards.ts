import { Component, computed, effect, inject, input, output, signal, OnDestroy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError, AR, type DraftView, type FieldView } from '../core/api';

const KIND: Record<string, string> = { cr: 'السجل التجاري', vat: 'شهادة الضريبة', address: 'العنوان الوطني', authorization: 'خطاب التفويض', unknown: 'غير معروف' };
const DOC_STATUS: Record<string, [string, string]> = { read: ['تمت القراءة', 'ok'], needs_review: ['تحتاج مراجعة', 'warn'], rejected: ['مرفوض', 'err'], processing: ['جاري القراءة', 'violet'], uploaded: ['تم الرفع', 'violet'] };

/* ======================= رفع المستندات ======================= */
@Component({
  selector: 'mft-upload',
  template: `
    <div class="card stack" aria-labelledby="up-h">
      <h3 id="up-h">ارفع سجل شركتك والعنوان الوطني</h3>
      <p class="muted small">السجل التجاري، شهادة التسجيل الضريبي، والعنوان الوطني. PDF أو JPG أو PNG حتى {{ maxMb() }} ميجابايت للملف. دفعة واحدة أو كل ملف على حدة.</p>
      <label class="drop" [class.over]="over()" (dragover)="$event.preventDefault(); over.set(true)" (dragleave)="over.set(false)" (drop)="drop($event)">
        <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" (change)="pick($event)" data-testid="doc-input" />
        <span><b>اختر الملفات</b> أو اسحبها هنا</span>
      </label>
      <ul class="docs" aria-live="polite">
        @for (u of uploading(); track u.id) {
          <li class="doc"><span class="spinner" aria-hidden="true"></span><span class="name">{{ u.name }}</span><span class="spacer"></span><span class="chip violet">جاري القراءة…</span></li>
        }
        @for (d of docs(); track d.id) {
          <li class="doc stack">
            <div class="row">
              <span class="name">{{ d.name }}</span>
              @if (d.kind !== 'unknown') { <span class="chip">{{ kind[d.kind] }}</span> }
              <span class="spacer"></span>
              <span class="chip {{ st(d.status)[1] }}">{{ st(d.status)[0] }}</span>
            </div>
            @if (d.error) { <p class="note {{ d.status === 'rejected' ? 'err' : 'warn' }} small">{{ d.error }}</p> }
            @if (d.flags.includes('untrusted_instructions_ignored')) { <p class="note info small">وجدنا في المستند نصًا يشبه التعليمات، وتجاهلناه. نقرأ الحقول فقط.</p> }
            <div class="row">
              <label class="btn ghost small">استبدال<input type="file" class="sr-only" accept=".pdf,.jpg,.jpeg,.png" (change)="replace(d.id, $event)" /></label>
              <button class="btn ghost small" (click)="remove(d.id)">حذف</button>
            </div>
          </li>
        }
      </ul>
      @if (error()) { <p class="note err">{{ error() }}</p> }
    </div>
  `,
  styles: `
    .drop { border: 2px dashed color-mix(in srgb, var(--brand) 40%, var(--line)); border-radius: 14px; padding: 22px; text-align: center; cursor: pointer; background: var(--bg); display: block; }
    .drop.over { background: var(--brand-soft); }
    .drop input { position: absolute; opacity: 0; width: 1px; height: 1px; }
    .docs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    .doc { border: 1px solid var(--bg-2); border-radius: 12px; padding: 10px; display: flex; gap: 8px; align-items: center; }
    .doc.stack { align-items: stretch; gap: 4px; }
    .name { font-weight: 500; overflow-wrap: anywhere; }
  `,
})
export class UploadCard {
  api = inject(Api);
  draft = input.required<DraftView>();
  updated = output<DraftView>();
  said = output<string>();
  over = signal(false);
  error = signal('');
  uploading = signal<{ id: number; name: string }[]>([]);
  kind = KIND;
  docs = computed(() => this.draft().documents.filter((d) => !d.replaced));
  maxMb = computed(() => Math.round((this.api.config()?.upload?.maxBytes ?? 10485760) / 1048576));
  st = (s: string) => DOC_STATUS[s] ?? [s, ''];
  private seq = 0;
  pick(e: Event) { const i = e.target as HTMLInputElement; this.send([...(i.files ?? [])]); i.value = ''; }
  drop(e: DragEvent) { e.preventDefault(); this.over.set(false); this.send([...(e.dataTransfer?.files ?? [])]); }
  async send(files: File[], replaceId?: string) {
    this.error.set('');
    await Promise.all(files.map(async (f) => {
      const id = ++this.seq;
      this.uploading.update((u) => [...u, { id, name: f.name }]);
      try {
        const r = await this.api.upload(`/api/drafts/${this.draft().id}/documents${replaceId ? '?replace=' + replaceId : ''}`, f);
        this.updated.emit(r.draft);
        const d = r.document;
        if (d.status === 'read') this.said.emit(`قرأت ${KIND[d.kind] ?? 'المستند'}.`);
        else if (d.status === 'needs_review') this.said.emit(`${d.name}: ${d.error}`);
        else this.said.emit(`لم أقبل ${d.name}: ${d.error}`);
      } catch (e) { this.error.set((e as ApiError).message); }
      finally { this.uploading.update((u) => u.filter((x) => x.id !== id)); }
    }));
  }
  replace(id: string, e: Event) { const i = e.target as HTMLInputElement; if (i.files?.[0]) this.send([i.files[0]], id); i.value = ''; }
  async remove(id: string) { try { this.updated.emit(await this.api.del(`/api/drafts/${this.draft().id}/documents/${id}`)); } catch (e) { this.error.set((e as ApiError).message); } }
}

/* ======================= بطاقة المراجعة ======================= */
const GROUPS: { title: string; keys: string[] }[] = [
  { title: 'بيانات المنشأة', keys: ['companyName', 'crNumber', 'vatNumber'] },
  { title: 'العنوان الوطني', keys: ['addrShortCode', 'addrBuildingNo', 'addrStreet', 'addrDistrict', 'addrCity', 'addrPostalCode', 'addrAdditionalNo'] },
  { title: 'التواصل', keys: ['email', 'phone'] },
  { title: 'ممثل المنشأة', keys: ['repName'] },
];
const LTR = ['crNumber', 'vatNumber', 'addrShortCode', 'addrBuildingNo', 'addrPostalCode', 'addrAdditionalNo', 'email', 'phone'];
const SRC: Record<string, string> = { document: 'من المستند', customer: 'أدخلته', verified: 'متحقق من المصدر' };
const STATUS: Record<string, [string, string]> = { ok: ['', ''], needs_review: ['تحتاج مراجعة', 'warn'], missing: ['ناقص', 'warn'], conflict: ['متعارض', 'err'], invalid: ['غير صحيح', 'err'] };

@Component({
  selector: 'mft-review',
  imports: [FormsModule],
  template: `
    <div class="card stack" aria-labelledby="rv-h">
      <h3 id="rv-h">راجع بيانات المنشأة</h3>
      @if (summary()) { <p class="muted small">{{ summary() }}</p> }
      @for (g of groups; track g.title) {
        <fieldset class="grp">
          <legend>{{ g.title }}</legend>
          <div class="grid2">
            @for (k of g.keys; track k) {
              @let f = draft().fields[k];
              <div class="fld">
                <label class="field" [attr.for]="'f-' + k">
                  <span class="lbl row">{{ f.label }}
                    @if (f.status !== 'ok') { <span class="chip {{ status[f.status][1] }}">{{ status[f.status][0] }}</span> }
                    @else if (f.source) { <span class="chip {{ f.source === 'verified' ? 'ok' : '' }}">{{ src[f.source] }}{{ f.docName && f.source === 'document' ? ' · ' + shortDoc(f) : '' }}</span> }
                  </span>
                </label>
                <input [id]="'f-' + k" [name]="k" [class.ltr]="ltr.includes(k)" [ngModel]="local()[k] ?? f.value ?? ''" (ngModelChange)="edit(k, $event)" (blur)="save(k)" (keydown.enter)="save(k)"
                  [attr.aria-invalid]="f.status === 'invalid' || f.status === 'conflict'" [attr.inputmode]="k === 'phone' ? 'tel' : k === 'email' ? 'email' : null" [attr.autocomplete]="k === 'phone' ? 'tel' : k === 'email' ? 'email' : 'off'"
                  [attr.aria-describedby]="f.note ? 'n-' + k : null" [attr.data-testid]="'f-' + k" />
                @if (f.note) { <span class="small muted" [id]="'n-' + k">{{ f.note }}</span> }
                @if (f.status === 'conflict') {
                  <div class="row">
                    @for (c of f.candidates; track $index) {
                      <button type="button" class="choice small" (click)="choose(k, c.value)">{{ c.value }} <span class="muted">(<span class="fname">{{ c.docName }}</span>)</span></button>
                    }
                  </div>
                }
              </div>
            }
          </div>
        </fieldset>
      }
      <div class="auth stack">
        <b>إثبات التفويض</b>
        @if (draft().authorization.satisfied) {
          <p class="note ok small">{{ draft().authorization.basis === 'cr_manager' ? 'الممثل مدير مسجّل في السجل التجاري.' : draft().authorization.basis === 'authorization_letter' ? 'أرفقت خطاب تفويض باسم الممثل. سيُراجع الطلب من فريق التحقق قبل التفعيل.' : 'لا يتطلب المسار الحالي إثباتًا إضافيًا.' }}</p>
        } @else {
          <p class="note warn small">المطلوب: {{ draft().authorization.requirement }}</p>
          <label class="btn secondary small">إرفاق خطاب تفويض<input type="file" class="sr-only" accept=".pdf,.jpg,.jpeg,.png" (change)="letter($event)" /></label>
        }
      </div>
      @if (error()) { <p class="note err" role="alert">{{ error() }}</p> }
      <button class="btn block" (click)="confirm()" [disabled]="!ready() || busy()" data-testid="confirm-review">
        @if (busy()) { <span class="spinner"></span> }
        {{ confirmLabel() }}
      </button>
      @if (!ready()) { <p class="small muted">باقي: {{ remaining() }}</p> }
    </div>
  `,
  styles: `
    .grp { border: 0; padding: 0; margin: 0; } legend { font-weight: 700; margin-bottom: 8px; color: var(--ink-2); }
    .fld { display: flex; flex-direction: column; gap: 4px; }
    .auth { border-top: 1px solid var(--bg-2); padding-top: 12px; }
    .choice.small { font-size: 0.85rem; min-height: 34px; padding: 4px 10px; }
  `,
})
export class ReviewCard {
  api = inject(Api);
  draft = input.required<DraftView>();
  updated = output<DraftView>();
  confirmed = output<{ challengeId: string; expiresIn: number; resendAfter: number; sentTo: string }>();
  groups = GROUPS; ltr = LTR; src = SRC; status = STATUS;
  local = signal<Record<string, string>>({});
  busy = signal(false);
  error = signal('');
  ready = computed(() => !this.draft().blocking.length && this.draft().authorization.satisfied && !Object.keys(this.local()).length);
  remaining = computed(() => [...this.draft().blocking.map((b) => b.label), ...(this.draft().authorization.satisfied ? [] : ['إثبات التفويض'])].join('، ') || 'حفظ التعديلات');
  summary = computed(() => {
    const f = this.draft().fields;
    const read = Object.values(f).filter((x) => x.source === 'document' || x.source === 'verified').length;
    return read ? `قرأت ${AR(read)} حقلًا من مستنداتك. كل قيمة تظهر مع مصدرها، وتقدر تعدّلها.` : '';
  });
  confirmLabel = computed(() => {
    const p = this.draft().fields['phone'].value;
    return p ? `أؤكد بيانات «${this.draft().fields['companyName'].value ?? 'المنشأة'}» وأرسل الرمز إلى ${p.replace('+966', '0').replace(/(\d{3})\d{4}(\d{3})/, '$1****$2')}` : 'أؤكد البيانات وأرسل رمز التحقق';
  });
  shortDoc(f: FieldView) { return f.page ? `ص${AR(f.page)}` : ''; }
  edit(k: string, v: string) { this.local.update((l) => ({ ...l, [k]: v })); }
  async save(k: string) {
    const v = this.local()[k];
    if (v === undefined) return;
    if (v === (this.draft().fields[k].value ?? '')) { this.drop(k); return; }
    await this.patch({ [k]: v }); this.drop(k);
  }
  choose(k: string, v: string) { this.patch({ [k]: v }); }
  private drop(k: string) { this.local.update((l) => { const c = { ...l }; delete c[k]; return c; }); }
  private async patch(p: Record<string, string>) {
    this.error.set('');
    try { this.updated.emit(await this.api.patch(`/api/drafts/${this.draft().id}/fields`, p)); }
    catch (e) { this.error.set((e as ApiError).message); }
  }
  async letter(e: Event) {
    const i = e.target as HTMLInputElement;
    if (!i.files?.[0]) return;
    try { this.updated.emit((await this.api.upload(`/api/drafts/${this.draft().id}/documents`, i.files[0])).draft); } catch (er) { this.error.set((er as ApiError).message); }
    i.value = '';
  }
  async confirm() {
    // احفظ أي تعديل معلّق قبل تثبيت النسخة
    for (const k of Object.keys(this.local())) await this.save(k);
    this.busy.set(true); this.error.set('');
    try {
      const v = await this.api.post<DraftView>(`/api/drafts/${this.draft().id}/review/confirm`, { hash: this.draft().review.hash });
      const ch = await this.api.post(`/api/drafts/${this.draft().id}/verification/send`, { channel: 'sms' });
      // التحدي أولًا: تحديث الحالة يزيل هذه البطاقة من الصفحة
      this.confirmed.emit(ch);
      this.updated.emit(v);
    } catch (e) {
      const err = e as ApiError;
      this.error.set(err.message);
      if (err.code === 'stale_review') this.updated.emit(await this.api.get(`/api/drafts/${this.draft().id}`));
    } finally { this.busy.set(false); }
  }
}

/* ======================= رمز التحقق ======================= */
@Component({
  selector: 'mft-otp',
  imports: [FormsModule],
  template: `
    <form class="card stack" (ngSubmit)="check()" aria-labelledby="otp-h">
      <h3 id="otp-h">{{ channel() === 'email' ? 'تحقق من بريدك الإلكتروني' : 'أدخل رمز التحقق' }}</h3>
      <p class="muted small">أرسلنا الرمز إلى <span class="num">{{ challenge()?.sentTo }}</span>. اكتبه في خانة التحقق.</p>
      <label class="sr-only" for="otp">رمز التحقق</label>
      <input id="otp" name="otp" class="otp ltr" [(ngModel)]="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*" placeholder="••••••" [attr.data-testid]="channel() === 'email' ? 'otp-email-input' : 'otp-input'" />
      @if (msg()) { <p class="note err" role="alert">{{ msg() }}</p> }
      <button class="btn block" type="submit" [disabled]="code.length < 6 || busy()">@if (busy()) { <span class="spinner"></span> } {{ channel() === 'email' ? 'تحقق من البريد' : 'تحقق وافتح الحساب' }}</button>
      <div class="row">
        <button type="button" class="btn ghost small" (click)="resend()" [disabled]="wait() > 0">{{ wait() > 0 ? 'إعادة الإرسال بعد ' + ar(wait()) + ' ث' : 'أعد إرسال الرمز' }}</button>
        <span class="spacer"></span>
        <button type="button" class="btn ghost small" (click)="changeNumber.emit()">{{ channel() === 'email' ? 'تعديل البريد' : 'تعديل رقم الجوال' }}</button>
      </div>
    </form>
  `,
  styles: `.otp { font-size: 1.6rem; letter-spacing: 0.5em; text-align: center; font-variant-numeric: tabular-nums; }`,
})
export class OtpCard implements OnDestroy {
  api = inject(Api);
  draft = input.required<DraftView>();
  challenge = input<{ challengeId: string; resendAfter: number; sentTo: string } | null>(null);
  /** sms للجوال، email عندما تشترط سياسة التسجيل التحقق من البريد */
  channel = input<'sms' | 'email'>('sms');
  verified = output<DraftView>();
  changeNumber = output<void>();
  newChallenge = output<any>();
  code = '';
  busy = signal(false);
  msg = signal('');
  wait = signal(0);
  ar = AR;
  private t: any;
  constructor() { effect(() => { const c = this.challenge(); if (c) this.countdown(c.resendAfter); }); }
  ngOnDestroy() { clearInterval(this.t); }
  private countdown(s: number) { clearInterval(this.t); this.wait.set(s); this.t = setInterval(() => { this.wait.update((x) => Math.max(0, x - 1)); if (!this.wait()) clearInterval(this.t); }, 1000); }
  async check() {
    const c = this.challenge();
    if (!c) return;
    this.busy.set(true); this.msg.set('');
    try {
      const r = await this.api.post(`/api/drafts/${this.draft().id}/verification/check`, { channel: this.channel(), challengeId: c.challengeId, code: this.code });
      this.code = '';
      if (r.verified) this.verified.emit(r.draft); else this.msg.set(r.message);
    } catch (e) { this.msg.set((e as ApiError).message); }
    finally { this.busy.set(false); }
  }
  async resend() {
    this.msg.set('');
    try { this.newChallenge.emit(await this.api.post(`/api/drafts/${this.draft().id}/verification/send`, { channel: this.channel() })); }
    catch (e) { const er = e as ApiError; this.msg.set(er.message); if (er.details?.retryAfter) this.countdown(er.details.retryAfter); }
  }
}

/* ======================= الاستئناف من جهاز آخر ======================= */
@Component({
  selector: 'mft-resume',
  imports: [FormsModule],
  template: `
    <form class="card stack" (ngSubmit)="step() === 1 ? start() : verify()">
      <h3>أكمل طلبك من هذا الجهاز</h3>
      @if (step() === 1) {
        <label class="field"><span class="lbl">رقم الطلب</span><input name="ref" [(ngModel)]="ref" class="ltr" placeholder="MFT-XXXXXX" autocomplete="off" /></label>
        <label class="field"><span class="lbl">رقم الجوال المسجّل في الطلب</span><input name="phone" [(ngModel)]="phone" class="ltr" inputmode="tel" autocomplete="tel" placeholder="05xxxxxxxx" /></label>
        <button class="btn" type="submit" [disabled]="!ref || !phone">أرسل رمز التحقق</button>
      } @else {
        <p class="muted small">{{ info() }}</p>
        <label class="field"><span class="lbl">رمز التحقق</span><input name="code" [(ngModel)]="code" class="ltr" inputmode="numeric" autocomplete="one-time-code" maxlength="6" /></label>
        <button class="btn" type="submit" [disabled]="code.length < 6">تحقق</button>
      }
      @if (msg()) { <p class="note err">{{ msg() }}</p> }
    </form>
  `,
})
export class ResumeCard {
  api = inject(Api);
  resumed = output<string>();
  ref = ''; phone = ''; code = '';
  step = signal(1); info = signal(''); msg = signal('');
  private challengeId = '';
  async start() {
    this.msg.set('');
    try { const r = await this.api.post('/api/resume/start', { ref: this.ref, phone: this.phone }); this.challengeId = r.challengeId; this.info.set(r.message); this.step.set(2); }
    catch (e) { this.msg.set((e as ApiError).message); }
  }
  async verify() {
    const r = await this.api.post('/api/resume/verify', { ref: this.ref, phone: this.phone, challengeId: this.challengeId, code: this.code });
    if (r.ok) this.resumed.emit(r.draftId); else this.msg.set(r.message);
  }
}
