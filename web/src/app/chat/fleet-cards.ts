import { Component, computed, inject, input, output, signal, OnDestroy, OnInit, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError, AR, plural, type Caps } from '../core/api';
import { PolicyPicker, type Policy } from './policy-picker';

export type BranchOpt = { id: string; code: string; name: string; canWrite?: boolean };
const lbl = (caps: Caps, k: 'fuelTypes' | 'units' | 'periods', c?: string) => caps[k].find((x) => x.code === c)?.label ?? c ?? '—';
const ROW_STATUS: Record<string, [string, string]> = {
  ok: ['جاهزة', 'ok'], error: ['تحتاج تصحيحًا', 'err'], duplicate_file: ['مكررة في الملف', 'warn'], duplicate_account: ['مكررة في حسابك', 'warn'], conflict: ['تعارض', 'warn'],
  saved: ['حُفظت', 'ok'], failed: ['تعذر مؤقتًا', 'warn'], partial: ['حفظ جزئي', 'warn'], partial_error: ['تحتاج مراجعة', 'err'], queued: ['بالانتظار', 'violet'], already_linked: ['مرتبط مسبقًا', ''],
};

/* ======================= نتيجة دفعة ======================= */
@Component({
  selector: 'mft-batch',
  template: `
    <div class="card stack" aria-live="polite">
      @if (!b() || b().status === 'running') {
        <div class="row"><span class="spinner"></span><span>{{ b() ? 'نحفظ ' + ar(b().counts.saved) + ' من ' + ar(b().counts.total) + '…' : 'بدأ الحفظ…' }}</span></div>
      } @else {
        <h3>{{ headline() }}</h3>
        @if (attention()) { <p class="note warn">{{ attention() }}</p> }
        <div class="scroll-x"><table class="t">
          <thead><tr><th>الصف</th><th>{{ b().kind === 'vehicles' ? 'اللوحة' : 'السائق' }}</th>@if (b().kind === 'drivers') { <th>المركبة</th> }<th>الحالة من النظام</th><th>ملاحظة</th></tr></thead>
          <tbody>
            @for (r of b().rows; track r.rowNo) {
              <tr>
                <td class="num">{{ ar(r.rowNo) }}</td>
                <td>{{ b().kind === 'vehicles' ? r.plateDisplay : r.name }}</td>
                @if (b().kind === 'drivers') { <td>{{ r.plateDisplay }}</td> }
                <td><span class="chip {{ st(r.status)[1] }}">{{ st(r.status)[0] }}</span></td>
                <td class="small">{{ note(r) }}</td>
              </tr>
            }
          </tbody>
        </table></div>
        @if (b().counts.retryable) { <button class="btn" (click)="retry()" [disabled]="busy()">أعد محاولة {{ plural(b().counts.retryable, 'الصف المتعثر', 'الصفين المتعثرين', 'صفوف متعثرة', 'صفًا متعثرًا') }} فقط</button> }
      }
      @if (err()) { <p class="note err">{{ err() }}</p> }
    </div>
  `,
})
export class BatchResult implements OnInit, OnDestroy {
  api = inject(Api);
  batchId = input.required<string>();
  finished = output<any>();
  b = signal<any>(null);
  busy = signal(false);
  err = signal('');
  ar = AR; plural = plural;
  st = (s: string) => ROW_STATUS[s] ?? [s, ''];
  private t: any;
  ngOnInit() { this.poll(); }
  ngOnDestroy() { clearTimeout(this.t); }
  async poll() {
    try {
      const b = await this.api.get(`/api/fleet/batches/${this.batchId()}`);
      this.b.set(b);
      if (b.status === 'running') this.t = setTimeout(() => this.poll(), 400); else this.finished.emit(b);
    } catch (e) { this.err.set((e as ApiError).message); }
  }
  headline = computed(() => {
    const b = this.b(); if (!b) return '';
    const n = b.counts.saved;
    return b.kind === 'vehicles' ? `تم حفظ ${plural(n, 'مركبة واحدة', 'مركبتين', 'مركبات', 'مركبة')} فعليًا من أصل ${AR(b.counts.total)}` : `تمت إضافة وربط ${plural(n, 'سائق واحد', 'سائقين', 'سائقين', 'سائقًا')} من أصل ${AR(b.counts.total)}`;
  });
  attention = computed(() => {
    const b = this.b(); if (!b) return '';
    const bad = b.rows.filter((r: any) => r.status !== 'saved');
    if (!bad.length) return '';
    return bad.slice(0, 3).map((r: any) => `الصف ${AR(r.rowNo)} ${['failed', 'partial'].includes(r.status) ? 'تعذر حفظه مؤقتًا' : 'يحتاج مراجعة'} لأن ${r.error?.replace(/^./, (c: string) => c) ?? 'سبب غير معروف'}`).join('. ') + (bad.length > 3 ? `، و${AR(bad.length - 3)} صفوف أخرى.` : '.');
  });
  note(r: any) {
    if (r.status === 'saved') {
      if (this.b().kind === 'vehicles') return `${r.result?.vehicleStatus === 'active' ? 'مفعّلة' : r.result?.vehicleStatus} · ${r.policyText ?? ''}`;
      return r.result?.inviteStatus === 'pending' ? 'أُرسلت الدعوة، بانتظار قبول السائق' + (r.result?.replaced ? ' · فُك ربط السائق السابق' : '') : 'مرتبط ونشط';
    }
    if (r.status === 'partial') return 'حُفظت المركبة ولم تُعتمد السياسة بعد؛ لن تُفعّل قبلها';
    return r.error ?? '';
  }
  async retry() {
    this.busy.set(true);
    try { await this.api.post(`/api/fleet/batches/${this.batchId()}/retry`); this.b.update((b) => ({ ...b, status: 'running' })); this.poll(); }
    catch (e) { this.err.set((e as ApiError).message); } finally { this.busy.set(false); }
  }
}

/* ======================= مركبة واحدة ======================= */
@Component({
  selector: 'mft-vehicle',
  imports: [FormsModule, PolicyPicker, BatchResult],
  template: `
    @if (step() === 'form') {
      <div class="card stack">
        <h3>{{ first() ? 'أضف أول مركبة' : 'أضف مركبة' }}</h3>
        <div class="grid2">
          <label class="field"><span class="lbl">رقم اللوحة</span><input [(ngModel)]="plate" name="plate" placeholder="أ ب ح 1234" data-testid="plate" /></label>
          @if (branches().length > 1) {
            <label class="field"><span class="lbl">الفرع</span>
              <select [(ngModel)]="branch" name="branch"><option value="" disabled>اختر الفرع</option>@for (b of branches(); track b.id) { <option [value]="b.id" [disabled]="b.canWrite === false">{{ b.name }}</option> }</select>
            </label>
          }
        </div>
        <mft-policy [caps]="caps()" [(policy)]="policy" />
        @if (err()) { <p class="note err" role="alert">{{ err() }}</p> }
        <button class="btn block" (click)="preview()" [disabled]="!plate.trim() || !pp()?.complete() || busy()" data-testid="vehicle-preview">اعرض قبل الحفظ</button>
      </div>
    } @else if (step() === 'preview') {
      @let it = pv().items[0];
      <div class="card stack">
        <h3>راجع قبل الحفظ</h3>
        <dl class="kv">
          <dt>اللوحة</dt><dd>{{ it.plateDisplay ?? it.plateInput }}</dd>
          <dt>الفرع</dt><dd>{{ it.branchName ?? '—' }}</dd>
          <dt>نوع الوقود</dt><dd>{{ lbl(caps(), 'fuelTypes', it.policy?.fuelType) }}</dd>
          <dt>قيمة الحد</dt><dd class="num">{{ it.policy?.value }}</dd>
          <dt>الوحدة</dt><dd>{{ lbl(caps(), 'units', it.policy?.unit) }}</dd>
          <dt>الدورية</dt><dd>{{ lbl(caps(), 'periods', it.policy?.period) }}</dd>
        </dl>
        @if (it.errors.length) {
          @for (e of it.errors; track e) { <p class="note err">{{ e }}</p> }
          <button class="btn secondary" (click)="step.set('form')">عدّل</button>
        } @else {
          <button class="btn block" (click)="commit()" [disabled]="busy()" data-testid="vehicle-commit">احفظ المركبة {{ it.plateDisplay }} بحد {{ it.policyText }}</button>
          <button class="btn ghost" (click)="step.set('form')">رجوع للتعديل</button>
        }
      </div>
    } @else {
      <mft-batch [batchId]="batchId()" (finished)="done.emit($event)" />
    }
  `,
  styles: `.kv { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; } dt { color: var(--muted); } dd { margin: 0; font-weight: 500; }`,
})
export class VehicleCard implements OnInit {
  api = inject(Api);
  caps = input.required<Caps>();
  branches = input.required<BranchOpt[]>();
  draftId = input<string | null>(null);
  first = input(false);
  done = output<any>();
  pp = viewChild(PolicyPicker);
  step = signal<'form' | 'preview' | 'saving'>('form');
  pv = signal<any>(null);
  batchId = signal('');
  busy = signal(false);
  err = signal('');
  plate = ''; branch = '';
  policy = signal<Policy>({});
  lbl = lbl;
  ngOnInit() { const w = this.branches().filter((b) => b.canWrite !== false); if (w.length === 1) this.branch = w[0].id; }
  async preview() {
    this.busy.set(true); this.err.set('');
    try {
      const r = await this.api.post('/api/fleet/vehicles/preview', { origin: 'form', draftId: this.draftId(), items: [{ plate: this.plate, branch: this.branch || undefined, policy: this.policy() }] });
      this.pv.set(r); this.step.set('preview');
    } catch (e) { this.err.set((e as ApiError).message); } finally { this.busy.set(false); }
  }
  async commit() {
    this.busy.set(true);
    try { const r = await this.api.post('/api/fleet/commit', { previewId: this.pv().previewId, hash: this.pv().hash }); this.batchId.set(r.batchId); this.step.set('saving'); }
    catch (e) { this.err.set((e as ApiError).message); this.step.set('form'); } finally { this.busy.set(false); }
  }
}

/* ======================= استيراد مركبات من Excel ======================= */
type Ex = { type: 'branch' | 'vehicle'; target: string; text: string; policy?: Policy; parsedLabel?: string; error?: string };
@Component({
  selector: 'mft-excel-vehicles',
  imports: [FormsModule, PolicyPicker, BatchResult],
  template: `
    @if (step() === 'upload') {
      <div class="card stack">
        <h3>استيراد مركبات من Excel</h3>
        <p class="muted small">نزّل القالب، عبّئه، ثم ارفعه. اللوحات وأرقام الجوال تُقرأ كنصوص.</p>
        <div class="row"><a class="btn secondary" href="/api/fleet/templates/vehicles.xlsx" download>تنزيل قالب المركبات</a>
          <label class="btn">رفع الملف<input type="file" class="sr-only" accept=".xlsx" (change)="upload($event)" data-testid="xlsx-input" /></label></div>
        @if (busy()) { <div class="row"><span class="spinner"></span> نقرأ الملف…</div> }
        @if (err()) { <p class="note err">{{ err() }}</p> }
      </div>
    } @else if (step() === 'settings') {
      <div class="card stack">
        <h3>سياسة الدفعة ({{ ar(rows()) }} صفًا)</h3>
        <p class="muted small">تُطبّق على الصفوف التي لا تحتوي قيم سياسة. تقدر تضيف استثناءات لفرع أو مركبة.</p>
        <mft-policy [caps]="caps()" [(policy)]="policy" />
        <h3>الاستثناءات</h3>
        @for (e of exceptions(); track $index) {
          <div class="row ex">
            <select [(ngModel)]="e.type" [name]="'t' + $index" style="max-width:110px"><option value="branch">فرع</option><option value="vehicle">مركبة</option></select>
            @if (e.type === 'branch') {
              <select [(ngModel)]="e.target" [name]="'b' + $index" style="max-width:160px"><option value="" disabled>الفرع</option>@for (b of branches(); track b.id) { <option [value]="b.code">{{ b.name }}</option> }</select>
            } @else { <input [(ngModel)]="e.target" [name]="'p' + $index" placeholder="اللوحة" style="max-width:160px" /> }
            <input [(ngModel)]="e.text" [name]="'x' + $index" placeholder="مثال: ديزل ٨٠ لتر يومي" (blur)="parse(e)" style="flex:1;min-width:160px" />
            @if (e.parsedLabel) { <span class="chip ok">{{ e.parsedLabel }}</span> } @if (e.error) { <span class="chip err">{{ e.error }}</span> }
            <button class="btn ghost small" (click)="removeEx($index)" aria-label="حذف الاستثناء">حذف</button>
          </div>
        }
        <button class="btn ghost" (click)="addEx()">+ إضافة استثناء</button>
        @if (err()) { <p class="note err">{{ err() }}</p> }
        <button class="btn block" (click)="preview()" [disabled]="busy()" data-testid="batch-preview">اعرض المعاينة</button>
      </div>
    } @else if (step() === 'preview') {
      @let p = pv();
      <div class="card stack">
        <h3>قرأت {{ plural(p.counts.total, 'مركبة واحدة', 'مركبتين', 'مركبات', 'مركبة') }}.</h3>
        @if (p.summary.text) { <p>{{ p.summary.text }} راجع التفاصيل قبل الاعتماد.</p> }
        <div class="row">
          <span class="chip ok">مقبولة: {{ ar(p.counts.accepted) }}</span>
          <span class="chip warn">مكررة: {{ ar(p.counts.duplicates) }}</span>
          <span class="chip err">تحتاج تصحيحًا: {{ ar(p.counts.needsFix) }}</span>
          @if (p.counts.conflicts) { <span class="chip warn">تعارض: {{ ar(p.counts.conflicts) }}</span> }
        </div>
        @for (e of p.settingErrors; track e) { <p class="note err">{{ e }}</p> }
        @if (p.counts.conflicts) {
          <fieldset class="note warn stack"><legend>قيم الملف تتعارض مع الاستثناء في {{ plural(p.counts.conflicts, 'صف واحد', 'صفين', 'صفوف', 'صفًا') }}. أيهما نعتمد؟</legend>
            <div class="row"><button class="choice" [attr.aria-pressed]="resolution === 'exception'" (click)="resolution = 'exception'; preview()">الاستثناء</button><button class="choice" [attr.aria-pressed]="resolution === 'file'" (click)="resolution = 'file'; preview()">قيمة الملف</button></div>
          </fieldset>
        }
        <div class="scroll-x"><table class="t">
          <thead><tr><th>الصف</th><th>اللوحة</th><th>الفرع</th><th>السياسة النهائية</th><th>الحالة</th></tr></thead>
          <tbody>
            @for (r of p.items; track r.rowNo) {
              <tr [class.bad]="r.status !== 'ok'">
                <td class="num">{{ ar(r.rowNo) }}</td>
                <td>@if (r.status === 'error' && fixable(r, 'plate')) { <input class="mini" [ngModel]="fix(r.rowNo).plate ?? r.plateInput" (ngModelChange)="setFix(r.rowNo, 'plate', $event)" [attr.aria-label]="'تصحيح لوحة الصف ' + r.rowNo" /> } @else { {{ r.plateDisplay ?? r.plateInput }} }</td>
                <td>@if (r.status === 'error' && fixable(r, 'branch')) { <select class="mini" [ngModel]="fix(r.rowNo).branch ?? ''" (ngModelChange)="setFix(r.rowNo, 'branch', $event)"><option value="" disabled>الفرع</option>@for (b of branches(); track b.id) { <option [value]="b.code">{{ b.name }}</option> }</select> } @else { {{ r.branchName ?? '—' }} }</td>
                <td>{{ r.policyText ?? (r.conflict ? 'الملف: ' + r.conflict.file + ' / الاستثناء: ' + r.conflict.exception : '—') }} @if (r.policySource) { <span class="chip">{{ r.policySource }}</span> }</td>
                <td><span class="chip {{ st(r.status)[1] }}">{{ st(r.status)[0] }}</span>@for (e of r.errors; track e) { <div class="small err-t">{{ e }}</div> }</td>
              </tr>
            }
          </tbody>
        </table></div>
        @if (hasFixes()) { <button class="btn secondary" (click)="preview()">أعد المعاينة بالتصحيحات</button> }
        <div class="row">
          <button class="btn" (click)="commit()" [disabled]="!p.counts.accepted || busy() || hasFixes()" data-testid="batch-commit">اعتمد {{ plural(p.counts.accepted, 'المركبة الصحيحة', 'المركبتين الصحيحتين', 'مركبات صحيحة', 'مركبة صحيحة') }}</button>
          <button class="btn ghost" (click)="step.set('settings')">تعديل السياسة</button>
        </div>
        @if (err()) { <p class="note err">{{ err() }}</p> }
      </div>
    } @else {
      <mft-batch [batchId]="batchId()" (finished)="done.emit($event)" />
    }
  `,
  styles: `.ex { border: 1px solid var(--bg-2); border-radius: 12px; padding: 8px; } .mini { min-height: 34px; padding: 4px 8px; min-width: 110px; } tr.bad td { background: var(--err-soft); } .err-t { color: var(--err); }`,
})
export class ExcelVehiclesCard {
  api = inject(Api);
  caps = input.required<Caps>();
  branches = input.required<BranchOpt[]>();
  done = output<any>();
  step = signal<'upload' | 'settings' | 'preview' | 'saving'>('upload');
  busy = signal(false); err = signal('');
  rows = signal(0); uploadId = '';
  policy = signal<Policy>({});
  exceptions = signal<Ex[]>([]);
  pv = signal<any>(null);
  batchId = signal('');
  fixes = signal<Record<number, { plate?: string; branch?: string }>>({});
  resolution: 'exception' | 'file' | undefined;
  ar = AR; plural = plural;
  st = (s: string) => ROW_STATUS[s] ?? [s, ''];
  hasFixes = computed(() => Object.keys(this.fixes()).length > 0);
  fix(n: number) { return this.fixes()[n] ?? {}; }
  setFix(n: number, k: 'plate' | 'branch', v: string) { this.fixes.update((f) => ({ ...f, [n]: { ...f[n], [k]: v } })); }
  fixable(r: any, k: 'plate' | 'branch') { return k === 'plate' ? r.errors.some((e: string) => /لوحة|اللوحة|الحرف|أرقام/.test(e)) && !r.plateKey : !r.branchId; }
  async upload(e: Event) {
    const i = e.target as HTMLInputElement; if (!i.files?.[0]) return;
    this.busy.set(true); this.err.set('');
    try { const r = await this.api.upload('/api/fleet/excel/vehicles', i.files[0]); this.uploadId = r.uploadId; this.rows.set(r.rows); this.step.set('settings'); }
    catch (er) { this.err.set((er as ApiError).message); } finally { this.busy.set(false); i.value = ''; }
  }
  addEx() { this.exceptions.update((x) => [...x, { type: 'branch', target: '', text: '' }]); }
  removeEx(i: number) { this.exceptions.update((x) => x.filter((_, j) => j !== i)); }
  async parse(e: Ex) {
    e.error = undefined; e.parsedLabel = undefined;
    if (!e.text.trim()) return;
    const r = await this.api.post('/api/assist/interpret', { text: e.text });
    const p = r.policy;
    if (r.intent !== 'policy' || p.missing.length) { e.error = 'أكمل: ' + (p?.questions?.join(' ') || 'النوع والحد والوحدة والدورية'); this.exceptions.update((x) => [...x]); return; }
    e.policy = { fuelType: p.fuelType, value: p.value, unit: p.unit, period: p.period };
    e.parsedLabel = `${lbl(this.caps(), 'fuelTypes', p.fuelType)} ${p.value} ${lbl(this.caps(), 'units', p.unit)} ${lbl(this.caps(), 'periods', p.period)}`;
    this.exceptions.update((x) => [...x]);
  }
  async preview() {
    this.busy.set(true); this.err.set('');
    for (const e of this.exceptions()) if (e.text && !e.policy) await this.parse(e);
    const exceptions = this.exceptions().filter((e) => e.target && e.policy).map((e) => (e.type === 'branch' ? { type: 'branch', branch: e.target, policy: e.policy } : { type: 'vehicle', plate: e.target, policy: e.policy }));
    try {
      const corrections = { ...this.savedFixes, ...this.fixes() };
      const r = await this.api.post('/api/fleet/vehicles/preview', { origin: 'excel', excelUploadId: this.uploadId, defaultPolicy: this.policy(), exceptions, conflictResolution: this.resolution, corrections });
      this.pv.set(r); this.step.set('preview');
      // التصحيحات تبقى مطبقة في المعاينات التالية
      this.savedFixes = corrections; this.fixes.set({});
    } catch (er) { this.err.set((er as ApiError).message); } finally { this.busy.set(false); }
  }
  private savedFixes: Record<number, any> = {};
  async commit() {
    this.busy.set(true);
    try { const r = await this.api.post('/api/fleet/commit', { previewId: this.pv().previewId, hash: this.pv().hash }); this.batchId.set(r.batchId); this.step.set('saving'); }
    catch (er) { this.err.set((er as ApiError).message); } finally { this.busy.set(false); }
  }
}

/* ======================= السائقون ======================= */
@Component({
  selector: 'mft-drivers',
  imports: [FormsModule, BatchResult],
  template: `
    @if (step() === 'input') {
      <div class="card stack">
        <h3>أضف سائقًا واربطه بمركبة</h3>
        <div class="row tabs" role="tablist">
          <button class="choice" role="tab" [attr.aria-pressed]="mode() === 'form'" (click)="mode.set('form')">سائق واحد</button>
          <button class="choice" role="tab" [attr.aria-pressed]="mode() === 'excel'" (click)="mode.set('excel')">ملف Excel</button>
        </div>
        @if (mode() === 'form') {
          <div class="grid2">
            <label class="field"><span class="lbl">اسم السائق</span><input [(ngModel)]="name" name="dn" /></label>
            <label class="field"><span class="lbl">رقم الجوال</span><input [(ngModel)]="phone" name="dp" class="ltr" inputmode="tel" placeholder="05xxxxxxxx" /></label>
            <label class="field"><span class="lbl">المركبة</span>
              <select [(ngModel)]="vehicle" name="dv"><option value="" disabled>اختر المركبة</option>@for (v of vehicles(); track v.id) { <option [value]="v.plateDisplay">{{ v.plateDisplay }}</option> }</select>
            </label>
          </div>
          <button class="btn" (click)="preview()" [disabled]="!name || !phone || !vehicle || busy()">اعرض قبل الحفظ</button>
        } @else {
          <div class="row"><a class="btn secondary" href="/api/fleet/templates/drivers.xlsx" download>تنزيل قالب السائقين</a>
            <label class="btn">رفع الملف<input type="file" class="sr-only" accept=".xlsx" (change)="upload($event)" /></label></div>
        }
        @if (err()) { <p class="note err">{{ err() }}</p> }
      </div>
    } @else if (step() === 'preview') {
      @let p = pv();
      <div class="card stack">
        <h3>راجع السائقين قبل الحفظ</h3>
        <div class="scroll-x"><table class="t">
          <thead><tr><th>الصف</th><th>السائق</th><th>الجوال</th><th>المركبة</th><th>الحالة</th></tr></thead>
          <tbody>
            @for (r of p.items; track r.rowNo) {
              <tr>
                <td class="num">{{ ar(r.rowNo) }}</td><td>{{ r.name }}</td><td class="num">{{ r.phoneMasked ?? '—' }}</td><td>{{ r.plateDisplay ?? '—' }} @if (r.branchName) { <span class="chip">{{ r.branchName }}</span> }</td>
                <td>
                  <span class="chip {{ st(r.status)[1] }}">{{ st(r.status)[0] }}</span>
                  @for (e of r.errors; track e) { <div class="small" style="color:var(--err)">{{ e }}</div> }
                  @for (w of r.warnings; track w) { <div class="small muted">{{ w }}</div> }
                  @if (r.status === 'conflict') {
                    <div class="row"><button class="btn secondary small" (click)="replace(r.rowNo)">استبدل السائق الحالي</button><span class="small muted">أو اتركه ويُتخطى الصف</span></div>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table></div>
        <p class="small muted">يصل السائق الجديد دعوة على جواله، وتظهر حالته «بانتظار القبول» حتى يقبلها.</p>
        <button class="btn" (click)="commit()" [disabled]="!p.counts.accepted || busy()">اعتمد {{ plural(p.counts.accepted, 'سائقًا واحدًا', 'سائقين', 'سائقين', 'سائقًا') }}</button>
        @if (err()) { <p class="note err">{{ err() }}</p> }
      </div>
    } @else {
      <mft-batch [batchId]="batchId()" (finished)="done.emit($event)" />
    }
  `,
})
export class DriversCard {
  api = inject(Api);
  vehicles = input.required<{ id: string; plateDisplay: string }[]>();
  done = output<any>();
  step = signal<'input' | 'preview' | 'saving'>('input');
  mode = signal<'form' | 'excel'>('form');
  busy = signal(false); err = signal('');
  pv = signal<any>(null); batchId = signal('');
  name = ''; phone = ''; vehicle = '';
  private src: any = null;
  private replaceRows: number[] = [];
  ar = AR; plural = plural;
  st = (s: string) => ROW_STATUS[s] ?? [s, ''];
  async upload(e: Event) {
    const i = e.target as HTMLInputElement; if (!i.files?.[0]) return;
    try { const r = await this.api.upload('/api/fleet/excel/drivers', i.files[0]); this.src = { origin: 'excel', excelUploadId: r.uploadId }; this.replaceRows = []; await this.run(); }
    catch (er) { this.err.set((er as ApiError).message); } finally { i.value = ''; }
  }
  async preview() { this.src = { origin: 'form', items: [{ name: this.name, phone: this.phone, vehicle: this.vehicle }] }; this.replaceRows = []; await this.run(); }
  replace(row: number) { this.replaceRows.push(row); this.run(); }
  private async run() {
    this.busy.set(true); this.err.set('');
    try { this.pv.set(await this.api.post('/api/fleet/drivers/preview', { ...this.src, replaceRows: this.replaceRows })); this.step.set('preview'); }
    catch (er) { this.err.set((er as ApiError).message); } finally { this.busy.set(false); }
  }
  async commit() {
    this.busy.set(true);
    try { const r = await this.api.post('/api/fleet/commit', { previewId: this.pv().previewId, hash: this.pv().hash }); this.batchId.set(r.batchId); this.step.set('saving'); }
    catch (er) { this.err.set((er as ApiError).message); } finally { this.busy.set(false); }
  }
}
