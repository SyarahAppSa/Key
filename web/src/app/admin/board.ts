import { Component, OnDestroy, OnInit, computed, inject, output, signal } from '@angular/core';
import { Api, ApiError } from '../core/api';
import { ACTION_TEXT, AdminState, ConfirmDialog, FEATURE_TARGET, STATE, ago, ar, clock, minutes, pct, usd, type Cmd } from './shared';

/** لوحة الطوارئ: الخدمات، الأوامر، المسار والطلبات المتوقفة، الذكاء الاصطناعي، الإرسال، والأمان */
@Component({
  selector: 'adm-board',
  imports: [ConfirmDialog],
  template: `
    @if (b(); as b) {
      <div class="row head">
        <span class="muted small">آخر تحديث {{ ago(b.at, now()) }} · تتحدث كل ١٠ ثوانٍ · فحص الخدمات كل {{ ar(b.healthIntervalMs / 1000) }} ث</span>
        <span class="spacer"></span>
        <button class="btn secondary small" (click)="checkNow()" [disabled]="checking()">افحص الآن</button>
      </div>

      @if (openIncidents().length) {
        <section class="incidents" aria-label="حوادث مفتوحة" data-testid="incidents">
          @for (i of openIncidents(); track i.id) {
            <div class="inc" [class.crit]="i.severity === 'critical'">
              <span class="ic" aria-hidden="true">{{ i.severity === 'critical' ? '✕' : '!' }}</span>
              <div class="grow"><b>{{ i.title }}</b>
                <div class="small">{{ i.severity === 'critical' ? 'حرج' : 'تنبيه' }} · بدأت {{ ago(i.firstAt, now()) }} · تكررت {{ ar(i.count) }} مرة
                  @if (i.status === 'acked') { · استلمها {{ i.ackedBy }} }</div></div>
              @if (i.status === 'open' && st.can('incidents.ack')) { <button class="btn secondary small" (click)="ask({ title: 'استلام الحادثة: ' + i.title, url: '/api/admin/incidents/' + i.id + '/ack', body: {}, preview: false })">استلمها</button> }
            </div>
          }
        </section>
      }

      <h2 class="sec">الخدمات</h2>
      <div class="svc-grid" data-testid="services">
        @for (s of b.services; track s.key) {
          <div class="svc card" [attr.data-state]="s.state" [attr.data-key]="s.key">
            <div class="row"><b>{{ s.label }}</b><span class="spacer"></span>
              <span class="chip {{ STATE[s.state].cls }}"><span aria-hidden="true">{{ STATE[s.state].icon }}</span> {{ STATE[s.state].label }}</span></div>
            <div class="small">{{ s.detail }}</div>
            <div class="small muted">آخر فحص {{ ago(s.checkedAt, now()) }}@if (s.state !== 'ok' && s.lastOkAt) { · آخر سلامة {{ ago(s.lastOkAt, now()) }} }</div>
            @if (st.demoMode() && st.can('simulate')) {
              <button class="btn ghost small sim" (click)="ask({ title: (s.simulated ? 'إنهاء محاكاة تعطل ' : 'محاكاة تعطل ') + s.label, url: '/api/admin/simulate', body: { service: s.key, down: !s.simulated } })">{{ s.simulated ? 'إنهاء المحاكاة' : 'محاكاة تعطل' }}</button>
            }
          </div>
        }
      </div>

      <h2 class="sec">أوامر التشغيل</h2>
      <section class="card stack" data-testid="controls">
        <div class="ctl-grid">
          @for (f of b.controls.features; track f.key) {
            <div class="ctl" [attr.data-feature]="f.key">
              <div><b>{{ f.label }}</b><div class="small"><span class="chip {{ f.on ? 'ok' : 'err' }}">{{ f.on ? '✓ تعمل' : '⏸ موقوفة' }}</span></div></div>
              @if (st.can('controls.toggle')) {
                <button class="btn small {{ f.on ? 'secondary' : '' }}" (click)="ask({ title: (f.on ? 'إيقاف ' : 'استئناف ') + f.label, url: '/api/admin/controls/feature', body: { feature: f.key, on: !f.on }, danger: f.on })">{{ f.on ? 'أوقف' : 'استأنف' }}</button>
              }
            </div>
          }
        </div>
        <div class="row ctl-row" data-testid="maintenance">
          <b>وضع الصيانة</b>
          <span class="chip {{ b.controls.maintenance.on ? 'err' : 'ok' }}">{{ b.controls.maintenance.on ? '⏸ مفعّل' : '✓ غير مفعّل' }}</span>
          @if (b.controls.maintenance.on) { <span class="small muted">«{{ b.controls.maintenance.message }}»</span> }
          <span class="spacer"></span>
          @if (st.can('maintenance')) {
            <button class="btn small {{ b.controls.maintenance.on ? '' : 'secondary' }}" (click)="ask({ title: b.controls.maintenance.on ? 'إنهاء وضع الصيانة' : 'تفعيل وضع الصيانة', url: '/api/admin/controls/maintenance', body: { on: !b.controls.maintenance.on }, danger: !b.controls.maintenance.on, extra: b.controls.maintenance.on ? undefined : 'maintenance_message' })">{{ b.controls.maintenance.on ? 'أنهِ الصيانة' : 'فعّل الصيانة' }}</button>
          }
        </div>
        <div class="row ctl-row" data-testid="ai-route">
          <b>مزوّد الردود</b>
          <span class="small muted">الترتيب الحالي: {{ order() }}</span>
          <span class="spacer"></span>
          @for (p of prefs; track p.v) {
            <button class="choice" [attr.aria-pressed]="b.controls.aiPreference === p.v" [disabled]="!st.can('ai.route') || b.controls.aiPreference === p.v"
              (click)="ask({ title: p.v === 'auto' ? 'العودة للمزوّد الأساسي' : 'تحويل الردود إلى ' + p.l, url: '/api/admin/controls/ai', body: { preference: p.v } })">{{ p.l }}</button>
          }
        </div>
      </section>

      <div class="cols">
        <section class="card stack">
          <h2>مسار العملاء <small class="muted">آخر {{ ar(b.journeys.funnel.days) }} أيام</small></h2>
          <div class="funnel" role="img" [attr.aria-label]="funnelLabel()">
            @for (s of b.journeys.funnel.steps; track s.label; let i = $index) {
              <div class="frow" [title]="s.label + ': ' + s.count">
                <span class="fl">{{ s.label }}</span>
                <span class="track"><span class="fill" [style.width.%]="fw(s.count)"></span></span>
                <span class="fv num">{{ ar(s.count) }}</span>
              </div>
            }
          </div>
          <div class="small muted">جارية الآن: <b class="num">{{ ar(b.journeys.inProgress) }}</b> · متوقفة: <b class="num">{{ ar(b.journeys.stuckCount) }}</b></div>
        </section>
        <section class="card stack" data-testid="reading">
          <h2>قراءة المستندات</h2>
          <div class="row"><span class="big num">{{ ar(b.reading.pending) }}</span><span>مستند محفوظ بانتظار القراءة</span></div>
          @if (b.reading.affected.length) {
            <table class="t"><thead><tr><th>الطلب</th><th>مستندات</th><th>منذ</th></tr></thead><tbody>
              @for (a of b.reading.affected; track a.ref) { <tr><td><button class="btn ghost small num" (click)="openCase.emit(a.ref)">{{ a.ref }}</button></td><td class="num">{{ ar(a.documents) }}</td><td>{{ ago(a.since, now()) }}</td></tr> }
            </tbody></table>
            @if (st.can('controls.toggle')) {
              <button class="btn" data-testid="resume-reading" (click)="ask({ title: 'إعادة تشغيل القراءة للمستندات المحفوظة', url: '/api/admin/reading/resume', body: {} })">أعد تشغيل القراءة</button>
              <p class="small muted">يقرأ المستندات المحفوظة فقط؛ المقروء سابقًا لا يُمس، والعملاء لا يعيدون الرفع.</p>
            }
          } @else { <p class="muted small">لا مستندات معلقة.</p> }
        </section>
      </div>

      <section class="card stack" data-testid="stuck">
        <h2>الطلبات المتوقفة</h2>
        @if (b.journeys.stuck.length) {
          <div class="scroll-x"><table class="t">
            <thead><tr><th>مرجع الطلب</th><th>الخطوة</th><th>متوقف منذ</th><th>السبب</th><th>الإجراء المتاح</th><th>المتابع</th></tr></thead>
            <tbody>@for (r of b.journeys.stuck; track r.ref) {
              <tr><td class="num">{{ r.ref }}@if (r.handoffRef) { <span class="chip violet">طلب موظف</span> }</td><td>{{ r.step }}</td><td>{{ minutes(r.stoppedMinutes) }}</td><td>{{ r.reason }}</td>
                <td>@if (st.can('cases.view')) { <button class="btn ghost small" (click)="openCase.emit(r.ref)">{{ r.actionLabel }}</button> } @else { {{ r.actionLabel }} }</td><td>{{ r.assignee ?? '—' }}</td></tr>
            }</tbody>
          </table></div>
        } @else { <p class="muted small">لا طلبات متوقفة.</p> }
      </section>

      <div class="cols">
        <section class="card stack" data-testid="ai">
          <h2>الذكاء الاصطناعي اليوم</h2>
          <div class="scroll-x"><table class="t">
            <thead><tr><th>المزوّد</th><th>الحالة</th><th>طلبات</th><th>نسبة الخطأ</th><th>تحويلات</th><th>أول نص</th>@if (b.ai.spentTodayUsd !== undefined) { <th>اليوم</th><th>الشهر</th> }</tr></thead>
            <tbody>@for (p of b.ai.providers; track p.model) {
              <tr><td>{{ p.label }}@if (p.simulated) { <span class="chip">محاكى</span> }</td>
                <td><span class="chip {{ p.down || p.breaker === 'open' ? 'err' : p.breaker === 'half_open' ? 'warn' : 'ok' }}">{{ p.down ? '✕ متوقف' : p.breaker === 'open' ? '✕ القاطع مفتوح' : p.breaker === 'half_open' ? '! يتعافى' : '✓ يعمل' }}</span></td>
                <td class="num">{{ ar(p.requestsToday) }}</td><td class="num">{{ pct(p.errorRate) }}</td><td class="num">{{ ar(p.fallbacksToday) }}</td><td class="num">{{ p.avgFirstTokenMs === null ? '—' : ar(p.avgFirstTokenMs) + ' مث' }}</td>
                @if (b.ai.spentTodayUsd !== undefined) { <td class="num">{{ usd(p.costTodayUsd) }}</td><td class="num">{{ usd(p.costMonthUsd) }}</td> }</tr>
            }</tbody>
          </table></div>
          <div class="small">حُلّ مباشرة من الأنظمة بلا نموذج: <b class="num">{{ pct(b.ai.today.directRate) }}</b> من {{ ar(b.ai.today.requests) }} سؤال · تحويلات للاحتياطي: <b class="num">{{ ar(b.ai.today.fallbacks) }}</b></div>
          @if (b.ai.spentTodayUsd !== undefined) {
            <div class="meter" role="meter" [attr.aria-valuenow]="b.ai.spentTodayUsd" aria-valuemin="0" [attr.aria-valuemax]="b.ai.dailyCostCapUsd" aria-label="تكلفة اليوم من السقف">
              <span class="mfill" [class.hot]="costRatio() >= 0.8" [style.width.%]="costRatio() * 100"></span></div>
            <div class="small">تكلفة اليوم {{ usd(b.ai.spentTodayUsd) }} من سقف {{ usd(b.ai.dailyCostCapUsd) }} · هذا الشهر {{ usd(b.ai.monthUsd) }}</div>
          }
        </section>
        <section class="card stack" data-testid="sending">
          <h2>التقارير والإرسال <small class="muted">آخر ٢٤ ساعة</small></h2>
          <div class="mini-tiles">
            <div><span class="num v">{{ ar(b.reports.sent) }}</span><span class="k">وصلت</span></div>
            <div><span class="num v">{{ ar(b.reports.pending) }}</span><span class="k">بانتظار الإرسال</span></div>
            <div [class.bad]="b.reports.stalled"><span class="num v">{{ ar(b.reports.stalled) }}</span><span class="k">متعثرة</span></div>
            <div><span class="num v">{{ ar(b.reports.failed) }}</span><span class="k">فشلت</span></div>
          </div>
          @if (b.reports.stalled) { <button class="btn secondary small" (click)="openSending.emit()">اعرض المتعثرة وأسبابها</button> }
        </section>
      </div>

      @if (b.security; as s) {
        <section class="card stack" data-testid="security">
          <h2>الأمان <small class="muted">آخر ٢٤ ساعة · لا تظهر رموز تحقق أو أسرار أو محتوى مستندات</small></h2>
          <div class="mini-tiles">
            <div [class.bad]="s.loginFailed >= 5"><span class="num v">{{ ar(s.loginFailed) }}</span><span class="k">دخول فاشل</span></div>
            <div [class.bad]="s.accessDenied"><span class="num v">{{ ar(s.accessDenied) }}</span><span class="k">وصول مرفوض</span></div>
            <div><span class="num v">{{ ar(s.logins) }}</span><span class="k">دخول ناجح</span></div>
          </div>
          @if (s.repeated.length) { <div class="note warn">محاولات متكررة: @for (r of s.repeated; track r.actor) { <span class="num">{{ r.actor }}</span> ({{ ar(r.count) }}) } </div> }
          @if (s.denied.length) {
            <h3>وصول مرفوض</h3>
            <ul class="small">@for (x of s.denied; track x.at) { <li>{{ x.staff }} — <span class="num">{{ x.detail }}</span> · {{ ago(x.at, now()) }}</li> }</ul>
          }
          <h3>من غيّر الإعدادات</h3>
          @if (s.changes.length) {
            <div class="scroll-x"><table class="t"><thead><tr><th>الوقت</th><th>الموظف</th><th>الإجراء</th><th>الهدف</th><th>السبب</th></tr></thead><tbody>
              @for (c of s.changes; track c.at + c.action) { <tr><td>{{ clock(c.at) }}</td><td>{{ c.staff }}</td><td>{{ ACTION_TEXT[c.action] ?? c.action }}</td><td>{{ FEATURE_TARGET[c.target] ?? c.target ?? '—' }}</td><td>{{ c.reason }}</td></tr> }
            </tbody></table></div>
          } @else { <p class="muted small">لا تغييرات.</p> }
        </section>
      }
    } @else if (err()) { <div class="note err" role="alert">{{ err() }}</div> } @else { <div class="row"><span class="spinner"></span> تحميل اللوحة…</div> }

    @if (cmd(); as c) { <adm-confirm [cmd]="c" (closed)="cmd.set(null)" (done)="afterCmd($event)" /> }
    @if (toast()) { <div class="toast" role="status">{{ toast() }}</div> }
  `,
  styles: `
    .head { margin-bottom: 8px; } h2.sec { margin: 18px 0 8px; } h2 small { font-weight: 400; font-size: .8rem; }
    .incidents { display: flex; flex-direction: column; gap: 8px; margin-bottom: 8px; }
    .inc { display: flex; gap: 10px; align-items: center; border-radius: 12px; padding: 10px 12px; background: var(--warn-soft); color: var(--warn); border: 1px solid #f0c27a; }
    .inc.crit { background: var(--err-soft); color: var(--err); border-color: #f0a9a3; }
    .inc .ic { width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; background: currentColor; color: #fff; flex: none; }
    .inc.crit .ic, .inc .ic { color: inherit; } .inc .ic { background: rgba(0,0,0,.08); }
    .grow { flex: 1; }
    .svc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; }
    .svc { display: flex; flex-direction: column; gap: 4px; padding: 12px; border-inline-start: 4px solid var(--ok); }
    .svc[data-state='down'] { border-inline-start-color: var(--err); background: #fffafa; }
    .svc[data-state='degraded'] { border-inline-start-color: #d48a00; }
    .svc[data-state='stale'] { border-inline-start-color: var(--muted); border-style: dashed; }
    .svc[data-state='not_configured'] { border-inline-start-color: var(--line); }
    .chip.stale { background: #eceaf2; color: var(--ink-2); border: 1px dashed var(--muted); }
    .sim { align-self: flex-start; }
    .ctl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px; }
    .ctl { display: flex; justify-content: space-between; align-items: center; gap: 8px; border: 1px solid var(--line); border-radius: 12px; padding: 10px; }
    .ctl-row { border-top: 1px solid var(--bg-2); padding-top: 10px; }
    .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 12px; margin-top: 12px; }
    section.card { margin-top: 12px; } .cols section.card { margin-top: 0; }
    .funnel { display: flex; flex-direction: column; gap: 6px; }
    .frow { display: grid; grid-template-columns: 120px 1fr 44px; gap: 8px; align-items: center; font-size: .9rem; }
    .track { height: 14px; background: var(--bg-2); border-radius: 4px; overflow: hidden; }
    .fill { display: block; height: 100%; background: var(--brand); border-radius: 0 4px 4px 0; }
    .fv { text-align: end; }
    .big { font-size: 1.8rem; font-weight: 700; }
    .meter { height: 10px; background: var(--bg-2); border-radius: 999px; overflow: hidden; }
    .mfill { display: block; height: 100%; background: var(--brand); } .mfill.hot { background: var(--err); }
    .mini-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 8px; }
    .mini-tiles > div { border: 1px solid var(--line); border-radius: 12px; padding: 8px 10px; display: flex; flex-direction: column; }
    .mini-tiles .v { font-size: 1.4rem; font-weight: 700; } .mini-tiles .k { color: var(--muted); font-size: .85rem; }
    .mini-tiles .bad { border-color: #f0a9a3; background: var(--err-soft); }
    .btn.small { min-height: 36px; padding: 6px 12px; font-size: .9rem; }
    .toast { position: fixed; bottom: 16px; inset-inline-start: 16px; background: var(--night); color: #fff; padding: 10px 14px; border-radius: 12px; z-index: 60; max-width: 90vw; }
  `,
})
export class AdminBoard implements OnInit, OnDestroy {
  private api = inject(Api);
  st = inject(AdminState);
  openCase = output<string>();
  openSending = output<void>();
  b = signal<any>(null);
  err = signal('');
  now = signal(Date.now());
  cmd = signal<Cmd | null>(null);
  toast = signal('');
  checking = signal(false);
  private timer: any;
  STATE = STATE; ACTION_TEXT = ACTION_TEXT; FEATURE_TARGET = FEATURE_TARGET;
  ar = ar; ago = ago; clock = clock; minutes = minutes; usd = usd; pct = pct;
  prefs = [{ v: 'auto', l: 'الأساسي (تلقائي)' }, { v: 'openai', l: 'OpenAI' }, { v: 'claude', l: 'Claude' }];
  openIncidents = computed(() => (this.b()?.incidents ?? []).filter((i: any) => i.status !== 'resolved'));
  order = computed(() => (this.b()?.ai.order ?? []).map((k: string) => (k === 'openai' ? 'OpenAI' : 'Claude')).join(' ← ') || '—');
  costRatio = computed(() => { const a = this.b()?.ai; return a?.dailyCostCapUsd ? Math.min(1, (a.spentTodayUsd ?? 0) / a.dailyCostCapUsd) : 0; });
  funnelLabel = computed(() => (this.b()?.journeys.funnel.steps ?? []).map((s: any) => `${s.label} ${s.count}`).join('، '));
  ngOnInit() { this.load(); this.timer = setInterval(() => { this.now.set(Date.now()); this.load(); }, 10_000); }
  ngOnDestroy() { clearInterval(this.timer); }
  async load() {
    try { this.b.set(await this.api.get('/api/admin/board')); this.err.set(''); } catch (e) { this.err.set((e as ApiError).message); }
    this.now.set(Date.now());
  }
  fw(n: number) { const max = Math.max(1, ...(this.b()?.journeys.funnel.steps ?? []).map((s: any) => s.count)); return (n / max) * 100; }
  ask(c: Cmd) { this.cmd.set(c); }
  async checkNow() { this.checking.set(true); try { await this.api.post('/api/admin/health/check'); await this.load(); } finally { this.checking.set(false); } }
  async afterCmd(r: any) {
    const res = r?.result;
    this.toast.set(res?.documents !== undefined ? `قُرئ ${ar(res.read)} من ${ar(res.documents)} مستند في ${ar(res.requests?.length ?? 0)} طلب` : 'نُفّذ الأمر وسُجّل باسمك');
    setTimeout(() => this.toast.set(''), 5000);
    await this.load();
  }
}
