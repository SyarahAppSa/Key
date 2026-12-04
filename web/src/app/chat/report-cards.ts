import { Component, inject, input, output, signal, OnInit, computed } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, ApiError, AR } from '../core/api';

export type BranchOpt = { id: string; code: string; name: string };
export const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const REC_STATUS: Record<string, [string, string]> = {
  pending: ['بانتظار موافقة المستلم', 'warn'], confirmed: ['موافق ومؤكد', 'ok'], declined: ['رفض الاستلام', 'err'],
  revoked: ['أوقف الاستلام', 'err'], confirmation_failed: ['تعذر إرسال التأكيد', 'err'],
};
const CH: Record<string, string> = { whatsapp: 'واتساب', email: 'إيميل' };
type Rec = { userId: string; name: string; channel: 'whatsapp' | 'email' | null; address?: string | null; self?: boolean };
type Draft = { frequency: 'daily' | 'weekly' | 'monthly'; weekday: number; monthday: number; time: string; scopeAll: boolean; branchIds: string[]; recipients: Rec[] };

/* ============ إعداد جدول تقرير (من المحادثة أو جديد) — لا تفعيل قبل التأكيد ============ */
@Component({
  selector: 'mft-report-setup',
  imports: [FormsModule],
  template: `
    <div class="card stack" data-testid="report-setup">
      <h3>إعدادات إرسال التقرير</h3>
      <p class="muted small">راجعها قبل التفعيل. الأوقات بتوقيت الرياض. كل مستلم يصله طلب تأكيد وموافقة، ولا يصله تقرير قبل موافقته.</p>
      @for (e of errors(); track e) { <p class="note warn">{{ e }}</p> }
      @for (d of drafts(); track $index; let i = $index) {
        <fieldset class="stack draft">
          <legend>تقرير {{ ar(i + 1) }}</legend>
          <div class="grid">
            <label>الدورية
              <select [(ngModel)]="d.frequency" [name]="'f' + i"><option value="daily">يومي (اليوم السابق)</option><option value="weekly">أسبوعي (الأسبوع اللي راح)</option><option value="monthly">شهري (الشهر السابق)</option></select>
            </label>
            @if (d.frequency === 'weekly') { <label>اليوم <select [(ngModel)]="d.weekday" [name]="'w' + i">@for (w of weekdays; track $index) { <option [ngValue]="$index">{{ w }}</option> }</select></label> }
            @if (d.frequency === 'monthly') { <label>يوم الشهر <select [(ngModel)]="d.monthday" [name]="'m' + i">@for (n of days; track n) { <option [ngValue]="n">{{ ar(n) }}</option> }</select></label> }
            <label>الوقت <input type="time" [(ngModel)]="d.time" [name]="'t' + i" class="ltr" required /></label>
          </div>
          <div class="stack tight">
            <span class="small"><b>النطاق</b></span>
            <label class="row"><input type="checkbox" [(ngModel)]="d.scopeAll" [name]="'all' + i" (ngModelChange)="loadOptions(i)" /> كل الفروع اللي أقدر أشوفها</label>
            @if (!d.scopeAll) {
              <div class="row">@for (b of branches(); track b.id) {
                <label class="chip pick"><input type="checkbox" [checked]="d.branchIds.includes(b.id)" (change)="toggleBranch(i, b.id)" /> {{ b.name }}</label>
              }</div>
            }
          </div>
          <div class="stack tight">
            <span class="small"><b>المستلمون</b></span>
            @for (r of d.recipients; track $index; let k = $index) {
              <div class="row rec">
                <span>{{ r.name }}{{ r.self ? ' (أنت)' : '' }}</span>
                <select [(ngModel)]="r.channel" [name]="'c' + i + '_' + k" [attr.aria-label]="'قناة ' + r.name">
                  <option [ngValue]="null" disabled>اختر القناة</option>
                  <option value="whatsapp" [disabled]="!opt(i, r.userId)?.whatsapp">واتساب {{ opt(i, r.userId)?.whatsapp ?? '' }}</option>
                  <option value="email" [disabled]="!opt(i, r.userId)?.email">إيميل {{ opt(i, r.userId)?.email ?? '' }}</option>
                </select>
                <button class="btn ghost small" type="button" (click)="d.recipients.splice(k, 1)">إزالة</button>
              </div>
            }
            @if (addable(i).length) {
              <label class="row small">إضافة مستلم
                <select [name]="'add' + i" (change)="addRecipient(i, $any($event.target).value); $any($event.target).value = ''">
                  <option value="">—</option>
                  @for (o of addable(i); track o.userId) { <option [value]="o.userId">{{ o.name }}</option> }
                </select>
              </label>
            }
            <p class="muted small">يظهر هنا فقط مستخدمو حسابك اللي عندهم صلاحية اطلاع على كل فروع النطاق.</p>
          </div>
        </fieldset>
      }
      @if (err()) { <p class="note err">{{ err() }}</p> }
      @if (!done()) {
        <div class="row">
          <button class="btn" (click)="activate()" [disabled]="busy() || !valid()">أكّد وفعّل</button>
          <button class="btn secondary" type="button" (click)="cancelled.emit()">إلغاء</button>
        </div>
      } @else {
        <p class="note ok">تم التفعيل. وصل لكل مستلم طلب تأكيد، ويبدأ الإرسال لمن يوافق.</p>
        @for (s of done(); track s.id) { <p class="small">{{ s.describe }} · {{ s.scopeLabel }}</p> }
      }
    </div>
  `,
  styles: `
    .draft { border: 1px solid var(--line); border-radius: 12px; padding: 12px; margin: 0; }
    legend { font-weight: 700; padding: 0 6px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
    label { display: flex; flex-direction: column; gap: 4px; font-size: .9rem; }
    label.row { flex-direction: row; }
    .chip.pick { cursor: pointer; gap: 6px; padding: 6px 10px; }
    .tight { gap: 6px; }
    .rec { justify-content: space-between; border-bottom: 1px dashed var(--line); padding-bottom: 6px; }
  `,
})
export class ReportSetup implements OnInit {
  api = inject(Api);
  initial = input<any[]>([]);
  branches = input<BranchOpt[]>([]);
  errors = input<string[]>([]);
  created = output<any[]>();
  cancelled = output<void>();
  drafts = signal<Draft[]>([]);
  options = signal<Record<number, any[]>>({});
  busy = signal(false); err = signal(''); done = signal<any[] | null>(null);
  weekdays = WEEKDAYS; days = Array.from({ length: 28 }, (_, i) => i + 1); ar = AR;

  ngOnInit() {
    const init = this.initial().length ? this.initial() : [{ frequency: 'weekly', weekday: 0, time: '08:00', scope: { type: 'account' }, recipients: [] }];
    this.drafts.set(init.map((d: any) => ({
      frequency: d.frequency && d.frequency !== 'now' ? d.frequency : 'weekly', weekday: d.weekday ?? 0, monthday: d.monthday ?? 1, time: d.time ?? '08:00',
      scopeAll: d.scope?.type !== 'branches', branchIds: d.scope?.branchIds ?? [], recipients: (d.recipients ?? []).map((r: any) => ({ ...r })),
    })));
    this.drafts().forEach((_, i) => this.loadOptions(i));
  }
  async loadOptions(i: number) {
    const d = this.drafts()[i];
    const q = d.scopeAll || !d.branchIds.length ? '' : '?branchIds=' + d.branchIds.join(',');
    try {
      const opts = await this.api.get<any[]>('/api/reports/recipient-options' + q);
      this.options.update((o) => ({ ...o, [i]: opts }));
      if (!d.recipients.length) { const me = opts.find((x) => x.self); if (me) d.recipients.push({ userId: me.userId, name: me.name, self: true, channel: me.whatsapp ? 'whatsapp' : 'email' }); }
      d.recipients = d.recipients.filter((r) => opts.some((o) => o.userId === r.userId));
      this.drafts.update((x) => [...x]);
    } catch (e) { this.err.set((e as ApiError).message); }
  }
  opt(i: number, userId: string) { return this.options()[i]?.find((o) => o.userId === userId); }
  addable(i: number) { const d = this.drafts()[i]; return (this.options()[i] ?? []).filter((o) => !d.recipients.some((r) => r.userId === o.userId)); }
  addRecipient(i: number, userId: string) {
    const o = this.opt(i, userId); if (!o) return;
    this.drafts()[i].recipients.push({ userId, name: o.name, self: o.self, channel: o.email ? 'email' : o.whatsapp ? 'whatsapp' : null });
    this.drafts.update((x) => [...x]);
  }
  toggleBranch(i: number, id: string) {
    const d = this.drafts()[i];
    d.branchIds = d.branchIds.includes(id) ? d.branchIds.filter((x) => x !== id) : [...d.branchIds, id];
    this.loadOptions(i);
  }
  valid = computed(() => this.drafts().every((d) => d.time && (d.scopeAll || d.branchIds.length) && d.recipients.length && d.recipients.every((r) => r.channel)));
  async activate() {
    this.err.set(''); this.busy.set(true);
    const out: any[] = [];
    try {
      for (const d of this.drafts()) {
        out.push(await this.api.post('/api/reports/schedules', {
          frequency: d.frequency, weekday: d.weekday, monthday: d.monthday, time: d.time,
          scope: d.scopeAll ? { type: 'account' } : { type: 'branches', branchIds: d.branchIds },
          recipients: d.recipients.map((r) => ({ userId: r.userId, channel: r.channel })),
        }));
      }
      this.done.set(out); this.created.emit(out);
    } catch (e) { this.err.set((e as ApiError).message + (out.length ? ` (فُعّل ${AR(out.length)} قبل الخطأ)` : '')); }
    finally { this.busy.set(false); }
  }
}

/* ============ إدارة التقارير: الجداول، التعديل والإيقاف، وتقرير الآن ============ */
@Component({
  selector: 'mft-reports',
  imports: [FormsModule, RouterLink, ReportSetup],
  template: `
    <div class="card stack" data-testid="reports-manager">
      <div class="row"><h3 style="margin:0">تقارير مفتاح</h3><span class="spacer"></span>
        <button class="btn secondary small" (click)="creating.set(!creating())">{{ creating() ? 'إغلاق' : 'جدول جديد' }}</button></div>
      <div class="row now">
        <label class="sr-only" for="np">فترة تقرير الآن</label>
        <select id="np" [(ngModel)]="nowPeriod" name="np">
          <option value="last_week">الأسبوع اللي راح</option><option value="this_week">هذا الأسبوع</option><option value="yesterday">أمس</option>
          <option value="last_month">الشهر اللي راح</option><option value="this_month">هذا الشهر</option>
        </select>
        <button class="btn" (click)="now()" [disabled]="busy()">تقرير الآن</button>
      </div>
      @if (nowResult(); as r) {
        <div class="note info stack tight">
          <b>{{ r.data.scopeLabel }} · {{ r.data.period.label }}</b>
          @for (l of r.summary; track l) { <span>{{ l }}</span> }
          <a [routerLink]="['/reports', r.id]" class="btn secondary small" style="align-self:flex-start">عرض التقرير الكامل</a>
        </div>
      }
      @if (creating()) { <mft-report-setup [branches]="branches()" (created)="load(); creating.set(false)" (cancelled)="creating.set(false)" /> }
      @for (s of list(); track s.id) {
        <div class="sched stack tight" [attr.data-testid]="'schedule-' + s.id">
          <div class="row"><b>{{ s.scopeLabel }}</b><span class="chip {{ s.status === 'active' ? 'ok' : 'warn' }}">{{ s.status === 'active' ? 'مفعّل' : 'موقوف مؤقتًا' }}</span></div>
          <span class="small">{{ s.describe }}</span>
          @if (s.nextRunAt) { <span class="small muted">الإرسال القادم: {{ when(s.nextRunAt) }}</span> }
          <div class="row">@for (r of s.recipients; track r.id) {
            <span class="chip {{ st(r.status)[1] }}" [title]="st(r.status)[0]">{{ r.name.split(' (')[0] }} · {{ ch[r.channel] }} {{ r.address }} — {{ st(r.status)[0] }}</span>
          }</div>
          @if (s.canManage) {
            @if (editing() === s.id) {
              <div class="row">
                <select [(ngModel)]="edit.frequency" name="ef"><option value="daily">يومي</option><option value="weekly">أسبوعي</option><option value="monthly">شهري</option></select>
                @if (edit.frequency === 'weekly') { <select [(ngModel)]="edit.weekday" name="ew">@for (w of weekdays; track $index) { <option [ngValue]="$index">{{ w }}</option> }</select> }
                @if (edit.frequency === 'monthly') { <select [(ngModel)]="edit.monthday" name="em">@for (n of days; track n) { <option [ngValue]="n">{{ ar(n) }}</option> }</select> }
                <input type="time" class="ltr" [(ngModel)]="edit.time" name="et" aria-label="الوقت" />
                <button class="btn small" (click)="save(s.id)">حفظ</button><button class="btn ghost small" (click)="editing.set(null)">تراجع</button>
              </div>
            } @else {
              <div class="row">
                <button class="btn ghost small" (click)="startEdit(s)">تعديل الجدول</button>
                @if (s.status === 'active') { <button class="btn ghost small" (click)="set(s.id, 'paused')">إيقاف مؤقت</button> }
                @else { <button class="btn ghost small" (click)="set(s.id, 'active')">استئناف</button> }
                <button class="btn ghost small danger" (click)="set(s.id, 'cancelled')">إلغاء الجدول</button>
              </div>
            }
          }
        </div>
      } @empty { @if (!creating()) { <p class="muted small">ما فيه تقارير مجدولة. اكتب مثلًا: «أرسل لي كل أحد الساعة ٨ صباحًا تقرير الأسبوع اللي راح على الواتساب».</p> } }
      @if (err()) { <p class="note err">{{ err() }}</p> }
    </div>
  `,
  styles: `.sched { border-top: 1px solid var(--line); padding-top: 10px; } .tight { gap: 6px; } .danger { color: var(--err); } .now select { max-width: 200px; }`,
})
export class ReportsManager implements OnInit {
  api = inject(Api);
  branches = input<BranchOpt[]>([]);
  list = signal<any[]>([]); creating = signal(false); busy = signal(false); err = signal('');
  nowResult = signal<any>(null); editing = signal<string | null>(null);
  nowPeriod = 'last_week';
  edit: any = {};
  weekdays = WEEKDAYS; days = Array.from({ length: 28 }, (_, i) => i + 1); ar = AR; ch = CH;
  st = (s: string) => REC_STATUS[s] ?? [s, ''];
  when = (ts: number) => new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-arab', { timeZone: 'Asia/Riyadh', weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).format(ts);
  ngOnInit() { this.load(); }
  async load() { try { this.list.set(await this.api.get('/api/reports/schedules')); } catch (e) { this.err.set((e as ApiError).message); } }
  async now() {
    this.busy.set(true); this.err.set('');
    try { this.nowResult.set(await this.api.post('/api/reports/now', { period: this.nowPeriod, scope: { type: 'account' } })); }
    catch (e) { this.err.set((e as ApiError).message); } finally { this.busy.set(false); }
  }
  startEdit(s: any) { this.edit = { frequency: s.frequency, weekday: s.weekday ?? 0, monthday: s.monthday ?? 1, time: s.time }; this.editing.set(s.id); }
  async save(id: string) { await this.patch(id, this.edit); this.editing.set(null); }
  set(id: string, status: string) { return this.patch(id, { status }); }
  private async patch(id: string, b: any) {
    this.err.set('');
    try { await this.api.patch(`/api/reports/schedules/${id}`, b); await this.load(); } catch (e) { this.err.set((e as ApiError).message); }
  }
}

/* ============ أرقام من النظام مع رابط التقرير الكامل ============ */
@Component({
  selector: 'mft-figures',
  imports: [RouterLink],
  template: `
    <div class="card stack tight" data-testid="figures">
      <span class="muted small">{{ periodLabel() }} · من سجل عمليات سيارة آب</span>
      @for (l of lines(); track l) { <span>{{ l }}</span> }
      @if (reportId()) { <a class="btn secondary small" style="align-self:flex-start" [routerLink]="['/reports', reportId()]">عرض التقرير الكامل</a> }
    </div>`,
  styles: `.tight { gap: 6px; }`,
})
export class FiguresCard { lines = input<string[]>([]); periodLabel = input(''); reportId = input<string | null>(null); }

/* ============ جواب مركز المساعدة مع زر الخطوة ============ */
@Component({
  selector: 'mft-answer',
  template: `
    <div class="card stack tight" data-testid="help-answer">
      <span class="chip violet" style="align-self:flex-start">مركز المساعدة</span>
      <b>{{ title() }}</b>
      @if (action(); as a) { <button class="btn small" style="align-self:flex-start" (click)="act.emit(a.target)">{{ a.label }}</button> }
    </div>`,
  styles: `.tight { gap: 8px; }`,
})
export class AnswerCard { title = input(''); action = input<{ label: string; target: string } | null>(null); act = output<string>(); }

/* ============ المحطات: بالموقع أو المدينة والحي، مع رابط الاتجاهات ============ */
@Component({
  selector: 'mft-stations',
  imports: [FormsModule],
  template: `
    <div class="card stack" data-testid="stations">
      <div class="row">
        <button class="btn small" (click)="locate()" [disabled]="busy()">شارك موقعي</button>
        <form class="row" (ngSubmit)="byPlace()"><label class="sr-only" for="pl">المدينة أو الحي</label>
          <input id="pl" name="pl" [(ngModel)]="place" placeholder="المدينة أو الحي، مثل: العليا" style="max-width:220px" />
          <button class="btn secondary small" type="submit">ابحث</button></form>
        <select [(ngModel)]="fuelSel" name="fs" aria-label="نوع الوقود" (ngModelChange)="refresh()"><option [ngValue]="null">كل أنواع الوقود</option><option value="diesel">ديزل</option><option value="91">بنزين ٩١</option><option value="95">بنزين ٩٥</option></select>
      </div>
      @if (msg()) { <p class="note warn small">{{ msg() }}</p> }
      @if (rows().length) {
        <ul class="list">@for (s of rows(); track s.id) {
          <li><div class="stack tight"><b>{{ s.name }}</b><span class="small muted">{{ s.city }} · {{ s.district }}{{ s.distanceKm !== null ? ' · ' + km(s.distanceKm) : '' }}</span>
            <span class="small">{{ s.fuelTypes.join('، ') }}{{ s.hours ? ' · ' + s.hours : '' }}</span></div>
            <a class="btn secondary small" [href]="s.directionsUrl" target="_blank" rel="noopener">الاتجاهات</a></li>
        }</ul>
      }
      <span class="small muted">من دليل محطات سيارة آب الفعّالة · آخر تحديث {{ upd() }}</span>
    </div>`,
  styles: `.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; } li { display: flex; justify-content: space-between; align-items: center; gap: 8px; border-bottom: 1px solid var(--line); padding-bottom: 8px; } .tight { gap: 2px; }`,
})
export class StationsCard implements OnInit {
  api = inject(Api);
  fuel = input<string | null>(null);
  initialResults = input<any[]>([]);
  updatedAt = input<number>(0);
  rows = signal<any[]>([]); busy = signal(false); msg = signal('');
  place = ''; fuelSel: string | null = null;
  private last: { lat?: number; lng?: number; place?: string } = {};
  private upd0 = signal(0);
  upd = computed(() => this.upd0() ? new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-arab', { day: 'numeric', month: 'long', year: 'numeric' }).format(this.upd0()) : '—');
  km = (n: number) => AR(n.toFixed(1)) + ' كم';
  ngOnInit() { this.fuelSel = this.fuel(); this.rows.set(this.initialResults()); this.upd0.set(this.updatedAt()); }
  locate() {
    this.msg.set('');
    if (!navigator.geolocation) { this.msg.set('المتصفح ما يدعم تحديد الموقع، اكتب المدينة والحي.'); return; }
    this.busy.set(true);
    navigator.geolocation.getCurrentPosition(
      (p) => { this.last = { lat: p.coords.latitude, lng: p.coords.longitude }; this.refresh(); },
      () => { this.busy.set(false); this.msg.set('ما قدرت أوصل لموقعك. اكتب المدينة والحي بدلًا منه.'); },
      { timeout: 8000, maximumAge: 300000 },
    );
  }
  byPlace() { if (this.place.trim()) { this.last = { place: this.place.trim() }; this.refresh(); } }
  async refresh() {
    if (!this.last.place && this.last.lat === undefined) return;
    this.busy.set(true); this.msg.set('');
    const q = new URLSearchParams();
    if (this.fuelSel) q.set('fuel', this.fuelSel);
    if (this.last.place) q.set('place', this.last.place);
    if (this.last.lat !== undefined) { q.set('lat', String(this.last.lat)); q.set('lng', String(this.last.lng)); }
    try {
      const r = await this.api.get<any>('/api/stations/search?' + q.toString());
      this.rows.set(r.results); this.upd0.set(r.updatedAt);
      if (!r.total) this.msg.set(this.last.place ? 'ما لقيت محطات مطابقة لهذا المكان في الدليل.' : 'ما لقيت محطات مطابقة.');
    } catch (e) { this.msg.set((e as ApiError).message); } finally { this.busy.set(false); }
  }
}

/* ============ الحساب المتوقف: تقرير فترة الاستخدام بعد التحقق ============ */
@Component({
  selector: 'mft-suspended-report',
  imports: [FormsModule, RouterLink],
  template: `
    <div class="card stack" data-testid="suspended-report">
      <h3>حسابك متوقف</h3>
      <p class="small">تقدر تطلب تقريرًا عن فترة استخدامك السابقة بعد التحقق من هويتك برمز يصل جوالك المسجّل. متاح لمالك الحساب أو مديره.</p>
      @if (!ch()) { <button class="btn" (click)="start()" [disabled]="busy()">أرسل رمز التحقق</button> }
      @else if (!result()) {
        <p class="small">أرسلنا رمزًا إلى {{ ch().phoneMasked }}.</p>
        <form class="row" (ngSubmit)="verify()"><label class="sr-only" for="sc">رمز التحقق</label>
          <input id="sc" name="sc" [(ngModel)]="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" class="ltr" style="max-width:140px" />
          <button class="btn" type="submit" [disabled]="busy() || code.length < 6">تحقق واعرض التقرير</button></form>
      }
      @if (result(); as r) {
        <div class="note info stack tight"><b>فترة الاستخدام: {{ r.data.period.label }}</b>@for (l of r.summary; track l) { <span>{{ l }}</span> }</div>
        <a class="btn secondary" [routerLink]="['/reports', r.id]">عرض التقرير الكامل</a>
      }
      @if (err()) { <p class="note err">{{ err() }}</p> }
    </div>`,
  styles: `.tight { gap: 6px; }`,
})
export class SuspendedReport {
  api = inject(Api);
  ch = signal<any>(null); result = signal<any>(null); busy = signal(false); err = signal('');
  code = '';
  async start() { this.err.set(''); this.busy.set(true); try { this.ch.set(await this.api.post('/api/reports/suspended/start')); } catch (e) { this.err.set((e as ApiError).message); } finally { this.busy.set(false); } }
  async verify() {
    this.err.set(''); this.busy.set(true);
    try { this.result.set(await this.api.post('/api/reports/suspended/verify', { challengeId: this.ch().challengeId, code: this.code })); }
    catch (e) { this.err.set((e as ApiError).message); } finally { this.busy.set(false); }
  }
}
