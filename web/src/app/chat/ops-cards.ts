import { Component, Directive, inject, input, output, signal, computed, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError, AR, type Caps } from '../core/api';

type BranchOpt = { id: string; code: string; name: string; canWrite: boolean };
type VehicleOpt = { id: string; plateDisplay: string; branchId: string; policy: any; status: string };

/** جدول المعاينة والنتيجة المشترك بين تعديل الحدود والنقل */
@Component({
  selector: 'mft-ops-result',
  template: `
    @if (preview(); as p) {
      @if (p.settingErrors?.length) { @for (e of p.settingErrors; track e) { <p class="note err">{{ e }}</p> } }
      <p class="small"><b>{{ ar(p.counts.accepted) }}</b> مركبة جاهزة للتنفيذ
        @if (p.counts.unchanged) { · {{ ar(p.counts.unchanged) }} بلا تغيير }
        @if (p.counts.errors) { · <span class="err-t">{{ ar(p.counts.errors) }} تحتاج إجراء</span> }
        @if (p.counts.conflicts) { · <span class="err-t">{{ ar(p.counts.conflicts) }} تعارض</span> }</p>
      <div class="scroll-x"><table class="t">
        <thead><tr><th>اللوحة</th><th>{{ p.kind === 'move' ? 'من ← إلى' : 'الفرع' }}</th><th>الحالي</th><th>الجديد</th><th>الحالة</th></tr></thead>
        <tbody>
          @for (r of p.rows; track r.vehicleId) {
            <tr [class.bad]="r.status === 'error' || r.status === 'conflict'">
              <td class="name">{{ r.plate }}</td>
              <td>{{ p.kind === 'move' ? r.branchName + ' ← ' + r.targetBranchName : r.branchName }}</td>
              <td class="small">{{ r.currentText }}</td>
              <td class="small">{{ r.nextText || '—' }}@if (r.note) {<div class="muted">{{ r.note }}</div>}</td>
              <td>
                @switch (status(r)) {
                  @case ('done') { <span class="chip ok">تم</span> }
                  @case ('failed') { <span class="chip err">لم يتم</span><div class="small err-t">{{ result(r)?.error }}</div> }
                  @default {
                    <span class="chip {{ r.status === 'ok' ? 'violet' : r.status === 'unchanged' ? '' : 'err' }}">{{ label[r.status] }}</span>
                    @for (e of r.errors; track e) { <div class="small err-t">{{ e }}</div> }
                  }
                }
              </td>
            </tr>
          }
        </tbody>
      </table></div>
    }
  `,
  styles: `tr.bad td { background: var(--err-soft); } .err-t { color: var(--err); }`,
})
export class OpsResult {
  preview = input<any>(null);
  outcome = input<any>(null);
  ar = AR;
  label: Record<string, string> = { ok: 'جاهزة', unchanged: 'بلا تغيير', error: 'تحتاج إجراء', conflict: 'تعارض' };
  result(r: any) { return this.outcome()?.rows?.find((x: any) => x.vehicleId === r.vehicleId); }
  status(r: any) { return this.result(r)?.status ?? null; }
}

@Directive()
abstract class OpsBase {
  api = inject(Api);
  preview = signal<any>(null);
  outcome = signal<any>(null);
  busy = signal(false);
  error = signal('');
  done = output<{ kind: 'limits' | 'move'; saved: number; failed: number }>();
  ar = AR;
  async commit() {
    const p = this.preview(); if (!p) return;
    this.busy.set(true); this.error.set('');
    try {
      const r = await this.api.post('/api/fleet/ops/commit', { previewId: p.previewId, hash: p.hash });
      this.outcome.set(r);
      this.done.emit({ kind: p.kind, saved: r.saved, failed: r.failed });
    } catch (e) { this.error.set((e as ApiError).message); }
    finally { this.busy.set(false); }
  }
}

/* ======================= تعديل حدود الوقود ======================= */
@Component({
  selector: 'mft-limits',
  imports: [FormsModule, OpsResult],
  template: `
    <section class="card stack" aria-labelledby="lim-h">
      <h3 id="lim-h">تعديل حدود الوقود</h3>
      @if (!outcome()) {
        <div class="grid2">
          <label class="field"><span class="lbl">الفرع</span>
            <select [(ngModel)]="branchId" name="b" (ngModelChange)="reset()">
              <option value="">مركبات محددة</option>
              @for (b of writable(); track b.id) { <option [value]="b.id">{{ b.name }}</option> }
            </select></label>
          @if (!branchId) {
            <fieldset class="field"><legend class="lbl">المركبات</legend>
              <div class="row">@for (v of selectable(); track v.id) {
                <label class="choice small"><input type="checkbox" [checked]="vehicleIds.includes(v.id)" (change)="toggle(v.id)" /> {{ v.plateDisplay }}</label>
              }</div>
            </fieldset>
          }
        </div>
        <div class="grid2">
          <label class="field"><span class="lbl">نوع الوقود</span>
            <select [(ngModel)]="fuelType" name="f" (ngModelChange)="reset()"><option value="">كما هو لكل مركبة</option>@for (o of caps().fuelTypes; track o.code) { <option [value]="o.code">{{ o.label }}</option> }</select></label>
          <label class="field"><span class="lbl">الحد</span><input type="number" min="1" [(ngModel)]="value" name="v" (ngModelChange)="reset()" inputmode="decimal" /></label>
          <label class="field"><span class="lbl">الوحدة</span>
            <select [(ngModel)]="unit" name="u" (ngModelChange)="reset()"><option value="">كما هي</option>@for (o of caps().units; track o.code) { <option [value]="o.code">{{ o.label }}</option> }</select></label>
          <label class="field"><span class="lbl">الدورية</span>
            <select [(ngModel)]="period" name="p" (ngModelChange)="reset()"><option value="">كما هي</option>@for (o of caps().periods; track o.code) { <option [value]="o.code">{{ o.label }}</option> }</select></label>
        </div>
        <button class="btn secondary" (click)="load()" [disabled]="busy()">اعرض المعاينة</button>
      }
      @if (error()) { <p class="note err" role="alert">{{ error() }}</p> }
      <mft-ops-result [preview]="preview()" [outcome]="outcome()" />
      @if (preview(); as p) {
        @if (!outcome()) {
          <button class="btn block" (click)="commit()" [disabled]="busy() || !p.counts.accepted">@if (busy()) { <span class="spinner"></span> } اعتمد الحد الجديد لـ {{ ar(p.counts.accepted) }} مركبة</button>
        } @else {
          <p class="note {{ outcome().failed ? 'warn' : 'ok' }}">تم تحديث {{ ar(outcome().saved) }} مركبة@if (outcome().failed) {، و{{ ar(outcome().failed) }} لم تتم}.</p>
          @if (outcome().failed) { <button class="btn" (click)="commit()" [disabled]="busy()">أعد محاولة المتعثرة فقط</button> }
        }
      }
    </section>
  `,
})
export class LimitsCard extends OpsBase implements OnInit {
  caps = input.required<Caps>();
  branches = input.required<BranchOpt[]>();
  vehicles = input.required<VehicleOpt[]>();
  initial = input<{ branchId?: string | null; vehicleIds?: string[]; policy?: any } | null>(null);
  branchId = ''; vehicleIds: string[] = [];
  fuelType = ''; value: number | null = null; unit = ''; period = '';
  writable = computed(() => this.branches().filter((b) => b.canWrite));
  selectable = computed(() => this.vehicles().filter((v) => this.writable().some((b) => b.id === v.branchId)));
  ngOnInit() {
    const i = this.initial();
    if (i) {
      this.branchId = i.branchId ?? ''; this.vehicleIds = [...(i.vehicleIds ?? [])];
      this.fuelType = i.policy?.fuelType ?? ''; this.value = i.policy?.value ?? null; this.unit = i.policy?.unit ?? ''; this.period = i.policy?.period ?? '';
      if ((this.branchId || this.vehicleIds.length) && this.value) this.load();
    }
  }
  toggle(id: string) { this.vehicleIds = this.vehicleIds.includes(id) ? this.vehicleIds.filter((x) => x !== id) : [...this.vehicleIds, id]; this.reset(); }
  reset() { this.preview.set(null); this.error.set(''); }
  async load() {
    this.busy.set(true); this.error.set('');
    try {
      const policy: any = {};
      if (this.fuelType) policy.fuelType = this.fuelType;
      if (this.value) policy.value = Number(this.value);
      if (this.unit) policy.unit = this.unit;
      if (this.period) policy.period = this.period;
      this.preview.set(await this.api.post('/api/fleet/ops/limits/preview', { branchId: this.branchId || null, vehicleIds: this.branchId ? [] : this.vehicleIds, policy }));
    } catch (e) { this.error.set((e as ApiError).message); }
    finally { this.busy.set(false); }
  }
}

/* ======================= نقل مركبات بين الفروع ======================= */
@Component({
  selector: 'mft-move',
  imports: [FormsModule, OpsResult],
  template: `
    <section class="card stack" aria-labelledby="mv-h">
      <h3 id="mv-h">نقل مركبات بين الفروع</h3>
      @if (!outcome()) {
        <fieldset class="field"><legend class="lbl">المركبات</legend>
          <div class="row">@for (v of selectable(); track v.id) {
            <label class="choice small"><input type="checkbox" [checked]="vehicleIds.includes(v.id)" (change)="toggle(v.id)" /> {{ v.plateDisplay }}</label>
          }</div>
        </fieldset>
        <label class="field"><span class="lbl">إلى فرع</span>
          <select [(ngModel)]="target" name="t" (ngModelChange)="reset()"><option value="">اختر</option>@for (b of writable(); track b.id) { <option [value]="b.id">{{ b.name }}</option> }</select></label>
        <button class="btn secondary" (click)="load()" [disabled]="busy() || !target || !vehicleIds.length">اعرض أثر النقل</button>
      }
      @if (error()) { <p class="note err" role="alert">{{ error() }}</p> }
      <mft-ops-result [preview]="preview()" [outcome]="outcome()" />
      @if (preview(); as p) {
        @if (p.counts.conflicts && !outcome()) {
          <div class="note warn stack">
            <span>بعض المركبات سياستها أعلى من الحد المعتمد في فرع الوجهة. اختر:</span>
            <div class="row"><button class="btn secondary small" (click)="load('cap')">خفّض حدها للأعلى المسموح</button><button class="btn secondary small" (click)="load('skip')">استبعدها من النقل</button></div>
          </div>
        }
        @if (!outcome()) {
          <button class="btn block" (click)="commit()" [disabled]="busy() || !p.counts.accepted">@if (busy()) { <span class="spinner"></span> } اعتمد نقل {{ ar(p.counts.accepted) }} مركبة</button>
        } @else {
          <p class="note {{ outcome().failed ? 'warn' : 'ok' }}">نُقلت {{ ar(outcome().saved) }} مركبة@if (outcome().failed) {، و{{ ar(outcome().failed) }} لم تُنقل}.</p>
          @if (outcome().failed) { <button class="btn" (click)="commit()" [disabled]="busy()">أعد محاولة المتعثرة فقط</button> }
        }
      }
    </section>
  `,
})
export class MoveCard extends OpsBase implements OnInit {
  branches = input.required<BranchOpt[]>();
  vehicles = input.required<VehicleOpt[]>();
  initial = input<{ vehicleIds?: string[]; targetBranchId?: string | null } | null>(null);
  vehicleIds: string[] = []; target = '';
  writable = computed(() => this.branches().filter((b) => b.canWrite));
  selectable = computed(() => this.vehicles().filter((v) => this.writable().some((b) => b.id === v.branchId)));
  ngOnInit() {
    const i = this.initial();
    if (i) { this.vehicleIds = [...(i.vehicleIds ?? [])]; this.target = i.targetBranchId ?? ''; if (this.target && this.vehicleIds.length) this.load(); }
  }
  toggle(id: string) { this.vehicleIds = this.vehicleIds.includes(id) ? this.vehicleIds.filter((x) => x !== id) : [...this.vehicleIds, id]; this.reset(); }
  reset() { this.preview.set(null); this.error.set(''); }
  async load(onConflict?: 'cap' | 'skip') {
    this.busy.set(true); this.error.set('');
    try { this.preview.set(await this.api.post('/api/fleet/ops/move/preview', { vehicleIds: this.vehicleIds, targetBranchId: this.target, onConflict })); }
    catch (e) { this.error.set((e as ApiError).message); }
    finally { this.busy.set(false); }
  }
}

/* ======================= تفسير تعذر التعبئة ======================= */
@Component({
  selector: 'mft-refuel',
  imports: [FormsModule],
  template: `
    <section class="card stack" aria-labelledby="rf-h">
      <h3 id="rf-h">ليش ما قدرت المركبة تعبي؟</h3>
      <label class="field"><span class="lbl">المركبة</span>
        <select [(ngModel)]="vehicleId" name="v" (ngModelChange)="load()"><option value="">اختر</option>@for (v of vehicles(); track v.id) { <option [value]="v.id">{{ v.plateDisplay }}</option> }</select></label>
      @if (busy()) { <div class="row"><span class="spinner"></span> أراجع سجل التعبئة…</div> }
      @if (error()) { <p class="note err">{{ error() }}</p> }
      @if (x(); as e) {
        <div class="stack">
          @if (e.found) { <p class="small muted">آخر محاولة مرفوضة: {{ e.atText }} · {{ e.station }} · مرجع <span class="num">{{ e.txRef }}</span></p> }
          <p class="note {{ e.found ? 'warn' : 'info' }}">{{ e.reason }}</p>
          <p><b>الخطوة التالية:</b> {{ e.nextStep }}</p>
          @if (e.actions.includes('change_limits')) { <button class="btn secondary" (click)="action.emit({ type: 'change_limits', vehicleId: e.vehicleId })">عدّل حد المركبة</button> }
          @if (e.actions.includes('support')) { <button class="btn ghost" (click)="action.emit({ type: 'support', vehicleId: e.vehicleId })">تواصل مع الدعم</button> }
        </div>
      }
    </section>
  `,
})
export class RefuelCard implements OnInit {
  api = inject(Api);
  vehicles = input.required<VehicleOpt[]>();
  initialVehicleId = input<string | null>(null);
  action = output<{ type: 'change_limits' | 'support'; vehicleId: string }>();
  vehicleId = '';
  x = signal<any>(null);
  busy = signal(false);
  error = signal('');
  ngOnInit() { const v = this.initialVehicleId(); if (v) { this.vehicleId = v; this.load(); } }
  async load() {
    this.x.set(null); this.error.set('');
    if (!this.vehicleId) return;
    this.busy.set(true);
    try { this.x.set(await this.api.get(`/api/fleet/vehicles/${this.vehicleId}/refuel-explanation`)); }
    catch (e) { this.error.set((e as ApiError).message); }
    finally { this.busy.set(false); }
  }
}
