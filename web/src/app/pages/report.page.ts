import { Component, inject, signal, OnInit, computed } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Api, ApiError, AR } from '../core/api';

const sar = (n: number) => new Intl.NumberFormat('ar-SA', { maximumFractionDigits: 0 }).format(Math.round(n));

/** التقرير الكامل داخل حساب العميل (يتطلب الدخول والصلاحية على نطاقه) */
@Component({
  selector: 'app-report',
  imports: [RouterLink],
  template: `
    @if (err()) {
      <div class="card stack" style="max-width:560px;margin:24px auto">
        <h1>التقرير غير متاح</h1><p>{{ err() }}</p>
        <a class="btn" routerLink="/portal">ادخل البوابة</a>
      </div>
    } @else if (r(); as x) {
      @let d = x.data;
      <div class="row head"><div><h1>تقرير الوقود {{ freq(x.frequency) }}</h1>
        <span class="muted">{{ d.accountName }} · {{ d.scopeLabel }} · {{ d.period.label }}</span></div>
        <span class="spacer"></span><a class="btn secondary small" routerLink="/portal">رجوع للبوابة</a></div>
      <div class="tiles">
        <div class="tile"><span class="k">إجمالي المصروف</span><span class="v">{{ sar(d.totals.amountSar) }} <small>ريال</small></span>
          @if (d.comparison?.changePct !== null && d.comparison) { <span class="s">{{ d.comparison.changePct > 0 ? '▲' : d.comparison.changePct < 0 ? '▼' : '—' }} {{ ar(abs(d.comparison.changePct)) }}٪ عن {{ d.comparison.prevLabel }}</span> } @else { <span class="s">لا توجد فترة سابقة كافية للمقارنة</span> }</div>
        <div class="tile"><span class="k">إجمالي اللترات</span><span class="v">{{ sar(d.totals.liters) }} <small>لتر</small></span></div>
        <div class="tile"><span class="k">عمليات التعبئة</span><span class="v">{{ ar(d.totals.transactions) }}</span></div>
        <div class="tile"><span class="k">المركبات اللي عبّت</span><span class="v">{{ ar(d.totals.vehicles) }}</span></div>
      </div>
      <section class="card stack">
        <h2>الملخص</h2>
        @for (l of x.summary; track l) { <p class="line">{{ l }}</p> }
      </section>
      @if (d.byBranch.length) {
        <section class="card stack">
          <h2>المصروف حسب الفرع (ريال)</h2>
          <div class="bars" role="img" [attr.aria-label]="barsLabel()">
            @for (b of d.byBranch; track b.branchId) {
              <div class="bar-row" [title]="b.name + ': ' + sar(b.amountSar) + ' ريال، ' + sar(b.liters) + ' لتر'">
                <span class="bl">{{ b.name }}</span>
                <span class="track"><span class="fill" [style.width.%]="(b.amountSar / maxB()) * 100"></span></span>
                <span class="bv num">{{ sar(b.amountSar) }}</span>
              </div>
            }
          </div>
          <div class="scroll-x"><table class="t">
            <thead><tr><th>الفرع</th><th>المصروف (ريال)</th><th>اللترات</th><th>العمليات</th><th>المركبات</th></tr></thead>
            <tbody>@for (b of d.byBranch; track b.branchId) { <tr><td>{{ b.name }}</td><td class="num">{{ sar(b.amountSar) }}</td><td class="num">{{ sar(b.liters) }}</td><td class="num">{{ ar(b.transactions) }}</td><td class="num">{{ ar(b.vehicles) }}</td></tr> }</tbody>
          </table></div>
        </section>
      }
      @if (d.topVehicles.length) {
        <section class="card stack"><h2>أعلى المركبات استهلاكًا</h2>
          <div class="scroll-x"><table class="t">
            <thead><tr><th>اللوحة</th><th>الفرع</th><th>المصروف (ريال)</th><th>اللترات</th><th>العمليات</th></tr></thead>
            <tbody>@for (v of d.topVehicles; track v.vehicleId) { <tr><td>{{ v.plate }}</td><td>{{ v.branchName }}</td><td class="num">{{ sar(v.amountSar) }}</td><td class="num">{{ sar(v.liters) }}</td><td class="num">{{ ar(v.transactions) }}</td></tr> }</tbody>
          </table></div>
        </section>
      }
      <section class="card stack small">
        <h2>طريقة الحساب</h2>
        <p>{{ d.definition }}. التسويات: {{ ar(d.settlements.count) }} بقيمة {{ sar(d.settlements.amountSar) }} ريال. غير محتسبة: {{ ar(d.excluded.pending) }} معلّقة، {{ ar(d.excluded.declined) }} مرفوضة، {{ ar(d.excluded.reversed) }} ملغاة.</p>
        <p><span class="chip {{ d.reconciliation.matches ? 'ok' : 'err' }}">{{ d.reconciliation.matches ? 'مطابق لتقرير سيارة آب' : 'غير مطابق لتقرير سيارة آب' }}</span>
          <span class="muted"> الأرقام من سجل عمليات سيارة آب، ومفتاح يشرحها فقط.</span></p>
      </section>
    } @else { <div class="row"><span class="spinner"></span> تحميل التقرير…</div> }
  `,
  styles: `
    .head { margin-bottom: 12px; } .head h1 { margin: 0 0 4px; }
    .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin-bottom: 12px; }
    .tile { background: #fff; border: 1px solid var(--line); border-radius: var(--radius); padding: 14px; display: flex; flex-direction: column; gap: 2px; }
    .k { color: var(--muted); font-size: .85rem; } .v { font-size: 1.7rem; font-weight: 700; } .v small { font-size: .9rem; font-weight: 400; color: var(--muted); } .s { color: var(--muted); font-size: .8rem; }
    section { margin-bottom: 12px; } .line { margin: 0; }
    .bars { display: flex; flex-direction: column; gap: 10px; }
    .bar-row { display: grid; grid-template-columns: 110px 1fr 80px; gap: 10px; align-items: center; }
    .bar-row:hover .fill { background: var(--brand-ink); }
    .track { height: 14px; display: block; border-inline-start: 1px solid var(--line); }
    .fill { display: block; height: 100%; background: var(--brand); border-start-end-radius: 4px; border-end-end-radius: 4px; min-width: 2px; }
    .bl, .bv { font-size: .9rem; }
  `,
})
export class ReportPage implements OnInit {
  api = inject(Api); route = inject(ActivatedRoute);
  r = signal<any>(null); err = signal('');
  ar = AR; sar = sar; abs = Math.abs;
  freq = (f: string) => ({ daily: 'اليومي', weekly: 'الأسبوعي', monthly: 'الشهري' } as any)[f] ?? '';
  maxB = computed(() => Math.max(1, ...(this.r()?.data.byBranch ?? []).map((b: any) => b.amountSar)));
  barsLabel = computed(() => (this.r()?.data.byBranch ?? []).map((b: any) => `${b.name} ${sar(b.amountSar)} ريال`).join('، '));
  async ngOnInit() {
    try { this.r.set(await this.api.get(`/api/reports/view/${encodeURIComponent(this.route.snapshot.paramMap.get('id') ?? '')}`)); }
    catch (e) { const x = e as ApiError; this.err.set(x.status === 401 ? 'سجّل دخولك للبوابة أولًا، ثم افتح الرابط مرة ثانية.' : x.message); }
  }
}
