import { Component, computed, effect, inject, input, output, signal, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError, AR, type DraftView, type FieldView, type DocView } from '../core/api';
import { NgTemplateOutlet } from '@angular/common';
import { CameraCapture, type Uploader, type UploadOutcome } from '../capture/camera';
import { SourceViewer } from './extras-cards';
import { pendingStore, newKey } from '../capture/pending';

const KIND: Record<string, string> = { cr: 'السجل التجاري', vat: 'شهادة الضريبة', address: 'العنوان الوطني', authorization: 'خطاب التفويض', bundle: 'ملف مجمّع', unknown: 'غير معروف' };
const FIELD_LABEL: Record<string, string> = { companyName: 'اسم المنشأة', crNumber: 'رقم السجل', vatNumber: 'الرقم الضريبي', addrShortCode: 'العنوان المختصر', addrBuildingNo: 'رقم المبنى', addrPostalCode: 'الرمز البريدي', addrCity: 'المدينة', addrDistrict: 'الحي', repName: 'اسم المفوض' };
const DOC_STATUS: Record<string, [string, string]> = { split: ['تم الفرز', 'violet'], read: ['تمت القراءة', 'ok'], needs_review: ['تحتاج مراجعة', 'warn'], rejected: ['مرفوض', 'err'], processing: ['جاري القراءة', 'violet'], pending_read: ['محفوظ — بانتظار القراءة', 'violet'], uploaded: ['تم الرفع', 'violet'] };

/* ======================= رفع المستندات ======================= */
const REQUIRED = ['cr', 'vat', 'address'];
type Item = { key: string; name: string; state: 'uploading' | 'failed'; error?: string; blob: Blob; replaceId?: string; show: boolean };
const joinAr = (xs: string[]) => (xs.length <= 1 ? xs.join('') : xs.slice(0, -1).join('، ') + ' و' + xs[xs.length - 1]);

@Component({
  selector: 'mft-upload',
  imports: [CameraCapture],
  template: `
    <div class="card stack" aria-labelledby="up-h">
      <h3 id="up-h">ارفع سجل شركتك والعنوان الوطني</h3>
      <p class="muted small">السجل التجاري، شهادة الضريبة، والعنوان الوطني. PDF أو صور حتى {{ maxMb() }} ميجابايت، وتقدر تختار كل الملفات مرة وحدة. لو كانت كلها في ملف واحد نفرزها لك.</p>
      @if (camMsg()) { <p class="note warn small" role="alert" data-testid="camera-fallback">{{ camMsg() }}</p> }
      <div class="start" data-help="upload-start" (dragover)="$event.preventDefault(); over.set(true)" (dragleave)="over.set(false)" (drop)="drop($event)" [class.over]="over()">
        <label class="btn big" [class.secondary]="false">
          <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" (change)="pick($event)" data-testid="doc-input" class="sr-only" />
          رفع PDF
        </label>
        @if (!camFailed()) { <button type="button" class="btn big secondary" (click)="cam.set(true); camMsg.set('')" [disabled]="cam()" data-testid="open-camera">تصوير بالكاميرا</button> }
      </div>
      @if (desktop) { <button type="button" class="btn ghost small" (click)="phone.emit()" data-testid="phone-link-open">صوّرها بجوالك وكمّل على الكمبيوتر</button> }
      @if (statusLine()) { <p class="note ok small" aria-live="polite" data-testid="upload-status">{{ statusLine() }}</p> }
      @if (cam()) { <mft-camera [uploader]="camUpload" [status]="statusLine()" (closed)="closeCam()" (unavailable)="camUnavailable($event)" /> }
      <ul class="docs" aria-live="polite" data-help="upload-list">
        @for (u of items(); track u.key) {
          @if (u.show || u.state === 'failed') {
            <li class="doc" [attr.data-testid]="'pending-' + u.state">
              @if (u.state === 'uploading') { <span class="spinner" aria-hidden="true"></span> }
              <span class="name">{{ u.name }}</span><span class="spacer"></span>
              @if (u.state === 'uploading') { <span class="chip violet">نرفعه ونقرأه…</span> }
              @else {
                <span class="chip err">{{ u.error || 'ما اكتمل رفعه' }}</span>
                <button class="btn secondary small" (click)="retry(u)">أعد المحاولة</button>
                <button class="btn ghost small" (click)="forget(u)">حذف</button>
              }
            </li>
          }
        }
        @for (d of top(); track d.id) {
          <li class="doc stack" [attr.data-kind]="d.kind">
            <div class="row">
              <span class="name">{{ d.name }}</span>
              @if (d.kind === 'bundle') { <span class="chip violet">فيه {{ ar(children(d.id).length) }} مستندات</span> }
              @else if (d.kind !== 'unknown') { <span class="chip">{{ kind[d.kind] }}</span> }
              <span class="spacer"></span>
              @if (d.kind !== 'bundle') { <span class="chip {{ st(d.status)[1] }}">{{ st(d.status)[0] }}</span> }
            </div>
            @if (d.error) { <p class="note {{ d.status === 'rejected' ? 'err' : 'warn' }} small">{{ d.error }}</p> }
            @if (d.flags.includes('untrusted_instructions_ignored')) { <p class="note info small">وجدنا في المستند نصًا يشبه التعليمات، وتجاهلناه. نقرأ الحقول فقط.</p> }
            @if (d.kind === 'bundle') {
              <ul class="docs parts" [attr.aria-label]="'المستندات داخل ' + d.name">
                @for (c of children(d.id); track c.id) {
                  <li class="doc stack part" [attr.data-kind]="c.kind" data-testid="bundle-part">
                    <div class="row">
                      <span class="chip">{{ kind[c.kind] }}</span>
                      <span class="small muted">{{ pagesText(c) }}</span>
                      <span class="spacer"></span>
                      <span class="chip {{ st(c.status)[1] }}">{{ st(c.status)[0] }}</span>
                    </div>
                    @if (c.fieldsRead.length) { <p class="small muted">{{ fieldsText(c.fieldsRead) }}</p> }
                    @if (c.error) { <p class="note warn small">{{ c.error }}</p> }
                    <div class="row">
                      <label class="btn ghost small">استبدال<input type="file" class="sr-only" accept=".pdf,.jpg,.jpeg,.png" (change)="replace(c.id, $event)" /></label>
                      <button class="btn ghost small" (click)="remove(c.id)">حذف</button>
                    </div>
                  </li>
                }
              </ul>
            }
            <div class="row">
              <label class="btn ghost small">استبدال<input type="file" class="sr-only" accept=".pdf,.jpg,.jpeg,.png" (change)="replace(d.id, $event)" /></label>
              <button class="btn ghost small" (click)="remove(d.id)">حذف</button>
            </div>
          </li>
        }
      </ul>
      @if (missing().length && docs().length) {
        <div class="miss stack">
          @for (k of missing(); track k) {
            <div class="row"><span>باقي {{ kind[k] }}</span><span class="spacer"></span>
              <button class="btn ghost small" (click)="askHolder.emit(k)" [attr.data-testid]="'ask-' + k">الورقة عند غيرك؟ اطلبها من صاحبها</button></div>
          }
        </div>
      }
      @if (error()) { <p class="note err">{{ error() }}</p> }
    </div>
  `,
  styles: `
    .start { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; border-radius: 14px; }
    .start.over { outline: 2px dashed var(--brand); outline-offset: 4px; }
    .btn.big { min-height: 64px; font-size: 1.05rem; border-radius: 16px; cursor: pointer; }
    .docs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    .doc { border: 1px solid var(--bg-2); border-radius: 12px; padding: 10px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .doc.stack { align-items: stretch; gap: 4px; flex-wrap: nowrap; }
    .parts { margin-top: 6px; padding-inline-start: 10px; border-inline-start: 3px solid var(--brand-soft); }
    .name { font-weight: 500; overflow-wrap: anywhere; }
    .miss { gap: 4px; border-top: 1px solid var(--bg-2); padding-top: 8px; }
  `,
})
export class UploadCard implements OnInit, OnDestroy {
  api = inject(Api);
  draft = input.required<DraftView>();
  updated = output<DraftView>();
  said = output<string>();
  askHolder = output<string>();
  phone = output<void>();
  over = signal(false);
  error = signal('');
  items = signal<Item[]>([]);
  cam = signal(false);
  camFailed = signal(false);
  camMsg = signal('');
  kind = KIND;
  ar = AR;
  desktop = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches && window.innerWidth >= 900;
  docs = computed(() => this.draft().documents.filter((d) => !d.replaced));
  top = computed(() => this.docs().filter((d) => !d.parentId));
  children = (id: string) => this.docs().filter((d) => d.parentId === id);
  maxMb = computed(() => Math.round((this.api.config()?.upload?.maxBytes ?? 10485760) / 1048576));
  /** المستندات المقروءة والناقصة (الأجزاء داخل الملف المجمّع تُحسب كل واحد وحده) */
  readKinds = computed(() => new Set(this.docs().filter((d) => d.status === 'read' || d.status === 'needs_review').map((d) => d.kind)));
  missing = computed(() => REQUIRED.filter((k) => !this.readKinds().has(k)));
  statusLine = computed(() => {
    const read = REQUIRED.filter((k) => this.readKinds().has(k)).map((k) => KIND[k]);
    const busy = this.items().filter((i) => i.state === 'uploading').length;
    if (!read.length && !busy) return '';
    const left = this.missing().map((k) => KIND[k]);
    let s = read.length ? `تمت قراءة ${joinAr(read)}.` : '';
    if (busy) s += ` نقرأ ${busy === 1 ? 'ملفًا' : AR(busy) + ' ملفات'} الآن…`;
    else s += left.length ? ` باقي ${joinAr(left)}.` : ' وصلت كل الأوراق المطلوبة.';
    return s.trim();
  });
  st = (s: string) => DOC_STATUS[s] ?? [s, ''];
  pagesText(c: DocView) { return c.pageFrom ? (c.pageFrom === c.pageTo ? `صفحة ${AR(c.pageFrom)}` : `الصفحات ${AR(c.pageFrom)}–${AR(c.pageTo!)}`) : ''; }
  fieldsText(keys: string[]) { return 'قرأنا: ' + keys.filter((k) => FIELD_LABEL[k]).map((k) => FIELD_LABEL[k]).slice(0, 4).join('، '); }
  private onlineHandler = () => this.items().filter((i) => i.state === 'failed').forEach((i) => this.retry(i));
  private loadedFor = '';

  ngOnInit() { window.addEventListener('online', this.onlineHandler); this.syncPending(); }
  ngOnDestroy() { window.removeEventListener('online', this.onlineHandler); }
  /** ملفات بقيت على الجهاز من زيارة سابقة أو انقطاع: تظهر وتُعاد كل واحدة وحدها */
  async syncPending() {
    const id = this.draft().id;
    const stored = await pendingStore.list(id);
    const known = new Set(this.items().map((i) => i.key));
    const add = stored.filter((p) => !known.has(p.id)).map((p): Item => ({ key: p.id, name: p.name, state: 'failed', error: 'ما اكتمل رفعه', blob: p.blob, replaceId: p.replaceId, show: true }));
    if (add.length) { this.items.update((l) => [...l, ...add]); if (this.loadedFor !== id) this.said.emit(`فيه ${add.length === 1 ? 'ملف' : AR(add.length) + ' ملفات'} ما اكتمل رفعها من آخر مرة. اضغط «أعد المحاولة» عند كل واحد.`); }
    this.loadedFor = id;
  }
  pick(e: Event) { const i = e.target as HTMLInputElement; this.send([...(i.files ?? [])]); i.value = ''; }
  drop(e: DragEvent) { e.preventDefault(); this.over.set(false); this.send([...(e.dataTransfer?.files ?? [])]); }
  async send(files: File[], replaceId?: string) {
    this.error.set('');
    await Promise.all(files.map((f) => this.run(newKey(), f.name, f, replaceId, true).catch(() => null)));
  }
  camUpload: Uploader = async (file, replaceId) => (await this.run(newKey(), file.name, file, replaceId, false)) as UploadOutcome;
  retry(u: Item) { this.run(u.key, u.name, u.blob, u.replaceId, true).catch(() => null); }
  async forget(u: Item) { await pendingStore.remove(u.key); this.items.update((l) => l.filter((x) => x.key !== u.key)); }
  closeCam() { this.cam.set(false); this.syncPending(); }
  camUnavailable(m: string) { this.cam.set(false); this.camFailed.set(true); this.camMsg.set(m); }

  /** رفع ملف واحد: يُحفظ على الجهاز حتى يؤكد الخادم الاستلام، والقراءة تبدأ فور اكتمال الرفع */
  private async run(key: string, name: string, blob: Blob, replaceId: string | undefined, show: boolean) {
    const draftId = this.draft().id;
    await pendingStore.put({ id: key, draftId, name, type: blob.type, blob, replaceId, createdAt: Date.now() });
    this.items.update((l) => [...l.filter((x) => x.key !== key), { key, name, state: 'uploading', blob, replaceId, show }]);
    try {
      const file = blob instanceof File ? blob : new File([blob], name, { type: blob.type });
      const r = await this.api.upload(`/api/drafts/${draftId}/documents${replaceId ? '?replace=' + replaceId : ''}`, file);
      await pendingStore.remove(key);
      this.items.update((l) => l.filter((x) => x.key !== key));
      this.updated.emit(r.draft);
      const d = r.document;
      if (show) {
        if (d.status === 'split') this.said.emit(`لقيت في ${d.name}: ${joinAr(d.parts.map((p: any) => KIND[p.kind]))}، وقرأت كل واحد لحاله.`);
        else if (d.status === 'read') this.said.emit(`قرأت ${KIND[d.kind] ?? 'المستند'}.`);
        else if (d.status === 'needs_review') this.said.emit(`${d.name}: ${d.error}`);
        else this.said.emit(`لم أقبل ${d.name}: ${d.error}`);
      }
      return { ...d, kindLabel: KIND[d.kind] };
    } catch (e) {
      const er = e as ApiError;
      const retryable = !(er instanceof ApiError) || er.status >= 500 || er.status === 429 || er.status === 408;
      if (!retryable) { await pendingStore.remove(key); this.items.update((l) => l.filter((x) => x.key !== key)); this.error.set(er.message); }
      else this.items.update((l) => l.map((x) => (x.key === key ? { ...x, state: 'failed', error: er instanceof ApiError ? er.message : 'انقطع الاتصال' } : x)));
      throw new Error(er instanceof ApiError ? er.message : 'انقطع الاتصال');
    }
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
  imports: [FormsModule, NgTemplateOutlet, SourceViewer],
  template: `
    <div class="card stack" aria-labelledby="rv-h">
      <h3 id="rv-h">راجع بيانات المنشأة</h3>
      @if (summary()) { <p class="muted small">{{ summary() }}</p> }
      @if (needs().length) {
        <fieldset class="grp need" data-testid="review-needs">
          <legend>باقي منك {{ needs().length === 1 ? 'حقل واحد' : ar(needs().length) + ' حقول' }}</legend>
          <div class="grid2">
            @for (k of needs(); track k) { <ng-container *ngTemplateOutlet="fieldInput; context: { $implicit: k }" /> }
          </div>
        </fieldset>
      }
      @for (g of groups; track g.title) {
        @if (okIn(g.keys).length) {
          <fieldset class="grp">
            <legend>{{ g.title }}</legend>
            <dl class="okl">
              @for (k of okIn(g.keys); track k) {
                @let f = draft().fields[k];
                @if (editingKeys().includes(k)) { <div class="okrow edit"><ng-container *ngTemplateOutlet="fieldInput; context: { $implicit: k }" /></div> }
                @else {
                  <div class="okrow" [attr.data-field]="k">
                    <dt>{{ f.label }}</dt>
                    <dd><span [class.num]="ltr.includes(k)">{{ f.value || '—' }}</span>
                      @if (f.source) { <span class="chip {{ f.source === 'verified' ? 'ok' : '' }}">{{ src[f.source] }}{{ f.docName && f.source === 'document' ? ' · ' + shortDoc(f) : '' }}</span> }
                    </dd>
                    <span class="acts">
                      @if (f.source === 'document' || f.source === 'verified') { <button type="button" class="btn ghost small" (click)="srcKey.set(k)" [attr.data-testid]="'src-' + k">من وين؟</button> }
                      <button type="button" class="btn ghost small" (click)="startEdit(k)" [attr.aria-label]="'تعديل ' + f.label">تعديل</button>
                    </span>
                  </div>
                }
              }
            </dl>
          </fieldset>
        }
      }
      <ng-template #fieldInput let-k>
        @let f = draft().fields[k];
        <div class="fld" [attr.data-field]="k">
          <label class="field" [attr.for]="'f-' + k">
            <span class="lbl row">{{ f.label }}
              @if (f.status !== 'ok') { <span class="chip {{ status[f.status][1] }}">{{ status[f.status][0] }}</span> }
              @else if (f.source) { <span class="chip {{ f.source === 'verified' ? 'ok' : '' }}">{{ src[f.source] }}</span> }
            </span>
          </label>
          <input [id]="'f-' + k" [name]="k" [class.ltr]="ltr.includes(k)" [ngModel]="local()[k] ?? f.value ?? ''" (ngModelChange)="edit(k, $event)" (blur)="save(k)" (keydown.enter)="save(k)"
            [attr.aria-invalid]="f.status === 'invalid' || f.status === 'conflict'" [attr.inputmode]="k === 'phone' ? 'tel' : k === 'email' ? 'email' : null" [attr.autocomplete]="k === 'phone' ? 'tel' : k === 'email' ? 'email' : 'off'"
            [attr.aria-describedby]="f.note ? 'n-' + k : null" [attr.data-testid]="'f-' + k" />
          @if (f.note) { <span class="small muted" [id]="'n-' + k">{{ f.note }}</span> }
          @if (f.status === 'needs_review' && (f.source === 'document')) { <button type="button" class="btn ghost small" (click)="srcKey.set(k)" [attr.data-testid]="'src-' + k">ورّني من وين جبتها</button> }
          @if (f.status === 'conflict') {
            <div class="row">
              @for (c of f.candidates; track $index) {
                <button type="button" class="choice small" (click)="choose(k, c.value)">{{ c.value }} <span class="muted">(<span class="fname">{{ c.docName }}</span>)</span></button>
              }
            </div>
          }
        </div>
      </ng-template>
      @if (srcKey(); as sk) { <mft-source [draft]="draft()" [field]="sk" (updated)="updated.emit($event)" (closed)="srcKey.set(null)" /> }
      @if (draft().authorization.basis !== 'not_required') {
      <div class="auth stack">
        <b>إثبات التفويض</b>
        @if (draft().authorization.satisfied) {
          <p class="note ok small">{{ draft().authorization.basis === 'cr_manager' ? 'الممثل مدير مسجّل في السجل التجاري.' : draft().authorization.basis === 'authorization_letter' ? 'أرفقت خطاب تفويض باسم الممثل. سيُراجع الطلب من فريق التحقق قبل التفعيل.' : 'لا يتطلب المسار الحالي إثباتًا إضافيًا.' }}</p>
        } @else {
          <p class="note warn small">المطلوب: {{ draft().authorization.requirement }}</p>
          <label class="btn secondary small">إرفاق خطاب تفويض<input type="file" class="sr-only" accept=".pdf,.jpg,.jpeg,.png" (change)="letter($event)" /></label>
        }
      </div>
      }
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
    .grp { min-width: 0; }
    .need { background: var(--warn-soft); border-radius: 12px; padding: 10px; } .need legend { color: var(--warn); padding: 0; }
    .okl { margin: 0; display: flex; flex-direction: column; gap: 2px; }
    .okrow { display: grid; grid-template-columns: minmax(90px, 30%) 1fr auto; align-items: center; gap: 6px; padding: 4px 0; border-bottom: 1px solid var(--bg-2); }
    .okrow dt { color: var(--muted); font-size: .85rem; } .okrow dd { margin: 0; min-width: 0; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; overflow-wrap: anywhere; }
    .okrow.edit { display: block; } .acts { display: flex; gap: 0; } .acts .btn { padding-inline: 6px; min-height: 36px; }
  `,
})
export class ReviewCard {
  api = inject(Api);
  draft = input.required<DraftView>();
  updated = output<DraftView>();
  confirmed = output<{ challengeId: string; expiresIn: number; resendAfter: number; sentTo: string }>();
  groups = GROUPS; ltr = LTR; src = SRC; status = STATUS; ar = AR;
  local = signal<Record<string, string>>({});
  srcKey = signal<string | null>(null);
  editingKeys = signal<string[]>([]);
  private order = GROUPS.flatMap((g) => g.keys);
  /** الحقول اللي تحتاج العميل فقط (ناقص، غير واضح، متعارض، غير صحيح) */
  needs = computed(() => this.order.filter((k) => this.draft().fields[k].status !== 'ok'));
  okIn = (keys: string[]) => keys.filter((k) => this.draft().fields[k].status === 'ok');
  startEdit(k: string) { this.editingKeys.update((l) => [...l, k]); setTimeout(() => (document.getElementById('f-' + k) as HTMLInputElement | null)?.focus()); }
  busy = signal(false);
  error = signal('');
  ready = computed(() => !this.draft().blocking.length && this.draft().authorization.satisfied && !Object.keys(this.local()).length);
  remaining = computed(() => [...this.draft().blocking.map((b) => b.label), ...(this.draft().authorization.satisfied ? [] : ['إثبات التفويض'])].join('، ') || 'حفظ التعديلات');
  summary = computed(() => {
    const f = this.draft().fields;
    const read = Object.values(f).filter((x) => x.source === 'document' || x.source === 'verified').length;
    return read ? `قرأت ${AR(read)} حقلًا من مستنداتك. نطلب منك الناقص بس، واضغط «من وين؟» عند أي قيمة لتشوف مكانها في المستند.` : '';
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
    if (v === (this.draft().fields[k].value ?? '')) { this.drop(k); this.editingKeys.update((l) => l.filter((x) => x !== k)); return; }
    await this.patch({ [k]: v }); this.drop(k); this.editingKeys.update((l) => l.filter((x) => x !== k));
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
