import { Component, inject, signal, OnInit, computed } from '@angular/core';
import { Api, AR, type Caps, type Me } from '../core/api';
import { Thread, type Msg } from '../chat/thread';
import { VehicleCard, ExcelVehiclesCard, DriversCard } from '../chat/fleet-cards';

type Mode = null | 'vehicle' | 'excel' | 'drivers';
const ROLE: Record<string, string> = { owner: 'مالك الحساب', admin: 'مدير', branch_manager: 'مدير فرع', viewer: 'اطلاع فقط' };

/** البوابة: عند دخول العميل القائم يُفتح «مفتاح» بصلاحياته الحالية مباشرة */
@Component({
  selector: 'app-portal',
  imports: [Thread, VehicleCard, ExcelVehiclesCard, DriversCard],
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
        <span class="spacer"></span><button class="btn ghost small" (click)="logout()">خروج</button>
      </div>
      <div class="layout">
        <section class="card stack fleet" aria-labelledby="fl-h">
          <h2 id="fl-h">الأسطول ({{ ar(ov()?.vehicles?.length ?? 0) }})</h2>
          <div class="scroll-x"><table class="t">
            <thead><tr><th>اللوحة</th><th>الفرع</th><th>الحالة</th><th>سياسة الوقود</th></tr></thead>
            <tbody>
              @for (v of ov()?.vehicles ?? []; track v.id) {
                <tr><td>{{ v.plateDisplay }}</td><td>{{ branchName(v.branchId) }}</td>
                  <td><span class="chip {{ v.status === 'active' ? 'ok' : 'warn' }}">{{ v.status === 'active' ? 'مفعّلة' : v.status === 'pending_policy' ? 'بانتظار السياسة' : v.status }}</span></td>
                  <td class="small">{{ policyText(v.policy) }}</td></tr>
              } @empty { <tr><td colspan="4" class="muted">لا توجد مركبات بعد.</td></tr> }
            </tbody>
          </table></div>
        </section>
        <section class="stack" aria-label="مفتاح">
          @if (!me()!.miftahAvailable) {
            <p class="note info">مفتاح غير مفعّل لهذا الحساب بعد.</p>
          } @else {
            <div class="row">
              <img src="brand/miftah-mark.svg" width="28" height="28" alt="" /><h2 style="margin:0">مفتاح</h2>
            </div>
            <mft-thread [messages]="msgs()" (said)="onText($event)" placeholder="مثال: أبي أضيف مركبات من ملف">
              @if (!u.canWrite) { <p class="note warn">صلاحيتك اطلاع فقط. تقدر تسأل عن الأسطول، والإضافة والتعديل تحتاج صلاحية تنفيذ.</p> }
              @else if (!mode() || finished()) {
                <div class="row">
                  <button class="btn secondary" (click)="open('vehicle')">أضف مركبة</button>
                  <button class="btn secondary" (click)="open('excel')">استورد مركبات من Excel</button>
                  <button class="btn secondary" (click)="open('drivers')">أضف سائقًا</button>
                </div>
              }
              @if (caps(); as c) {
                @if (mode() === 'vehicle') { <mft-vehicle [caps]="c" [branches]="writable()" (done)="done($event)" /> }
                @if (mode() === 'excel') { <mft-excel-vehicles [caps]="c" [branches]="writable()" (done)="done($event)" /> }
                @if (mode() === 'drivers') { <mft-drivers [vehicles]="ov()?.vehicles ?? []" (done)="done($event)" /> }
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
    .user:hover { border-color: var(--violet); }
    .head { margin-bottom: 12px; } .head h1 { margin: 0 0 4px; }
    .layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); gap: 16px; align-items: start; }
    @media (max-width: 860px) { .layout { grid-template-columns: 1fr; } .fleet { order: 2; } }
  `,
})
export class PortalPage implements OnInit {
  api = inject(Api);
  me = signal<Me | null>(null);
  ov = signal<any>(null);
  users = signal<any[]>([]);
  loading = signal(true);
  mode = signal<Mode>(null);
  finished = signal(false);
  open(m: Mode) { this.finished.set(false); this.mode.set(null); queueMicrotask(() => this.mode.set(m)); }
  msgs = signal<Msg[]>([]);
  role = ROLE; ar = AR;
  private seq = 0;
  caps = computed<Caps | null>(() => this.ov()?.capabilities ?? null);
  writable = computed(() => (this.ov()?.branches ?? []).filter((b: any) => b.canWrite));
  async ngOnInit() { await this.load(); }
  async load() {
    this.loading.set(true);
    try {
      this.me.set(await this.api.get('/api/me'));
      if (this.me()?.user) {
        this.ov.set(await this.api.get('/api/fleet/overview').catch(() => null));
        if (!this.msgs().length) this.say(`أهلًا ${this.me()!.user!.name.split(' ')[0]}. أقدر أضيف مركبات بسياسة وقودها، أستورد أسطولك من Excel، وأضيف السائقين وأربطهم — حسب صلاحياتك.`);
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
  async onText(t: string) {
    this.msgs.update((m) => [...m, { id: ++this.seq, from: 'user', text: t }]);
    const r = await this.api.post('/api/assist/interpret', { text: t });
    const canWrite = this.me()?.user?.canWrite;
    const need = () => this.say('هذا يحتاج صلاحية تنفيذ على الفرع، وصلاحيتك الحالية اطلاع فقط.', 'warn');
    switch (r.intent) {
      case 'add_vehicle': canWrite ? this.open('vehicle') : need(); break;
      case 'import_vehicles': canWrite ? this.open('excel') : need(); break;
      case 'add_driver': case 'import_drivers': canWrite ? this.open('drivers') : need(); break;
      case 'phase3': this.say('تعديل الحدود ونقل المركبات بين الفروع وتفسير تعذر التعبئة ضمن المرحلة الثالثة، وتُفعّل بعد اعتماد اختبارات المرحلتين الأولى والثانية.'); break;
      case 'policy': this.say('افتح «أضف مركبة» أو «استورد مركبات» واكتب السياسة في خانة الجملة الواحدة، وأعرضها لك قبل الحفظ.'); break;
      default: this.say('أقدر: أضيف مركبة، أستورد مركبات من Excel، أضيف سائقًا وأربطه بمركبة.');
    }
  }
}
