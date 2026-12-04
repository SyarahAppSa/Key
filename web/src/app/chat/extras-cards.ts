import { Component, OnDestroy, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError, AR, type DraftView } from '../core/api';

const fmtTime = (ms: number) => new Date(ms).toLocaleString('ar-SA', { weekday: 'long', hour: 'numeric', minute: '2-digit' });

/* ======================= اطلب الورقة من صاحبها ======================= */
@Component({
  selector: 'mft-doc-request',
  template: `
    <div class="card stack" aria-labelledby="dr-h" data-testid="doc-request">
      <h3 id="dr-h">رابط لصاحب {{ req().kindLabel }}</h3>
      @if (req().status === 'fulfilled') {
        <p class="note ok">وصلت {{ req().kindLabel }}، وتقدر تكمل من هنا.</p>
      } @else if (req().status !== 'pending') {
        <p class="note warn small">الرابط {{ req().status === 'revoked' ? 'ملغى' : 'منتهي' }}.</p>
      } @else {
        <p class="small muted">أرسله لصاحب الورقة. يفتح له خانة رفع {{ req().kindLabel }} فقط، وما يشوف شيء من طلبك. ينتهي {{ until() }}.</p>
        <label class="sr-only" for="dr-url">الرابط</label>
        <input id="dr-url" class="ltr" readonly [value]="req().url" (focus)="$any($event.target).select()" data-testid="doc-request-url" />
        <div class="row">
          <button class="btn" (click)="copy()">{{ copied() ? 'تم النسخ' : 'نسخ الرابط' }}</button>
          @if (canShare) { <button class="btn secondary" (click)="share()">مشاركة</button> }
          <span class="spacer"></span>
          <button class="btn ghost small" (click)="revoke()">إلغاء الرابط</button>
        </div>
      }
    </div>
  `,
})
export class DocRequestCard {
  api = inject(Api);
  draftId = input.required<string>();
  req = input.required<{ id: string; kindLabel: string; url?: string; expiresAt: number; status: string }>();
  revoked = output<string>();
  copied = signal(false);
  canShare = typeof navigator !== 'undefined' && !!(navigator as any).share;
  until = computed(() => fmtTime(this.req().expiresAt));
  async copy() { try { await navigator.clipboard.writeText(this.req().url ?? ''); this.copied.set(true); } catch { (document.getElementById('dr-url') as HTMLInputElement)?.select(); } }
  async share() { try { await (navigator as any).share({ title: 'رفع مستند لسيارة آب', text: `ارفع ${this.req().kindLabel} من هنا`, url: this.req().url }); } catch {} }
  async revoke() { try { await this.api.del(`/api/drafts/${this.draftId()}/doc-requests/${this.req().id}`); this.revoked.emit(this.req().id); } catch {} }
}

/* ======================= صوّرها بجوالك وكمّل على الكمبيوتر ======================= */
@Component({
  selector: 'mft-phone-link',
  imports: [FormsModule],
  template: `
    <div class="card stack" aria-labelledby="pl-h" data-testid="phone-link">
      <div class="row"><h3 id="pl-h">صوّرها بجوالك وكمّل على الكمبيوتر</h3><span class="spacer"></span><button class="btn ghost small" (click)="close()">إغلاق</button></div>
      @if (err()) { <p class="note err">{{ err() }}</p> }
      @switch (state()) {
        @case ('pending') {
          <div class="qr-row">
            @if (qr()) { <img [src]="qr()" alt="رمز QR لفتح صفحة التصوير في جوالك" width="200" height="200" class="qr" /> }
            <ol class="small">
              <li>افتح كاميرا جوالك وامسح الرمز.</li>
              <li>بيظهر لك رمز من ٤ أرقام على الجوال، اكتبه هنا.</li>
              <li>صوّر الأوراق، وتظهر هنا مباشرة.</li>
            </ol>
          </div>
          <p class="small muted">الرمز صالح لمرة واحدة وينتهي خلال ١٠ دقائق.</p>
        }
        @case ('claimed') {
          <form class="stack" (ngSubmit)="confirm()">
            <label class="field"><span class="lbl">اكتب الرمز الظاهر على جوالك</span>
              <input name="code" [(ngModel)]="code" class="ltr otp" inputmode="numeric" maxlength="4" autocomplete="off" data-testid="link-code" /></label>
            <button class="btn" type="submit" [disabled]="code.length < 4">تأكيد الربط</button>
            <p class="small muted">إذا ما مسحت الرمز بنفسك، لا تأكد واضغط «إغلاق».</p>
          </form>
        }
        @case ('confirmed') {
          <p class="note ok">تم ربط جوالك. صوّر الأوراق من الجوال، وتظهر هنا وتكمل المراجعة على الكمبيوتر.</p>
          @if (uploads()) { <p class="small">وصلت {{ ar(uploads()) }} من الجوال.</p> }
        }
        @default {
          <p class="note warn">{{ state() === 'expired' ? 'انتهت صلاحية الرمز.' : 'أُلغي الربط.' }}</p>
          <button class="btn secondary" (click)="start()">رمز جديد</button>
        }
      }
    </div>
  `,
  styles: `.qr-row { display: flex; gap: 16px; align-items: center; flex-wrap: wrap; } .qr { border: 1px solid var(--line); border-radius: 12px; background: #fff; } .otp { font-size: 1.5rem; letter-spacing: .4em; text-align: center; max-width: 200px; }`,
})
export class PhoneLinkCard implements OnInit, OnDestroy {
  api = inject(Api);
  draftId = input.required<string>();
  changed = output<void>();
  closed = output<void>();
  said = output<string>();
  state = signal('pending');
  qr = signal('');
  err = signal('');
  uploads = signal(0);
  code = '';
  ar = AR;
  private id = '';
  private timer: any;
  ngOnInit() { this.start(); }
  ngOnDestroy() { clearInterval(this.timer); }
  async start() {
    this.err.set(''); clearInterval(this.timer);
    try {
      const r = await this.api.post(`/api/drafts/${this.draftId()}/device-links`, {});
      this.id = r.id; this.qr.set(r.qr); this.state.set('pending'); this.uploads.set(0);
      this.timer = setInterval(() => this.poll(), 2000);
    } catch (e) { this.err.set((e as ApiError).message); }
  }
  async poll() {
    try {
      const s = await this.api.get(`/api/drafts/${this.draftId()}/device-links/${this.id}`);
      if (s.uploads !== this.uploads()) { this.uploads.set(s.uploads); this.changed.emit(); }
      this.state.set(s.status);
      if (!['pending', 'claimed', 'confirmed'].includes(s.status)) clearInterval(this.timer);
    } catch {}
  }
  async confirm() {
    this.err.set('');
    try {
      const r = await this.api.post(`/api/drafts/${this.draftId()}/device-links/${this.id}/confirm`, { code: this.code });
      this.code = '';
      if (r.ok) { this.state.set('confirmed'); this.said.emit('تم ربط جوالك. صوّر الأوراق منه وتظهر هنا.'); } else this.err.set(r.message);
      this.poll();
    } catch (e) { this.err.set((e as ApiError).message); }
  }
  async close() { clearInterval(this.timer); if (this.id && this.state() !== 'confirmed') await this.api.del(`/api/drafts/${this.draftId()}/device-links/${this.id}`).catch(() => null); this.closed.emit(); }
}

/* ======================= ورّني من وين جبت الرقم ======================= */
@Component({
  selector: 'mft-source',
  imports: [FormsModule],
  template: `
    <div class="mft-modal" (click)="$event.target === $event.currentTarget && closed.emit()" (keydown.escape)="closed.emit()">
      <div class="card stack" role="dialog" aria-modal="true" aria-labelledby="src-h" data-testid="source-viewer">
        <div class="row"><h3 id="src-h">من وين جبنا {{ data()?.label ?? '' }}</h3><span class="spacer"></span><button class="btn ghost small" (click)="closed.emit()" #x>إغلاق</button></div>
        @if (loading()) { <p class="row muted"><span class="spinner"></span> نفتح الصفحة…</p> }
        @if (data(); as d) {
          @if (!d.available) { <p class="note info small">هذي القيمة أدخلتها أنت، ما لها مصدر في المستندات.</p> }
          @else {
            <p class="small muted"><span class="fname">{{ d.docName }}</span> · صفحة {{ ar(d.page) }}{{ d.method === 'line' ? ' · ظللنا السطر لأن القيمة ما تطابقت حرفيًا' : d.method === 'none' ? ' · ما حددنا مكانها بدقة' : '' }}</p>
            <div class="page" dir="ltr"><div class="pgin">
              @if (img()) { <img [src]="img()" alt="صفحة المستند" (load)="scroll()" /> }
              @for (b of d.boxes; track $index) {
                <div class="hl" data-testid="source-box" [style.left.%]="b.x * 100 - 0.6" [style.top.%]="b.y * 100 - 0.4" [style.width.%]="b.w * 100 + 1.2" [style.height.%]="b.h * 100 + 0.8"></div>
              }
            </div></div>
            <label class="field"><span class="lbl">{{ d.label }}</span>
              <input [(ngModel)]="value" [class.ltr]="ltr()" data-testid="source-value" /></label>
            <div class="row">
              <button class="btn" (click)="confirm()" data-testid="source-confirm">{{ value === d.value ? 'صحيح، اعتمدها' : 'احفظ التصحيح' }}</button>
            </div>
          }
        }
        @if (err()) { <p class="note err">{{ err() }}</p> }
      </div>
    </div>
  `,
  styles: `
    .page { border: 1px solid var(--line); border-radius: 8px; overflow: auto; max-height: 55vh; } .pgin { position: relative; }
    .page img { width: 100%; display: block; }
    .hl { position: absolute; border: 3px solid var(--brand); background: rgba(109, 66, 236, .16); border-radius: 4px; box-shadow: 0 0 0 4px rgba(255, 214, 0, .5); }
  `,
})
export class SourceViewer implements OnInit, OnDestroy {
  api = inject(Api);
  draft = input.required<DraftView>();
  field = input.required<string>();
  updated = output<DraftView>();
  closed = output<void>();
  data = signal<any>(null);
  img = signal('');
  loading = signal(true);
  err = signal('');
  value = '';
  ar = AR;
  ltr = computed(() => ['crNumber', 'vatNumber', 'addrShortCode', 'addrBuildingNo', 'addrPostalCode', 'addrAdditionalNo'].includes(this.field()));
  async ngOnInit() {
    try {
      const d = await this.api.get(`/api/drafts/${this.draft().id}/fields/${this.field()}/source`);
      this.data.set(d); this.value = d.value ?? this.draft().fields[this.field()].value ?? '';
      if (d.available) {
        // الصورة تُجلب بجلسة المالك ولا تُخزّن
        const r = await fetch(d.image, { credentials: 'same-origin' });
        if (r.ok) this.img.set(URL.createObjectURL(await r.blob()));
      }
    } catch (e) { this.err.set((e as ApiError).message); }
    finally { this.loading.set(false); }
  }
  ngOnDestroy() { if (this.img()) URL.revokeObjectURL(this.img()); }
  scroll() { queueMicrotask(() => document.querySelector('.page .hl')?.scrollIntoView({ block: 'center', behavior: 'smooth' })); }
  async confirm() {
    this.err.set('');
    try {
      const f = this.draft().fields[this.field()];
      // تأكيد قيمة غير مؤكدة أو تصحيحها يُسجّل كإدخال من العميل
      if (this.value !== f.value || f.status !== 'ok') this.updated.emit(await this.api.patch(`/api/drafts/${this.draft().id}/fields`, { [this.field()]: this.value }));
      this.closed.emit();
    } catch (e) { this.err.set((e as ApiError).message); }
  }
}

/* ======================= أكمل مع موظف ======================= */
const REASONS: [string, string][] = [['doc_unclear', 'مستند ما انقرأ'], ['data_mismatch', 'بيانات غلط'], ['no_document', 'ما عندي مستند'], ['other', 'شيء ثاني']];
@Component({
  selector: 'mft-handoff',
  imports: [FormsModule],
  template: `
    <div class="card stack" aria-labelledby="ho-h" data-testid="handoff">
      <div class="row"><h3 id="ho-h">أكمل مع موظف</h3><span class="spacer"></span><button class="btn ghost small" (click)="closed.emit()">إلغاء</button></div>
      <p class="small muted">وش اللي موقفك؟ (اختياري)</p>
      <div class="row">
        @for (r of reasons; track r[0]) { <button type="button" class="choice small" [attr.aria-pressed]="reason() === r[0]" (click)="pick(r[0])">{{ r[1] }}</button> }
      </div>
      @if (s(); as x) {
        <div class="sum stack">
          <b>هذا اللي بيشوفه الموظف:</b>
          <ul class="small">
            <li>رقم الطلب: <span class="num">{{ x.summary.caseRef }}</span></li>
            <li>وصلت لخطوة: {{ x.summary.step }}</li>
            @if (x.summary.reason) { <li>السبب: {{ x.summary.reason }}</li> }
            @if (x.summary.stuck.length) { <li>الموقف: {{ x.summary.stuck.join('، ') }}</li> }
            @if (x.summary.missingDocuments.length) { <li>مستندات ناقصة: {{ x.summary.missingDocuments.join('، ') }}</li> }
            @if (x.summary.missingFields.length) { <li>حقول ناقصة أو تحتاج مراجعة: {{ fieldsText(x.summary.missingFields) }}</li> }
          </ul>
          <p class="small muted">ما نشارك محتوى مستنداتك ولا قيم الحقول ولا أي رموز تحقق.</p>
        </div>
        <label class="row consent"><input type="checkbox" [(ngModel)]="agree" data-testid="handoff-consent" /> أوافق على مشاركة هذا الملخص مع موظف سيارة آب</label>
        <button class="btn" (click)="send()" [disabled]="!agree || busy()" data-testid="handoff-send">شارك مع موظف</button>
      } @else { <p class="row muted small"><span class="spinner"></span> نجهّز الملخص…</p> }
      @if (err()) { <p class="note err">{{ err() }}</p> }
    </div>
  `,
  styles: `.sum { background: var(--bg); border-radius: 12px; padding: 10px 12px; gap: 4px; } ul { margin: 0; padding-inline-start: 18px; } .consent input { width: 22px; min-height: 22px; }`,
})
export class HandoffCard implements OnInit {
  api = inject(Api);
  draftId = input.required<string>();
  done = output<string>();
  closed = output<void>();
  reasons = REASONS;
  reason = signal('');
  s = signal<any>(null);
  busy = signal(false);
  err = signal('');
  agree = false;
  ngOnInit() { this.load(); }
  async load() { this.s.set(await this.api.post(`/api/drafts/${this.draftId()}/handoff/preview`, { reason: this.reason() })); }
  pick(r: string) { this.reason.set(this.reason() === r ? '' : r); this.agree = false; this.load(); }
  fieldsText(f: { label: string }[]) { return f.map((x) => x.label).join('، '); }
  async send() {
    this.busy.set(true); this.err.set('');
    try { const r = await this.api.post(`/api/drafts/${this.draftId()}/handoff`, { consent: this.agree, hash: this.s().hash, reason: this.reason() }); this.done.emit(r.ref); }
    catch (e) { const er = e as ApiError; this.err.set(er.message); if (er.code === 'stale_summary') { this.agree = false; this.load(); } }
    finally { this.busy.set(false); }
  }
}
