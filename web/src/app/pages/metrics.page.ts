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
    @if (a(); as x) {
      <h2 class="sec">المحادثة ومزوّدو النماذج</h2>
      <p class="muted small">من إرسال العميل إلى أول نص مفيد أو بطاقة بنتيجة فعلية، وإلى اكتمال الرد. أرقام وتوقيتات فقط، بلا نص المحادثة.
        @if (simulated()) { <b>المزوّد الحالي محاكى (لا توجد مفاتيح في هذه البيئة).</b> }</p>
      <div class="tiles">
        <div class="tile"><span class="k">أول رد مفيد — المئين ٩٥</span><span class="v">{{ sec(x.firstUseful.p95) }}</span><span class="s">{{ ar(x.firstUseful.within2s) }} من {{ ar(x.requests) }} خلال ثانيتين</span></div>
        <div class="tile"><span class="k">اكتمال الرد — المئين ٩٥</span><span class="v">{{ sec(x.complete.p95) }}</span><span class="s">{{ ar(x.complete.within5s) }} من {{ ar(x.requests) }} خلال ٥ ثوانٍ</span></div>
        <div class="tile"><span class="k">التحويل للمزوّد الاحتياطي</span><span class="v">{{ ar(x.fallback.count) }}</span><span class="s">نجح منها {{ ar(x.fallback.succeeded) }} · المئين ٩٥ {{ sec(x.fallback.p95TotalMs) }}</span></div>
        <div class="tile" data-testid="no-ai"><span class="k">انحلّ بدون ذكاء اصطناعي</span><span class="v">{{ x.withoutAi.rate === null ? '—' : ar(x.withoutAi.rate) + '٪' }}</span><span class="s">{{ ar(x.withoutAi.count) }} من {{ ar(x.withoutAi.of) }} سؤال</span></div>
        <div class="tile"><span class="k">تكلفة المحادثة المكتملة</span><span class="v">{{ usd(x.conversations.costPerCompletedUsd.avg) }}</span><span class="s">متوسط · المئين ٩٥ {{ usd(x.conversations.costPerCompletedUsd.p95) }} · {{ ar(x.conversations.completed) }} من {{ ar(x.conversations.total) }} محادثة</span></div>
        <div class="tile"><span class="k">مصدر الفهم</span><span class="v">{{ ar(x.bySource.model) }} <small>نموذج</small></span><span class="s">{{ ar(x.bySource.rules) }} قواعد · {{ ar(x.bySource.interrupted) }} انقطاع</span></div>
      </div>
      <section class="card stack"><h3>كيف انحلّت الأسئلة</h3>
        <div class="row">@for (r of resolutions(); track r[0]) { <span class="chip {{ r[0] === 'model' ? 'violet' : '' }}">{{ resName(r[0]) }}: {{ ar(r[1]) }}</span> }</div>
      </section>
      <section class="card stack"><h3>لكل مزوّد</h3>
        <div class="scroll-x"><table class="t">
          <thead><tr><th>المزوّد</th><th>النموذج</th><th>الطلبات</th><th>نجح</th><th>مهلة</th><th>حصة</th><th>أخطاء</th><th>غير صالح</th><th>انقطاع</th><th>كاحتياطي</th><th>أول رد p95</th><th>الكامل p95</th><th>التكلفة $</th></tr></thead>
          <tbody>@for (p of x.providers; track p.model) {
            <tr><td>{{ p.provider }}</td><td class="num">{{ p.model }}</td><td class="num">{{ p.requests }}</td><td class="num">{{ p.ok }}</td><td class="num">{{ p.timeouts }}</td><td class="num">{{ p.rateLimited }}</td><td class="num">{{ p.errors }}</td><td class="num">{{ p.invalidOutput }}</td><td class="num">{{ p.interrupted }}</td><td class="num">{{ p.asFallback }}</td><td class="num">{{ sec(p.ttftP95) }}</td><td class="num">{{ sec(p.totalP95) }}</td><td class="num">{{ p.costUsd }}</td></tr>
          } @empty { <tr><td colspan="13" class="muted">لا توجد استدعاءات بعد.</td></tr> }</tbody>
        </table></div>
        <p class="small muted">حالة قاطع الدائرة: @for (b of breakers(); track b[0]) { <span class="chip {{ b[1] === 'closed' ? 'ok' : 'warn' }}">{{ b[0] }}: {{ b[1] === 'closed' ? 'يعمل' : b[1] === 'open' ? 'موقوف مؤقتًا' : 'اختبار التعافي' }}</span> }</p>
      </section>
    }
  `,
  styles: `
    .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin: 12px 0; }
    .tile { background: #fff; border: 1px solid var(--line); border-radius: var(--radius); padding: 14px; display: flex; flex-direction: column; gap: 2px; }
    .k { color: var(--muted); font-size: 0.85rem; } .v { font-size: 1.8rem; font-weight: 700; } .v small { font-size: 0.9rem; font-weight: 400; color: var(--muted); } .s { color: var(--muted); font-size: 0.8rem; }
    section { margin-bottom: 12px; } .sec { margin-top: 24px; }
    .bars { display: flex; flex-direction: column; gap: 10px; }
    .bar-row { display: grid; grid-template-columns: 150px 1fr 60px; gap: 10px; align-items: center; padding: 2px 0; }
    .bar-row:hover .fill { background: var(--brand-ink); }
    .track { height: 14px; display: block; border-inline-start: 1px solid var(--line); }
    .fill { display: block; height: 100%; background: var(--brand); border-start-end-radius: 4px; border-end-end-radius: 4px; min-width: 2px; }
    .bl { font-size: 0.9rem; } .bv { color: var(--ink); font-size: 0.9rem; }
    ul { margin: 0; padding-inline-start: 18px; }
  `,
})
export class MetricsPage implements OnInit {
  api = inject(Api);
  m = signal<any>(null);
  a = signal<any>(null);
  simulated = computed(() => (this.a()?.status?.providers ?? []).some((p: any) => p.simulated));
  breakers = computed<[string, string][]>(() => Object.entries(this.a()?.status?.breakers ?? {}) as any);
  ar = AR;
  resolutions = computed<[string, number][]>(() => Object.entries(this.a()?.byResolution ?? {}).sort((a: any, b: any) => b[1] - a[1]) as any);
  resName = (k: string) => ({ faq: 'مركز المساعدة', account_data: 'أرقام الحساب', reports: 'التقارير', stations: 'المحطات', coverage: 'التغطية', customers: 'العملاء', out_of_scope: 'خارج النطاق (رد جاهز)', rules: 'قواعد', model: 'نموذج', clarify: 'سؤال توضيح', faq_missing: 'بلا جواب معتمد', interrupted: 'انقطاع', aborted: 'ألغاه العميل' } as any)[k] ?? k;
  usd = (n: number | null) => (n === null || n === undefined ? '—' : '$' + n.toFixed(4));
  reasons = computed<[string, number][]>(() => Object.entries(this.m()?.dropReasons ?? {}) as any);
  private max = computed(() => Math.max(1, ...(this.m()?.stepAverages ?? []).map((s: any) => s.avgMs ?? 0)));
  ngOnInit() { this.load(); }
  async load() {
    const [j, a] = await Promise.all([this.api.get('/api/metrics/journeys'), this.api.get('/api/metrics/assist').catch(() => null)]);
    this.m.set(j); this.a.set(a);
  }
  width(ms: number | null) { return ms ? (ms / this.max()) * 100 : 0; }
  sec(ms: number | null) { return ms === null || ms === undefined ? '—' : AR((ms / 1000).toFixed(1)) + ' ث'; }
  pct(x: number | null) { return x === null || x === undefined ? '—' : AR(Math.round(x * 100)) + '٪'; }
  barsLabel() { return (this.m()?.stepAverages ?? []).map((s: any) => `${s.label} ${this.sec(s.avgMs)}`).join('، '); }
}
