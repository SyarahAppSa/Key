import { Component, computed, inject, input, model, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, AR, type Caps } from '../core/api';

export type Policy = { fuelType?: string; value?: number; unit?: string; period?: string };

/** بطاقة واحدة للأسئلة الثلاثة، وتقبل جوابًا واحدًا مثل «ديزل، ٦٠ لتر يوميًا» */
@Component({
  selector: 'mft-policy',
  imports: [FormsModule],
  template: `
    <div class="stack">
      <label class="field">
        <span class="lbl">اكتبها بجملة واحدة (اختياري)</span>
        <div class="row nowrap">
          <input [(ngModel)]="text" (keydown.enter)="understand()" placeholder="مثال: ديزل، ٦٠ لتر يوميًا" name="ptext" />
          <button type="button" class="btn secondary" (click)="understand()" [disabled]="!text.trim() || busy()">افهمها</button>
        </div>
      </label>
      @for (q of questions(); track q) { <p class="note warn" role="status">{{ q }}</p> }
      <fieldset>
        <legend>وش نوع الوقود؟</legend>
        <div class="row">
          @for (f of caps().fuelTypes; track f.code) {
            <button type="button" class="choice" [attr.aria-pressed]="policy().fuelType === f.code" (click)="set({ fuelType: f.code })">{{ f.label }}</button>
          }
        </div>
      </fieldset>
      <fieldset>
        <legend>كم الحد لكل مركبة وبأي وحدة؟</legend>
        <div class="row">
          <input type="number" inputmode="decimal" min="0" class="val ltr" [ngModel]="policy().value" (ngModelChange)="set({ value: $event === null || $event === '' ? undefined : +$event })" aria-label="قيمة الحد" name="pval" />
          @for (u of caps().units; track u.code) {
            <button type="button" class="choice" [attr.aria-pressed]="policy().unit === u.code" (click)="set({ unit: u.code })">{{ u.label }}</button>
          }
        </div>
      </fieldset>
      <fieldset>
        <legend>الحد يومي أو أسبوعي أو شهري؟</legend>
        <div class="row">
          @for (p of caps().periods; track p.code) {
            <button type="button" class="choice" [attr.aria-pressed]="policy().period === p.code" (click)="set({ period: p.code })">{{ p.label }}</button>
          }
        </div>
      </fieldset>
      @if (range(); as r) {
        <p class="small" [class.err-text]="outOfRange()">المدعوم لهذه الوحدة والدورية: من {{ ar(r.min) }} إلى {{ ar(r.max) }}</p>
      }
    </div>
  `,
  styles: `
    fieldset { border: 0; padding: 0; margin: 0; } legend { font-weight: 500; margin-bottom: 6px; }
    .val { width: 120px; } .nowrap { flex-wrap: nowrap; } .err-text { color: var(--err); font-weight: 500; }
  `,
})
export class PolicyPicker {
  api = inject(Api);
  caps = input.required<Caps>();
  policy = model<Policy>({});
  text = '';
  busy = signal(false);
  questions = signal<string[]>([]);
  ar = AR;
  range = computed(() => { const p = this.policy(); return p.unit && p.period ? this.caps().limits[p.unit]?.[p.period] : null; });
  outOfRange = computed(() => { const r = this.range(), v = this.policy().value; return !!r && v !== undefined && (v < r.min || v > r.max); });
  set(p: Policy) { this.policy.update((x) => ({ ...x, ...p })); }
  async understand() {
    if (!this.text.trim()) return;
    this.busy.set(true);
    try {
      const r = await this.api.post('/api/assist/interpret', { text: this.text });
      if (r.intent !== 'policy') { this.questions.set(['ما فهمت السياسة. اختر النوع والحد والدورية من الخيارات.']); return; }
      const p = r.policy;
      this.set(Object.fromEntries(Object.entries({ fuelType: p.fuelType, value: p.value, unit: p.unit, period: p.period }).filter(([, v]) => v !== undefined && v !== null)));
      const qs: string[] = [...new Set<string>(p.questions)].filter((q) => !(q === 'وش نوع الوقود؟' && this.policy().fuelType) && !(q.startsWith('كم الحد') && this.policy().value !== undefined && this.policy().unit) && !(q.startsWith('الحد يومي') && this.policy().period));
      this.questions.set(qs);
    } finally { this.busy.set(false); }
  }
  complete() { const p = this.policy(); return !!(p.fuelType && p.unit && p.period && p.value !== undefined) && !this.outOfRange(); }
}
