import { Component, inject, signal, OnInit, computed } from '@angular/core';
import { Api, AR } from '../core/api';

/** قياس الرحلة: مرجع الطلب وتوقيتاته فقط — بلا قيم مستندات أو بيانات اتصال */
@Component({
  selector: 'app-metrics',
  template: `
    <div class="row"><h1>قياس رحلة التسجيل</h1><span class="spacer"></span><button class="btn secondary small" (click)="load()">تحديث</button></div>
    <p class="muted small">يبدأ القياس عند بدء رفع أول مستند وينتهي عند تأكيد الخادم حفظ أول مركبة وسياستها، ويشمل وقت العميل وانتظار الرمز. الحالات المؤهلة: بدأت الرفع ولم تُحَل للمراجعة أو لمسار حساب قائم.</p>
    @if (m(); as r) {
      <div class="tiles">
        <div class="tile"><span class="k">ضمن {{ ar(r.targetSeconds) }} ثانية</span><span class="v">{{ ar(r.withinTarget) }} <small>من {{ ar(r.eligible) }} مؤهلة</small></span><span class="s">{{ pct(r.withinTargetRate) }}</span></div>
        <div class="tile"><span class="k">الوسيط / المئين ٩٠</span><span class="v">{{ sec(r.p50Ms) }} <small>/ {{ sec(r.p90Ms) }}</small></span><span class="s">للرحلات المكتملة ({{ ar(r.completed) }})</span></div>
        <div class="tile"><span class="k">إكمال دون دعم</span><span class="v">{{ pct(r.completedWithoutSupportRate) }}</span><span class="s">من {{ ar(r.started) }} رحلة بدأت</span></div>
        <div class="tile"><span class="k">مستندات احتاجت تصحيحًا</span><span class="v">{{ pct(r.documentsNeedingCorrectionRate) }}</span><span class="s">من المستندات المقروءة</span></div>
      </div>
      <section class="card stack">
        <h2>متوسط زمن كل خطوة (ثوانٍ)</h2>
        <div class="bars" role="img" [attr.aria-label]="barsLabel()">
          @for (s of r.stepAverages; track s.label) {
            <div class="bar-row" [title]="s.label + ': ' + sec(s.avgMs) + ' (عدد ' + s.n + ')'">
              <span class="bl">{{ s.label }}</span>
              <span class="track"><span class="fill" [style.width.%]="width(s.avgMs)"></span></span>
              <span class="bv num">{{ sec(s.avgMs) }}</span>
            </div>
          }
        </div>
      </section>
      @if (reasons().length) {
        <section class="card stack"><h2>أسباب الانقطاع والمراجعة</h2>
          <ul>@for (x of reasons(); track x[0]) { <li>{{ x[0] }}: <b class="num">{{ ar(x[1]) }}</b></li> }</ul>
        </section>
      }
      <section class="card stack"><h2>الرحلات</h2>
        <div class="scroll-x"><table class="t">
          <thead><tr><th>مرجع الطلب</th><th>الحالة</th><th>الزمن الكلي</th><th>ضمن الهدف</th>@for (s of r.stepAverages; track s.label) { <th>{{ s.label }}</th> }<th>سبب التوقف</th></tr></thead>
          <tbody>
            @for (j of r.journeys; track j.ref) {
              <tr><td class="num">{{ j.ref }}</td><td>{{ j.status }}</td><td class="num">{{ sec(j.totalMs) }}</td>
                <td>@if (j.completed) { <span class="chip {{ j.within ? 'ok' : 'warn' }}">{{ j.within ? '✓ نعم' : '✗ لا' }}</span> } @else { — }</td>
                @for (s of j.steps; track s.label) { <td class="num">{{ sec(s.ms) }}</td> }
                <td class="small">{{ j.dropReason ?? '—' }}</td></tr>
            }
          </tbody>
        </table></div>
      </section>
    } @else { <div class="row"><span class="spinner"></span> تحميل…</div> }
  `,
  styles: `
    .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin: 12px 0; }
    .tile { background: #fff; border: 1px solid var(--line); border-radius: var(--radius); padding: 14px; display: flex; flex-direction: column; gap: 2px; }
    .k { color: var(--muted); font-size: 0.85rem; } .v { font-size: 1.8rem; font-weight: 700; } .v small { font-size: 0.9rem; font-weight: 400; color: var(--muted); } .s { color: var(--muted); font-size: 0.8rem; }
    section { margin-bottom: 12px; }
    .bars { display: flex; flex-direction: column; gap: 10px; }
    .bar-row { display: grid; grid-template-columns: 150px 1fr 60px; gap: 10px; align-items: center; padding: 2px 0; }
    .bar-row:hover .fill { background: var(--violet-ink); }
    .track { height: 14px; display: block; border-inline-start: 1px solid var(--line); }
    .fill { display: block; height: 100%; background: var(--violet); border-start-end-radius: 4px; border-end-end-radius: 4px; min-width: 2px; }
    .bl { font-size: 0.9rem; } .bv { color: var(--plum); font-size: 0.9rem; }
    ul { margin: 0; padding-inline-start: 18px; }
  `,
})
export class MetricsPage implements OnInit {
  api = inject(Api);
  m = signal<any>(null);
  ar = AR;
  reasons = computed<[string, number][]>(() => Object.entries(this.m()?.dropReasons ?? {}) as any);
  private max = computed(() => Math.max(1, ...(this.m()?.stepAverages ?? []).map((s: any) => s.avgMs ?? 0)));
  ngOnInit() { this.load(); }
  async load() { this.m.set(await this.api.get('/api/metrics/journeys')); }
  width(ms: number | null) { return ms ? (ms / this.max()) * 100 : 0; }
  sec(ms: number | null) { return ms === null || ms === undefined ? '—' : AR((ms / 1000).toFixed(1)) + ' ث'; }
  pct(x: number | null) { return x === null || x === undefined ? '—' : AR(Math.round(x * 100)) + '٪'; }
  barsLabel() { return (this.m()?.stepAverages ?? []).map((s: any) => `${s.label} ${this.sec(s.avgMs)}`).join('، '); }
}
