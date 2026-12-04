import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError } from '../core/api';
import { ACTION_TEXT, AdminState, ConfirmDialog, ago, ar, clock, pct, usd, type Cmd } from './shared';

const DELIVERY: Record<string, { l: string; c: string }> = { sent: { l: 'وصل', c: 'ok' }, pending: { l: 'بانتظار الإرسال', c: '' }, sending: { l: 'قيد الإرسال', c: '' }, retry: { l: 'متعثر — سيعاد', c: 'warn' }, failed: { l: 'فشل', c: 'err' }, skipped: { l: 'تخطّي (المستلم غير مخوّل)', c: '' }, cancelled: { l: 'ملغى', c: '' } };
const FREQ: Record<string, string> = { daily: 'يومي', weekly: 'أسبوعي', monthly: 'شهري' };
const toast = (s: { set: (v: string) => void }, m: string) => { s.set(m); setTimeout(() => s.set(''), 4500); };

/** التقارير والإرسال: المواعيد، نتائج التسليم، وإعادة المتعثر بلا تكرار */
@Component({
  selector: 'adm-sending',
  imports: [ConfirmDialog],
  template: `
    @if (d(); as d) {
      <div class="row"><span class="chip {{ d.sendingOn ? 'ok' : 'err' }}">{{ d.sendingOn ? '✓ الإرسال يعمل' : '⏸ الإرسال موقوف من لوحة الطوارئ' }}</span>
        <span class="small muted">جداول فعّالة {{ ar(d.schedules.active ?? 0) }} · موقوفة {{ ar(d.schedules.paused ?? 0) }}</span><span class="spacer"></span>
        @for (f of ['stalled', 'all']; track f) { <button class="choice" [attr.aria-pressed]="filter() === f" (click)="filter.set(f); load()">{{ f === 'stalled' ? 'المتعثرة' : 'الكل' }}</button> }</div>
      <div class="scroll-x"><table class="t" data-testid="deliveries">
        <thead><tr><th>المستلم</th><th>القناة</th><th>الدورية</th><th>الحالة</th><th>المحاولات</th><th>السبب</th><th>آخر تحديث</th><th></th></tr></thead>
        <tbody>@for (x of d.deliveries; track x.key) {
          <tr><td>{{ x.recipient }}</td><td>{{ x.channel === 'whatsapp' ? 'واتساب' : 'إيميل' }}</td><td>{{ FREQ[x.frequency] ?? '—' }}</td>
            <td><span class="chip {{ DL[x.status]?.c }}">{{ DL[x.status]?.l ?? x.status }}</span></td><td class="num">{{ ar(x.attempts) }}</td>
            <td class="small">{{ x.reason ?? '—' }}</td><td>{{ ago(x.updatedAt) }}</td>
            <td>@if (['retry','failed','pending'].includes(x.status) && st.can('reports.retry')) { <button class="btn small" data-testid="retry" (click)="cmd.set({ title: 'إعادة إرسال تقرير إلى ' + x.recipient, url: '/api/admin/deliveries/retry', body: { key: x.key }, preview: false })">أعد الإرسال</button> }</td></tr>
        } @empty { <tr><td colspan="8" class="muted">لا تسليمات {{ filter() === 'stalled' ? 'متعثرة' : '' }}.</td></tr> }</tbody>
      </table></div>
      <p class="small muted">قبل أي إعادة نسأل مزوّد الرسائل بمفتاح التسليم؛ إن كانت وصلت نسجلها «وصل» ولا نرسلها مرة ثانية. لا تظهر أرقام الجوال أو الإيميلات هنا.</p>
    } @else if (err()) { <div class="note err">{{ err() }}</div> } @else { <span class="spinner"></span> }
    @if (cmd(); as c) { <adm-confirm [cmd]="c" (closed)="cmd.set(null)" (done)="after($event)" /> }
    @if (msg()) { <div class="toast" role="status">{{ msg() }}</div> }`,
  styles: `.btn.small { min-height: 36px; padding: 6px 12px; font-size: .9rem; } .row { margin-bottom: 10px; }
    .toast { position: fixed; bottom: 16px; inset-inline-start: 16px; background: var(--night); color: #fff; padding: 10px 14px; border-radius: 12px; z-index: 60; }`,
})
export class AdminSending implements OnInit {
  private api = inject(Api);
  st = inject(AdminState);
  d = signal<any>(null); err = signal(''); filter = signal('stalled'); cmd = signal<Cmd | null>(null); msg = signal('');
  DL = DELIVERY; FREQ = FREQ; ar = ar; ago = ago;
  ngOnInit() { this.load(); }
  async load() { try { this.d.set(await this.api.get(`/api/admin/deliveries?filter=${this.filter()}`)); } catch (e) { this.err.set((e as ApiError).message); } }
  async after(r: any) { toast(this.msg, r?.duplicatePrevented ? 'الرسالة وصلت سابقًا؛ سجلناها ولم نكررها' : r?.status === 'sent' ? 'أُرسل التقرير' : r?.paused ? 'الإرسال موقوف؛ بقي التقرير بانتظار الاستئناف' : `الحالة: ${r?.status}`); await this.load(); }
}

/** محتوى مفتاح: الإجابات المعتمدة، مصادر المحطات، والعملاء القابلون للنشر — كل تعديل يحتاج اعتمادًا */
@Component({
  selector: 'adm-content',
  imports: [FormsModule],
  template: `
    <div class="row">
      @for (k of kinds; track k.v) { <button class="choice" [attr.aria-pressed]="kind() === k.v" (click)="kind.set(k.v); load()">{{ k.l }}</button> }
      <span class="spacer"></span>
      @if (st.can('content.edit')) { <button class="btn small" (click)="startNew()">اقترح {{ kindLabel() }}</button> }
    </div>
    @if (form(); as f) {
      <section class="card stack form" data-testid="content-form">
        <h3>{{ f.id ? 'تعديل' : 'اقتراح جديد' }}: {{ kindLabel() }}</h3>
        @if (kind() === 'answer') {
          <label class="field"><span class="lbl">السؤال</span><input [(ngModel)]="f.data.title" /></label>
          <label class="field"><span class="lbl">الإجابة</span><textarea rows="3" [(ngModel)]="f.data.answer"></textarea></label>
          <label class="field"><span class="lbl">عبارات يكتبها العميل (افصل بفاصلة)</span><input [(ngModel)]="f.data.keywords" /></label>
        } @else if (kind() === 'customer') {
          <label class="field"><span class="lbl">اسم العميل</span><input [(ngModel)]="f.data.name" /></label>
          <label class="field"><span class="lbl">القطاع</span><input [(ngModel)]="f.data.sector" /></label>
          <label class="field"><span class="lbl">قصة مختصرة (بموافقة العميل)</span><textarea rows="2" [(ngModel)]="f.data.story"></textarea></label>
          <label class="row"><input type="checkbox" class="cb" [(ngModel)]="f.data.ranked" /> معتمد للظهور ضمن «أفضل العملاء»</label>
        } @else {
          <label class="field"><span class="lbl">اسم المصدر</span><input [(ngModel)]="f.data.name" /></label>
          <label class="row"><input type="checkbox" class="cb" [(ngModel)]="f.data.active" /> فعّال (نجيب من هذا الدليل)</label>
        }
        <label class="row"><input type="checkbox" class="cb" [(ngModel)]="f.data.hidden" /> إخفاء عن العملاء</label>
        <label class="field"><span class="lbl">سبب التعديل</span><input [(ngModel)]="f.note" /></label>
        @if (formErr()) { <div class="note err">{{ formErr() }}</div> }
        <div class="row"><button class="btn small" (click)="propose()" [disabled]="f.note.trim().length < 5">أرسل للاعتماد</button><button class="btn secondary small" (click)="form.set(null)">إلغاء</button></div>
        <p class="small muted">لا يظهر للعملاء إلا بعد اعتماد الإدارة.</p>
      </section>
    }
    <div class="stack items" data-testid="content">
      @for (it of items(); track it.id) {
        <article class="card item" [attr.data-id]="it.id">
          <div class="row"><b>{{ title(it.live?.data ?? it.pending?.data) }}</b>
            @if (it.live?.data?.hidden) { <span class="chip">مخفي</span> }
            @if (it.live?.data?.active === false) { <span class="chip err">موقوف</span> }
            @if (it.pending) { <span class="chip warn">بانتظار الاعتماد</span> }
            <span class="spacer"></span>
            @if (st.can('content.edit') && it.live) { <button class="btn ghost small" (click)="startEdit(it)">عدّل</button> }</div>
          @if (it.live) {
            <div class="small">{{ body(it.live.data) }}</div>
            <div class="small muted">النسخة {{ ar(it.live.version) }} · اقترحها {{ who(it.live.proposedBy) }} · اعتمدها {{ who(it.live.approvedBy) }} {{ clock(it.live.approvedAt) }}</div>
          }
          @if (it.pending; as p) {
            <div class="pending stack">
              <div class="small"><b>المقترح:</b> {{ body(p.data) }}</div>
              <div class="small muted">اقترحه {{ who(p.proposedBy) }} {{ clock(p.proposedAt) }} · «{{ p.note }}»</div>
              @if (st.can('content.approve')) {
                <div class="row"><button class="btn small" data-testid="approve" (click)="decide(it.id, p.version, true)">اعتمد</button><button class="btn secondary small" (click)="decide(it.id, p.version, false)">ارفض</button></div>
              } @else { <div class="small muted">الاعتماد للإدارة.</div> }
            </div>
          }
        </article>
      } @empty { <p class="muted">لا محتوى.</p> }
    </div>
    @if (msg()) { <div class="toast" role="status">{{ msg() }}</div> }`,
  styles: `.row { margin-bottom: 8px; } .items { gap: 8px; } .item { padding: 12px; } .pending { border-top: 1px dashed var(--line); margin-top: 8px; padding-top: 8px; gap: 6px; }
    .btn.small { min-height: 36px; padding: 6px 12px; font-size: .9rem; } .cb { width: auto; min-height: auto; } .form { margin-bottom: 12px; }
    .toast { position: fixed; bottom: 16px; inset-inline-start: 16px; background: var(--night); color: #fff; padding: 10px 14px; border-radius: 12px; z-index: 60; }`,
})
export class AdminContent implements OnInit {
  private api = inject(Api);
  st = inject(AdminState);
  kinds = [{ v: 'answer', l: 'إجابات معتمدة' }, { v: 'station_source', l: 'مصادر المحطات' }, { v: 'customer', l: 'عملاء للنشر' }];
  kind = signal('answer'); items = signal<any[]>([]); form = signal<any>(null); formErr = signal(''); msg = signal('');
  names = new Map<string, string>();
  ar = ar; clock = clock;
  kindLabel = () => ({ answer: 'إجابة', station_source: 'مصدر محطات', customer: 'عميل' } as any)[this.kind()];
  async ngOnInit() { try { for (const s of (await this.api.get('/api/admin/staff')).staff) this.names.set(s.id, s.name); } catch {} this.load(); }
  who = (id: string | null) => (id === 'system' ? 'النظام' : this.names.get(id ?? '') ?? id ?? '—');
  title = (d: any) => d?.title ?? d?.name ?? '—';
  body = (d: any) => d?.answer ?? [d?.sector, d?.story, d?.provider && (d.active === false ? 'موقوف' : 'فعّال')].filter(Boolean).join(' · ');
  async load() { this.items.set(await this.api.get(`/api/admin/content?kind=${this.kind()}`)); }
  startNew() { this.formErr.set(''); this.form.set({ id: undefined, note: '', data: this.kind() === 'station_source' ? { active: true } : {} }); }
  startEdit(it: any) { const d = { ...it.live.data }; if (Array.isArray(d.keywords)) d.keywords = d.keywords.join('، '); this.formErr.set(''); this.form.set({ id: it.id, note: '', data: d }); }
  async propose() {
    const f = this.form();
    try { await this.api.post('/api/admin/content', { id: f.id, kind: this.kind(), data: f.data, note: f.note }); this.form.set(null); toast(this.msg, 'أُرسل للاعتماد'); await this.load(); }
    catch (e) { this.formErr.set((e as ApiError).message); }
  }
  async decide(id: string, version: number, approve: boolean) {
    try { await this.api.post('/api/admin/content/decide', { id, version, approve }); toast(this.msg, approve ? 'اعتُمد ويظهر للعملاء الآن' : 'رُفض الاقتراح'); await this.load(); }
    catch (e) { toast(this.msg, (e as ApiError).message); }
  }
}

/** التكلفة والأداء */
@Component({
  selector: 'adm-perf',
  template: `
    @if (p(); as p) {
      <div class="tiles">
        <div class="tile"><span class="k">أول رد مفيد</span><span class="v num">{{ sec(p.firstUsefulReply.p50) }}</span><span class="s">الوسيط · المئين ٩٥ {{ sec(p.firstUsefulReply.p95) }}</span></div>
        <div class="tile"><span class="k">حُلّ مباشرة من الأنظمة</span><span class="v num">{{ p.directResolution.rate === null ? '—' : ar(p.directResolution.rate) + '٪' }}</span><span class="s">{{ ar(p.directResolution.count) }} من {{ ar(p.directResolution.of) }} سؤال بلا نموذج</span></div>
        <div class="tile"><span class="k">التحويل للاحتياطي</span><span class="v num">{{ ar(p.fallback.count) }}</span><span class="s">نجح {{ ar(p.fallback.succeeded) }}</span></div>
        <div class="tile"><span class="k">تكلفة اليوم / الشهر</span><span class="v num">{{ usd(p.ai.spentTodayUsd) }}</span><span class="s">الشهر {{ usd(p.ai.monthUsd) }} · السقف اليومي {{ usd(p.ai.dailyCostCapUsd) }}</span></div>
        <div class="tile"><span class="k">رحلة التسجيل ضمن {{ ar(p.journeys.targetSeconds) }} ث</span><span class="v num">{{ p.journeys.withinTargetRate === null ? '—' : pct(p.journeys.withinTargetRate * 100) }}</span><span class="s">الوسيط {{ sec(p.journeys.p50Ms) }} · {{ ar(p.journeys.completed) }} مكتملة</span></div>
      </div>
      <section class="card stack"><h2>التكلفة لكل مزوّد</h2>
        <div class="scroll-x"><table class="t" data-testid="cost">
          <thead><tr><th>المزوّد</th><th>النموذج</th><th>طلبات</th><th>نجاح</th><th>أخطاء</th><th>أول نص (وسيط)</th><th>رموز داخلة/خارجة</th><th>التكلفة</th></tr></thead>
          <tbody>@for (x of p.providers; track x.model) {
            <tr><td>{{ x.provider === 'demo' ? (x.model === 'demo-primary' ? 'OpenAI (محاكى)' : 'Claude (محاكى)') : x.provider === 'openai' ? 'OpenAI' : 'Claude' }}</td><td class="num">{{ x.model }}</td><td class="num">{{ ar(x.requests) }}</td><td class="num">{{ ar(x.ok) }}</td>
              <td class="num">{{ ar(x.errors + x.timeouts + x.rateLimited) }}</td><td class="num">{{ sec(x.ttftP50) }}</td><td class="num">{{ ar(x.inputTokens) }} / {{ ar(x.outputTokens) }}</td><td class="num">{{ usd(x.costUsd) }}</td></tr>
          } @empty { <tr><td colspan="8" class="muted">لا استدعاءات بعد.</td></tr> }</tbody>
        </table></div>
      </section>
      <section class="card stack"><h2>كيف انحلّت الأسئلة</h2>
        <ul>@for (r of resolutions(); track r[0]) { <li>{{ RES[r[0]] ?? r[0] }}: <b class="num">{{ ar(r[1]) }}</b></li> }</ul>
      </section>
    } @else if (err()) { <div class="note err">{{ err() }}</div> } @else { <span class="spinner"></span> }`,
  styles: `.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; margin-bottom: 12px; }
    .tile { background: #fff; border: 1px solid var(--line); border-radius: 14px; padding: 12px; display: flex; flex-direction: column; gap: 2px; }
    .tile .k { color: var(--muted); font-size: .85rem; } .tile .v { font-size: 1.6rem; font-weight: 700; } .tile .s { font-size: .8rem; color: var(--muted); }
    section.card { margin-bottom: 12px; }`,
})
export class AdminPerf implements OnInit {
  private api = inject(Api);
  p = signal<any>(null); err = signal('');
  RES: Record<string, string> = { direct: 'من الأنظمة مباشرة', faq: 'إجابة معتمدة', rules: 'قواعد', model: 'نموذج', clarify: 'سؤال توضيح', out_of_scope: 'خارج النطاق', faq_missing: 'لا إجابة معتمدة', aborted: 'أُلغي', interrupted: 'انقطع' };
  ar = ar; usd = usd; pct = pct;
  sec = (ms: number | null) => (ms === null || ms === undefined ? '—' : `${ar(Math.round(ms / 100) / 10)} ث`);
  resolutions = () => (Object.entries(this.p()?.byResolution ?? {}) as [string, number][]).sort((a, b) => b[1] - a[1]);
  async ngOnInit() { try { this.p.set(await this.api.get('/api/admin/performance')); } catch (e) { this.err.set((e as ApiError).message); } }
}

/** المستخدمون والأدوار، وسجل الإجراءات الإدارية */
@Component({
  selector: 'adm-staff',
  imports: [ConfirmDialog],
  template: `
    @if (s(); as s) {
      <section class="card stack"><h2>الموظفون والأدوار</h2>
        <div class="scroll-x"><table class="t" data-testid="staff">
          <thead><tr><th>الموظف</th><th>الدور</th><th>الحالة</th>@if (s.canManage) { <th></th> }</tr></thead>
          <tbody>@for (x of s.staff; track x.id) {
            <tr><td>{{ x.name }} <span class="small muted num">{{ x.id }}</span></td><td>{{ x.roleLabel }}</td><td><span class="chip {{ x.active ? 'ok' : '' }}">{{ x.active ? 'فعّال' : 'موقوف' }}</span></td>
              @if (s.canManage) { <td class="acts">
                <select #r [value]="x.role" aria-label="الدور" class="sel">@for (k of roleKeys; track k) { <option [value]="k" [selected]="x.role === k">{{ s.roles[k] }}</option> }</select>
                <button class="btn ghost small" (click)="cmd.set({ title: 'تغيير دور ' + x.name, url: '/api/admin/staff/' + x.id, body: { role: r.value }, preview: false, method: 'PATCH' })">غيّر الدور</button>
                <button class="btn ghost small" (click)="cmd.set({ title: (x.active ? 'إيقاف ' : 'تفعيل ') + x.name, url: '/api/admin/staff/' + x.id, body: { active: !x.active }, preview: false, danger: x.active, method: 'PATCH' })">{{ x.active ? 'أوقف' : 'فعّل' }}</button></td> }</tr>
          }</tbody>
        </table></div>
        <details class="small"><summary>ماذا يرى كل دور ويفعل؟</summary>
          <ul><li><b>الإدارة:</b> كل شيء، واعتماد المحتوى، وإدارة الموظفين.</li><li><b>التشغيل:</b> أوامر الإيقاف والتحويل والصيانة، إعادة الخطوات والإرسال، تكليف الطلبات.</li>
            <li><b>الدعم:</b> الطلبات غير المستلمة وطلباته فقط؛ التفاصيل والإجراءات بعد الاستلام.</li><li><b>المراقبة:</b> اللوحة والتكلفة والسجل للعرض فقط.</li></ul></details>
      </section>
    }
    @if (a(); as a) {
      <section class="card stack"><h2>سجل الإجراءات الإدارية</h2>
        <div class="scroll-x"><table class="t" data-testid="audit">
          <thead><tr><th>الوقت</th><th>الموظف</th><th>الإجراء</th><th>الهدف</th><th>السبب</th><th>النتيجة</th></tr></thead>
          <tbody>@for (e of a.entries; track $index) { <tr><td>{{ clock(e.at) }}</td><td>{{ e.staff ?? '—' }}</td><td>{{ AT[e.action] ?? e.action }}</td><td class="num">{{ e.target ?? '—' }}</td><td class="small">{{ e.reason ?? '—' }}</td><td>{{ e.result }}</td></tr> } @empty { <tr><td colspan="6" class="muted">لا إجراءات بعد.</td></tr> }</tbody>
        </table></div>
      </section>
    } @else if (auditErr()) { <div class="note warn">{{ auditErr() }}</div> }
    @if (cmd(); as c) { <adm-confirm [cmd]="c" (closed)="cmd.set(null)" (done)="load()" /> }`,
  styles: `section.card { margin-bottom: 12px; } .acts { white-space: nowrap; } .sel { width: auto; min-height: 34px; padding: 2px 8px; } .btn.small { min-height: 34px; padding: 4px 10px; font-size: .88rem; }`,
})
export class AdminStaff implements OnInit {
  private api = inject(Api);
  s = signal<any>(null); a = signal<any>(null); auditErr = signal(''); cmd = signal<Cmd | null>(null);
  roleKeys = ['admin', 'ops', 'support', 'monitor'];
  AT = ACTION_TEXT; clock = clock;
  ngOnInit() { this.load(); }
  async load() {
    this.s.set(await this.api.get('/api/admin/staff'));
    try { this.a.set(await this.api.get('/api/admin/audit')); } catch (e) { this.auditErr.set((e as ApiError).message); }
  }
}
