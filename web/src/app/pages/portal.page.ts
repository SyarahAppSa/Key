import { Component, inject, signal, OnInit, computed } from '@angular/core';
import { Api, AR, type Caps, type Me } from '../core/api';
import { Thread, type Msg } from '../chat/thread';
import { VehicleCard, ExcelVehiclesCard, DriversCard } from '../chat/fleet-cards';
import { LimitsCard, MoveCard, RefuelCard } from '../chat/ops-cards';
import { streamInto } from '../chat/stream';
import { RouterLink, Router, ActivatedRoute } from '@angular/router';
import { ReportSetup, ReportsManager, FiguresCard, AnswerCard, StationsCard, SuspendedReport } from '../chat/report-cards';

type Mode = null | 'vehicle' | 'excel' | 'drivers' | 'limits' | 'move' | 'refuel' | 'reports' | 'report_setup' | 'stations' | 'answer' | 'figures';
const ROLE: Record<string, string> = { owner: 'مالك الحساب', admin: 'مدير', branch_manager: 'مدير فرع', viewer: 'اطلاع فقط' };

/** البوابة: عند دخول العميل القائم يُفتح «مفتاح» بصلاحياته الحالية مباشرة */
@Component({
  selector: 'app-portal',
  imports: [Thread, VehicleCard, ExcelVehiclesCard, DriversCard, LimitsCard, MoveCard, RefuelCard, RouterLink, ReportSetup, ReportsManager, FiguresCard, AnswerCard, StationsCard, SuspendedReport],
  template: `
    @if (loading()) { <div class="row"><span class="spinner"></span> تحميل…</div> }
    @else if (!me()?.user) {
      <div class="stack" style="max-width:560px;margin:24px auto">
        <h1>دخول بوابة الشركات</h1>
        <p class="note info small">في البيئة التجريبية تختار مستخدمًا اصطناعيًا بدل الدخول الموحد للبوابة. كل مستخدم له صلاحيات مختلفة.</p>
        @for (u of users(); track u.id) {
          <button class="card user" (click)="login(u.id)"><b>{{ u.name }}</b><span class="muted small">{{ u.accountName }} · {{ role[u.role] }}</span></button>
        }
      </div>
    } @else {
      @let u = me()!.user!;
      <div class="row head">
        <div><h1>{{ u.name }}</h1><span class="chip">{{ role[u.role] }}</span> <span class="chip">{{ u.branches.length === 1 ? u.branches[0].name : ar(u.branches.length) + ' فروع' }}</span></div>
        <span class="spacer"></span>
        @if (api.config()?.demoMode) { <a class="btn ghost small" routerLink="/dev/outbox">رسائل التقارير (تجريبي)</a> }
        <button class="btn ghost small" (click)="logout()">خروج</button>
      </div>
      <div class="layout">
        <section class="card stack fleet" aria-labelledby="fl-h">
          <h2 id="fl-h">الأسطول ({{ ar(ov()?.vehicles?.length ?? 0) }})</h2>
          <div class="scroll-x"><table class="t">
            <thead><tr><th>اللوحة</th><th>الفرع</th><th>الحالة</th><th>سياسة الوقود</th></tr></thead>
            <tbody>
              @for (v of ov()?.vehicles ?? []; track v.id) {
                <tr><td>{{ v.plateDisplay }}</td><td>{{ branchName(v.branchId) }}</td>
                  <td><span class="chip {{ v.status === 'active' ? 'ok' : 'warn' }}">{{ v.status === 'active' ? 'مفعّلة' : v.status === 'pending_policy' ? 'بانتظار السياسة' : v.status === 'inactive' ? 'موقوفة' : v.status }}</span></td>
                  <td class="small">{{ policyText(v.policy) }}</td></tr>
              } @empty { <tr><td colspan="4" class="muted">لا توجد مركبات بعد.</td></tr> }
            </tbody>
          </table></div>
        </section>
        <section class="stack" aria-label="مفتاح">
          @if (me()!.accountStatus === 'suspended') {
            <mft-suspended-report />
          } @else if (!me()!.miftahAvailable) {
            <p class="note info">مفتاح غير مفعّل لهذا الحساب بعد.</p>
          } @else {
            <div class="row">
              <img src="brand/miftah-mark.svg" width="28" height="28" alt="" /><h2 style="margin:0">مفتاح</h2>
            </div>
            <mft-thread [messages]="msgs()" (said)="onText($event)" placeholder="مثال: غيّر حد مركبات فرع الرياض إلى ١٥٠ لتر أسبوعيًا">
              @if (!u.canWrite) { <p class="note warn">صلاحيتك اطلاع فقط. تقدر تسأل عن الأسطول وسبب تعذر التعبئة، والإضافة والتعديل تحتاج صلاحية تنفيذ.</p> }
              @if (!mode() || finished()) {
                <div class="row quick">
                  @if (u.canWrite) {
                    <button class="btn secondary" (click)="open('vehicle')">أضف مركبة</button>
                    <button class="btn secondary" (click)="open('excel')">استورد من Excel</button>
                    <button class="btn secondary" (click)="open('drivers')">أضف سائقًا</button>
                    <button class="btn secondary" (click)="open('limits')">عدّل الحدود</button>
                    <button class="btn secondary" (click)="open('move')">انقل مركبات</button>
                  }
                  <button class="btn secondary" (click)="open('refuel')">ليش ما عبّت؟</button>
                  <button class="btn secondary" (click)="open('reports')">تقارير مفتاح</button>
                  <button class="btn secondary" (click)="open('stations')">محطات قريبة</button>
                </div>
              }
              @if (caps(); as c) {
                @if (mode() === 'vehicle') { <mft-vehicle [caps]="c" [branches]="writable()" (done)="done($event)" /> }
                @if (mode() === 'excel') { <mft-excel-vehicles [caps]="c" [branches]="writable()" (done)="done($event)" /> }
                @if (mode() === 'drivers') { <mft-drivers [vehicles]="ov()?.vehicles ?? []" (done)="done($event)" /> }
                @if (mode() === 'limits') { <mft-limits [caps]="c" [branches]="ov()?.branches ?? []" [vehicles]="ov()?.vehicles ?? []" [initial]="initial()" (done)="opsDone($event)" /> }
                @if (mode() === 'move') { <mft-move [branches]="ov()?.branches ?? []" [vehicles]="ov()?.vehicles ?? []" [initial]="initial()" (done)="opsDone($event)" /> }
                @if (mode() === 'refuel') { <mft-refuel [vehicles]="ov()?.vehicles ?? []" [initialVehicleId]="initial()?.vehicleId ?? null" (action)="refuelAction($event)" /> }
                @if (mode() === 'reports') { <mft-reports [branches]="u.branches" /> }
                @if (mode() === 'report_setup') { <mft-report-setup [initial]="initial()?.drafts ?? []" [errors]="initial()?.errors ?? []" [branches]="u.branches" (created)="say('فعّلت التقارير. يوصل كل مستلم طلب تأكيد، ويبدأ الإرسال بعد موافقته.', 'ok')" (cancelled)="mode.set(null)" /> }
                @if (mode() === 'stations') { <mft-stations [fuel]="initial()?.fuel ?? null" [initialResults]="initial()?.results ?? []" [updatedAt]="initial()?.updatedAt ?? 0" /> }
                @if (mode() === 'answer') { <mft-answer [title]="initial()?.title" [action]="initial()?.action" (act)="act($event)" /> }
                @if (mode() === 'figures') { <mft-figures [lines]="initial()?.lines ?? []" [periodLabel]="initial()?.periodLabel ?? ''" [reportId]="initial()?.reportId ?? null" /> }
                @if (mode()) { <button class="btn ghost" (click)="mode.set(null)">إغلاق البطاقة</button> }
              }
            </mft-thread>
          }
        </section>
      </div>
    }
  `,
  styles: `
    .user { text-align: start; display: flex; flex-direction: column; gap: 2px; cursor: pointer; font: inherit; color: inherit; margin-bottom: 8px; width: 100%; }
    .user:hover { border-color: var(--brand); }
    .quick .btn { min-height: 40px; padding: 6px 14px; }
    .head { margin-bottom: 12px; } .head h1 { margin: 0 0 4px; }
    .layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); gap: 16px; align-items: start; }
    @media (max-width: 860px) { .layout { grid-template-columns: 1fr; } .fleet { order: 2; } }
  `,
})
export class PortalPage implements OnInit {
  api = inject(Api);
  router = inject(Router);
  me = signal<Me | null>(null);
  ov = signal<any>(null);
  users = signal<any[]>([]);
  loading = signal(true);
  mode = signal<Mode>(null);
  finished = signal(false);
  initial = signal<any>(null);
  open(m: Mode, init: any = null) { this.finished.set(false); this.mode.set(null); this.initial.set(init); queueMicrotask(() => this.mode.set(m)); }
  msgs = signal<Msg[]>([]);
  role = ROLE; ar = AR;
  private seq = 0;
  caps = computed<Caps | null>(() => this.ov()?.capabilities ?? null);
  writable = computed(() => (this.ov()?.branches ?? []).filter((b: any) => b.canWrite));
  private route = inject(ActivatedRoute);
  async ngOnInit() {
    await this.load();
    // قادم من الصفحة الأولى: سؤال مكتوب في «اسأل مفتاح» أو إجراء مختار
    const q = this.route.snapshot.queryParamMap;
    if (this.me()?.user) {
      const ask = q.get('ask'), open = q.get('open') as Mode;
      if (ask) this.onText(ask.slice(0, 300));
      else if (open) this.act(open as string);
    }
  }
  async load() {
    this.loading.set(true);
    try {
      this.me.set(await this.api.get('/api/me'));
      if (this.me()?.user) {
        this.ov.set(await this.api.get('/api/fleet/overview').catch(() => null));
        if (!this.msgs().length) this.say(`أهلًا ${this.me()!.user!.name.split(' ')[0]}. أقدر أضيف مركبات بسياسة وقودها، أستورد أسطولك من Excel، أضيف السائقين، أعدّل الحدود، أنقل المركبات بين الفروع، أشرح ليش مركبة ما قدرت تعبي، أجهز تقارير الصرف وأرسلها لك بالواتساب أو الإيميل، وأدلك على أقرب محطة — حسب صلاحياتك.`);
      } else if (this.api.config()?.demoMode !== false) this.users.set(await this.api.get('/api/demo/users').catch(() => []));
    } finally { this.loading.set(false); }
  }
  say(text: string, tone?: Msg['tone']) { this.msgs.update((m) => [...m, { id: ++this.seq, from: 'miftah', text, tone }]); }
  async login(id: string) { await this.api.post('/api/demo/login', { userId: id }); this.msgs.set([]); await this.load(); }
  async logout() { await this.api.post('/api/logout'); this.me.set(null); this.msgs.set([]); await this.load(); }
  branchName(id: string) { return this.ov()?.branches?.find((b: any) => b.id === id)?.name ?? '—'; }
  policyText(p: any) {
    const c = this.caps(); if (!p || !c) return '—';
    const l = (k: 'fuelTypes' | 'units' | 'periods', v: string) => c[k].find((x) => x.code === v)?.label ?? v;
    return `${l('fuelTypes', p.fuelType)}، ${p.value} ${l('units', p.unit)} ${l('periods', p.period)}`;
  }
  async done(b: any) {
    this.finished.set(true);
    this.ov.set(await this.api.get('/api/fleet/overview'));
    if (b.counts.saved) this.say(b.kind === 'vehicles' ? `حدّثت الأسطول: ${AR(b.counts.saved)} مركبة محفوظة.` : `أُضيف ${AR(b.counts.saved)} سائق وتم الربط.`, 'ok');
  }
  async opsDone(r: { kind: 'limits' | 'move'; saved: number; failed: number }) {
    this.ov.set(await this.api.get('/api/fleet/overview'));
    const what = r.kind === 'limits' ? 'تحديث حد' : 'نقل';
    this.say(r.failed ? `تم ${what} ${AR(r.saved)} مركبة، و${AR(r.failed)} تحتاج إعادة محاولة.` : `تم ${what} ${AR(r.saved)} مركبة.`, r.failed ? 'warn' : 'ok');
  }
  refuelAction(a: { type: 'change_limits' | 'support'; vehicleId: string }) {
    if (a.type === 'change_limits') this.open('limits', { vehicleIds: [a.vehicleId] });
    else this.say('شارك مرجع العملية الظاهر في البطاقة مع فريق الدعم ليراجعها معك.');
  }
  /** زر الخطوة في جواب مركز المساعدة */
  act(target: string) {
    const canWrite = this.me()?.user?.canWrite;
    const need = () => this.say('هذا يحتاج صلاحية تنفيذ على الفرع، وصلاحيتك الحالية اطلاع فقط.', 'warn');
    if (['vehicle', 'excel', 'drivers', 'limits', 'move'].includes(target)) return canWrite ? this.open(target as Mode) : need();
    if (target === 'reports' || target === 'refuel' || target === 'stations') return this.open(target as Mode);
    if (target === 'wallet') return this.onText('كم رصيد المحفظة؟');
    if (target === 'invoices') return this.onText('وش آخر الفواتير؟');
    if (target === 'register') return this.router.navigate(['/register']);
  }
  async onText(t: string) {
    this.msgs.update((m) => [...m, { id: ++this.seq, from: 'user', text: t }]);
    const r = await streamInto(this.api, this.msgs, () => ++this.seq, t, 'portal');
    if (!r) return;
    const canWrite = this.me()?.user?.canWrite;
    const need = () => this.say('هذا يحتاج صلاحية تنفيذ على الفرع، وصلاحيتك الحالية اطلاع فقط.', 'warn');
    const c = r.card;
    switch (c.card) {
      case 'open':
        if (c.target === 'vehicle') canWrite ? this.open('vehicle') : need();
        else if (c.target === 'excel') canWrite ? this.open('excel') : need();
        else if (c.target === 'drivers') canWrite ? this.open('drivers') : need();
        break;
      case 'policy': canWrite ? this.open('vehicle') : need(); break;
      case 'change_limits':
        if (!canWrite) { need(); break; }
        for (const e of c.errors) this.say(e, 'warn');
        this.open('limits', { branchId: c.branchId, vehicleIds: c.vehicleIds, policy: c.policy });
        break;
      case 'move_vehicles':
        if (!canWrite) { need(); break; }
        for (const e of c.errors) this.say(e, 'warn');
        this.open('move', { vehicleIds: c.vehicleIds, targetBranchId: c.targetBranchId });
        break;
      case 'refuel_failure': this.open('refuel', { vehicleId: c.vehicleId }); break;
      case 'report_schedule': this.open('report_setup', { drafts: c['drafts'], errors: c['errors'] }); break;
      case 'report_ready': case 'figures': this.open('figures', c); break;
      case 'answer': this.open('answer', c); break;
      case 'stations': this.open('stations', c); break;
      case 'customers': for (const x of (c['customers'] ?? []).filter((x: any) => x.story)) this.say(`${x.name}: ${x.story}`); break;
    }
  }
}
