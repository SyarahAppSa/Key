import { Component, inject, signal, OnInit, OnDestroy, computed } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Api, ApiError, AR, type Caps, type DraftView } from '../core/api';
import { Thread, type Msg } from '../chat/thread';
import { streamInto } from '../chat/stream';
import { UploadCard, ReviewCard, OtpCard, ResumeCard } from '../chat/registration-cards';
import { VehicleCard, ExcelVehiclesCard, DriversCard, type BranchOpt } from '../chat/fleet-cards';
import { Progress } from './progress';
import { DocRequestCard, PhoneLinkCard, HandoffCard } from '../chat/extras-cards';
import { detectDocRequest } from '../chat/doc-intents';
import { STEP_HELP, FIELD_HELP, highlight } from '../chat/help';

const DOC_LABEL: Record<string, string> = { cr: 'السجل التجاري', vat: 'شهادة الضريبة', address: 'العنوان الوطني', authorization: 'خطاب التفويض' };

type Mode = null | 'vehicle' | 'excel' | 'drivers';

@Component({
  selector: 'app-miftah',
  imports: [RouterLink, Thread, UploadCard, ReviewCard, OtpCard, ResumeCard, VehicleCard, ExcelVehiclesCard, DriversCard, Progress, DocRequestCard, PhoneLinkCard, HandoffCard],
  template: `
    <div class="head row">
      <h1>سجّل مع مفتاح</h1>
      @if (v(); as d) { <span class="chip violet num" title="رقم الطلب — استخدمه للاستكمال من جهاز آخر أو مع الدعم">{{ d.ref }}</span> }
      <span class="spacer"></span>
      <button class="btn ghost small" (click)="classic()">المتابعة بالطريقة المعتادة</button>
      @if (v()) { <button class="btn ghost small" (click)="support()">الدعم</button> }
      @if (v(); as d) { @if (!d.account) { <button class="btn ghost small" (click)="handoffOpen.set(true)" data-testid="handoff-open">أكمل مع موظف</button> } }
    </div>
    @if (v(); as d) {
      <div class="steprow"><mft-progress [steps]="d.progress" [stage]="d.stage" [finished]="d.next === 'done'" />
        <button class="btn secondary small help" (click)="help()" data-testid="help-here">ساعدني هنا</button></div>
    }

    <mft-thread [messages]="msgs()" (said)="onText($event)">
      @if (resuming()) {
        <mft-resume (resumed)="resumed($event)" />
      } @else if (v(); as d) {
        @if (handoffOpen() && !d.account) { <mft-handoff [draftId]="d.id" (done)="handedOff($event)" (closed)="handoffOpen.set(false)" /> }
        @if (showUpload()) { <mft-upload [draft]="d" (updated)="setView($event)" (said)="say($event)" (askHolder)="askHolder($event)" (phone)="phoneOpen.set(true)" /> }
        @if (phoneOpen() && !d.account) { <mft-phone-link [draftId]="d.id" (changed)="refresh()" (closed)="phoneOpen.set(false)" (said)="say($event)" /> }
        @for (r of shownRequests(); track r.id) { <mft-doc-request [draftId]="d.id" [req]="r" (revoked)="revoked($event)" /> }
        @if (showReview()) { <mft-review [draft]="d" (updated)="setView($event)" (confirmed)="onChallenge($event)" /> }
        @if (d.next === 'verify_phone' && !editing()) {
          <mft-otp [draft]="d" [challenge]="challenge()" (verified)="verified($event)" (changeNumber)="editing.set(true)" (newChallenge)="onChallenge($event)" />
        }
        @if (d.next === 'verify_email') {
          <mft-otp [draft]="d" channel="email" [challenge]="emailChallenge()" (verified)="emailVerified($event)" (changeNumber)="editing.set(true)" (newChallenge)="onEmailChallenge($event)" />
        }
        @if (d.next === 'submit' || d.next === 'submitting') {
          <div class="card row"><span class="spinner"></span> نفتح حسابك عبر خدمة التسجيل…
            @if (submitErr()) { <p class="note err">{{ submitErr() }}</p><button class="btn" (click)="submit()">أعد المحاولة</button> }
          </div>
        }
        @if (d.next === 'pending_review') {
          <div class="card stack">
            <h3>طلبك قيد المراجعة</h3>
            <p>رقم الطلب: <b class="num">{{ d.account?.requestRef }}</b></p>
            <p>الخطوة التالية: {{ d.account?.nextStep ?? 'مراجعة الطلب من فريق التحقق' }}</p>
            <p class="muted small">نرسل لك إشعارًا عند التفعيل، وبعدها تقدر تضيف مركباتك من هنا.</p>
          </div>
        }
        @if (d.next === 'existing_account') {
          <div class="card stack">
            <h3>لهذه المنشأة حساب أو طلب قائم</h3>
            <p class="muted">لحماية الحساب لا نعرض تفاصيله هنا. اختر المسار المناسب:</p>
            <div class="row">
              <a class="btn" routerLink="/portal">تسجيل الدخول</a>
              <a class="btn secondary" routerLink="/portal" [queryParams]="{ recover: 1 }">استرجاع الوصول</a>
              <button class="btn secondary" (click)="support()">مراجعة الدعم</button>
            </div>
            <p class="small muted">مرجع الطلب للدعم: <span class="num">{{ d.account?.requestRef }}</span></p>
          </div>
        }
        @if (caps(); as c) {
          @if (d.next === 'first_vehicle' || mode() === 'vehicle') {
            <mft-vehicle [caps]="c" [branches]="branches()" [draftId]="d.id" [first]="d.next === 'first_vehicle'" (done)="vehicleDone($event)" />
          }
          @if (mode() === 'excel') { <mft-excel-vehicles [caps]="c" [branches]="branches()" (done)="batchDone($event)" /> }
          @if (mode() === 'drivers') { <mft-drivers [vehicles]="vehicles()" (done)="batchDone($event)" /> }
          @if (d.next === 'done' && (!mode() || finished())) {
            <div class="card stack">
              <h3>وش الخطوة الجاية؟</h3>
              <div class="row">
                <button class="btn" (click)="open('excel')">استورد أسطولك من Excel</button>
                <button class="btn secondary" (click)="open('vehicle')">أضف مركبة</button>
                <button class="btn secondary" (click)="open('drivers')">أضف سائقًا</button>
                <a class="btn ghost" routerLink="/portal">افتح البوابة</a>
              </div>
            </div>
          }
        }
      }
    </mft-thread>
  `,
  styles: `.head { margin-bottom: 8px; } .head h1 { margin: 0; } .steprow { display: flex; align-items: flex-start; gap: 8px; flex-wrap: wrap; } .steprow mft-progress { flex: 1; } .help { flex: none; }`,
})
export class MiftahPage implements OnInit, OnDestroy {
  api = inject(Api);
  router = inject(Router);
  route = inject(ActivatedRoute);
  v = signal<DraftView | null>(null);
  msgs = signal<Msg[]>([]);
  challenge = signal<any>(null);
  emailChallenge = signal<any>(null);
  editing = signal(false);
  resuming = signal(false);
  submitErr = signal('');
  caps = signal<Caps | null>(null);
  branches = signal<BranchOpt[]>([]);
  vehicles = signal<any[]>([]);
  mode = signal<Mode>(null);
  finished = signal(false);
  handoffOpen = signal(false);
  phoneOpen = signal(false);
  /** روابط «اطلب الورقة من صاحبها» المنشأة في هذه الجلسة (الرابط نفسه لا يُعاد من الخادم بعد إنشائه) */
  shownRequests = signal<any[]>([]);
  private reqTimer: any;
  private seq = 0;
  ngOnDestroy() { clearInterval(this.reqTimer); }
  showUpload = computed(() => { const d = this.v(); return !!d && !d.account && ['upload', 'processing', 'review'].includes(d.next) && !this.editing(); });
  showReview = computed(() => { const d = this.v(); return !!d && !d.account && (d.next === 'review' || this.editing()); });

  async ngOnInit() {
    const c = await this.api.loadConfig();
    if (this.route.snapshot.queryParamMap.get('resume')) {
      this.resuming.set(true);
      this.say('أدخل رقم طلبك والجوال المسجّل فيه، وأرسل لك رمزًا للتحقق من أن الطلب لك.');
      return;
    }
    const fresh = !!this.route.snapshot.queryParamMap.get('new');
    const cur = fresh ? null : ((await this.api.get('/api/drafts/current')).draft as DraftView | null);
    if (fresh) this.router.navigate([], { queryParams: {}, replaceUrl: true });
    if (cur) {
      this.say(`رجعت! طلبك ${cur.ref} محفوظ، نكمل من آخر خطوة.`); this.setView(cur, true); this.watchRequests();
      if (this.route.snapshot.queryParamMap.get('help') === 'handoff' && !cur.account) this.handoffOpen.set(true);
      return;
    }
    if (!c?.miftahAvailable) { this.router.navigate(['/register']); return; }
    this.say('أهلًا، أنا مفتاح. ارفع سجل شركتك والعنوان الوطني وشهادة الضريبة، وأنا أقرأها وأعبّي الطلب.');
    this.setView(await this.api.post('/api/drafts'), true);
  }

  say(text: string, tone?: Msg['tone']) { this.msgs.update((m) => [...m, { id: ++this.seq, from: 'miftah', text, tone }]); }
  private user(text: string) { this.msgs.update((m) => [...m, { id: ++this.seq, from: 'user', text }]); }

  setView(nv: DraftView, initial = false) {
    const prev = this.v();
    this.v.set(nv);
    if (prev && prev.fields['phone'].value !== nv.fields['phone'].value && nv.next === 'review') this.editing.set(false);
    if (!initial && prev?.next === nv.next) return;
    switch (nv.next) {
      case 'review': {
        const read = (['companyName', 'crNumber', 'vatNumber'] as const).filter((k) => nv.fields[k].source && nv.fields[k].status === 'ok').map((k) => nv.fields[k].label);
        const left = nv.blocking.map((b) => b.label);
        if (!prev || prev.next !== 'review') this.say(read.length ? `قرأت ${read.join(' و')}. ${left.length ? 'باقي تأكيد ' + left.slice(0, 4).join('، ') + (left.length > 4 ? ' وغيرها' : '') : 'راجع البيانات وأكّدها'}.` : 'راجع البيانات وأكمل الناقص.');
        break;
      }
      case 'verify_phone': if (initial && !this.challenge()) this.say('باقي التحقق من جوالك. اضغط «أعد إرسال الرمز» ليصلك رمز جديد.'); break;
      case 'verify_email': if (!this.emailChallenge()) this.sendEmail(); break;
      case 'submit': this.submit(); break;
      case 'first_vehicle': this.say(`تم إنشاء حسابك (${nv.account?.accountId}). تبي تضيف أول مركبة؟`, 'ok'); this.loadFleet(); break;
      case 'pending_review': this.say(`استلمنا طلبك ${nv.account?.requestRef} وهو قيد المراجعة.`, 'warn'); break;
      case 'existing_account': this.say('يبدو أن لهذه المنشأة حسابًا أو طلبًا قائمًا لدى سيارة آب.', 'warn'); break;
      case 'done': this.loadFleet(); if (initial) this.say('حسابك جاهز وأول مركبة محفوظة. تقدر تكمل أسطولك من هنا.'); break;
    }
  }
  onChallenge(c: any) {
    c = { ...c, sentTo: String(c.sentTo).replace(/^\+966/, '0') };
    this.challenge.set(c); this.editing.set(false);
    this.say(`أرسلنا الرمز إلى جوالك المنتهي بـ ${c.sentTo.slice(-2)}. أدخله في خانة التحقق.`);
  }
  async sendEmail() {
    const d = this.v(); if (!d) return;
    try { this.onEmailChallenge(await this.api.post(`/api/drafts/${d.id}/verification/send`, { channel: 'email' })); }
    catch (e) { this.say((e as ApiError).message, 'err'); }
  }
  onEmailChallenge(c: any) { this.emailChallenge.set(c); this.say(`سياسة التسجيل تتطلب تأكيد البريد. أرسلنا رمزًا إلى ${c.sentTo}.`); }
  emailVerified(d: DraftView) { this.say('تم التحقق من بريدك.', 'ok'); this.setView(d); }
  verified(d: DraftView) { this.say('تم التحقق من جوالك.', 'ok'); this.setView(d); }
  async submit() {
    const d = this.v(); if (!d) return;
    this.submitErr.set('');
    try { const r = await this.api.post(`/api/drafts/${d.id}/submit`); this.setView(r.draft); }
    catch (e) { this.submitErr.set((e as ApiError).message); }
  }
  async loadFleet() {
    try {
      const o = await this.api.get('/api/fleet/overview');
      this.caps.set(o.capabilities); this.branches.set(o.branches); this.vehicles.set(o.vehicles);
    } catch {}
  }
  vehicleDone(b: any) {
    const r = b.rows[0];
    if (r?.status === 'saved') this.say(`حُفظت المركبة ${r.plateDisplay} وحالتها في النظام «${r.result.vehicleStatus === 'active' ? 'مفعّلة' : r.result.vehicleStatus}» بسياسة ${r.policyText}.`, 'ok');
    this.mode.set(null);
    this.refresh();
  }
  batchDone(b: any) {
    this.finished.set(true);
    this.loadFleet();
    if (b.counts.saved) this.say(b.kind === 'vehicles' ? `تم حفظ ${AR(b.counts.saved)} مركبة في حسابك.` : `تمت إضافة ${AR(b.counts.saved)} سائق وربطهم.`, 'ok');
  }
  async refresh() { const d = this.v(); if (d) this.setView(await this.api.get(`/api/drafts/${d.id}`)); }
  open(m: Mode) { this.finished.set(false); this.mode.set(null); queueMicrotask(() => this.mode.set(m)); }
  async resumed(id: string) { this.resuming.set(false); this.router.navigate([], { queryParams: {} }); this.say('تحققنا من ملكيتك للطلب.', 'ok'); this.setView(await this.api.get(`/api/drafts/${id}`), true); }
  async classic() { const d = this.v(); if (d) await this.api.post(`/api/drafts/${d.id}/classic`).catch(() => null); this.router.navigate(['/register/classic']); }
  async support() { const d = this.v(); if (!d) return; const r = await this.api.post(`/api/drafts/${d.id}/support`); this.say(r.message); }

  /* ---------- اطلب الورقة من صاحبها ---------- */
  async askHolder(kind: string) {
    const d = this.v(); if (!d) return;
    try {
      const r = await this.api.post(`/api/drafts/${d.id}/doc-requests`, { kind });
      this.shownRequests.update((l) => [{ ...r, status: 'pending' }, ...l.filter((x) => x.kind !== kind)]);
      this.say(`جهزت رابط يرفع فيه صاحب ${r.kindLabel} الورقة بس، بدون ما يشوف شي من طلبك. أرسله له من البطاقة، وأعلمك أول ما توصل.`);
      this.watchRequests();
    } catch (e) { this.say((e as ApiError).message, 'err'); }
  }
  revoked(id: string) { this.shownRequests.update((l) => l.map((x) => (x.id === id ? { ...x, status: 'revoked' } : x))); this.say('ألغيت الرابط، وما عاد يفتح.'); }
  /** متابعة الروابط: أول ما تصل الورقة نبلغ العميل ونحدّث الطلب */
  watchRequests() {
    clearInterval(this.reqTimer);
    const tick = async () => {
      const d = this.v(); if (!d || d.account) { clearInterval(this.reqTimer); return; }
      try {
        const list: any[] = await this.api.get(`/api/drafts/${d.id}/doc-requests?notify=1`);
        let arrived = false;
        for (const r of list) if (r.notify) { arrived = true; this.say(`وصلت ${r.kindLabel}، وتقدر تكمل من هنا.`, 'ok'); }
        this.shownRequests.update((l) => l.map((x) => ({ ...x, status: list.find((y) => y.id === x.id)?.status ?? x.status })));
        if (arrived) await this.refresh();
        if (!list.some((r) => r.status === 'pending')) clearInterval(this.reqTimer);
      } catch {}
    };
    tick();
    this.reqTimer = setInterval(tick, 3000);
  }
  /* ---------- ساعدني هنا ---------- */
  help() {
    const d = this.v(); if (!d) return;
    if (this.showReview()) {
      const b = d.blocking[0];
      if (b) { this.say(`${b.label}: ${FIELD_HELP[b.key] ?? 'أكمل هذا الحقل.'}`); highlight(`#f-${b.key}`); return; }
      if (!d.authorization.satisfied) { this.say('نحتاج نتأكد إن الممثل مدير في السجل التجاري، أو ترفق خطاب تفويض باسمه.'); highlight('.auth'); return; }
      this.say('البيانات مكتملة؛ راجعها واضغط زر التأكيد، ونرسل لك رمز التحقق.'); highlight('[data-testid="confirm-review"]'); return;
    }
    if (d.documents.some((x) => !x.replaced && x.status === 'pending_read')) { this.say(PENDING_READ); return; }
    if (d.next === 'upload' || d.next === 'processing') {
      const have = new Set(d.documents.filter((x) => !x.replaced && (x.status === 'read' || x.status === 'needs_review')).map((x) => x.kind));
      const miss = ['cr', 'vat', 'address'].filter((k) => !have.has(k));
      if (have.size && miss.length) { this.say(`باقي ${DOC_LABEL[miss[0]]}: ارفعه أو صوّره، وإذا الورقة عند غيرك اطلبها من صاحبها برابط.`); highlight(`[data-testid="ask-${miss[0]}"]`) || highlight('[data-help="upload-start"]'); return; }
    }
    const tip = STEP_HELP[d.next];
    if (tip) { this.say(tip.text); highlight(tip.target); }
  }
  handedOff(ref: string) { this.handoffOpen.set(false); this.say(`وصل ملخص حالتك للموظف (مرجع ${ref}). بيكمل معك من نفس الخطوة، وما شاركنا محتوى مستنداتك.`, 'ok'); }

  async onText(t: string) {
    this.user(t);
    const d = this.v();
    // «الشهادة عند المحاسب»: رابط رفع لمستند واحد بدل إرسال الرسالة للمساعد
    const ask = d && !d.account ? detectDocRequest(t) : null;
    if (ask && d) {
      const have = new Set(d.documents.filter((x) => !x.replaced && (x.status === 'read' || x.status === 'needs_review')).map((x) => x.kind));
      const kind = ask.kind ?? ['cr', 'vat', 'address'].find((k) => !have.has(k));
      if (kind) { await this.askHolder(kind); return; }
      this.say('وش الورقة اللي عند غيرك؟ اكتب مثلًا «شهادة الضريبة عند المحاسب».'); return;
    }
    const r = await streamInto(this.api, this.msgs, () => ++this.seq, t, d?.next ?? 'register');
    if (!r) return;
    const hasAccount = d?.account?.outcome === 'created' && d.account.accountStatus === 'active';
    const c = r.card;
    if (c.card === 'open') {
      switch (c.target) {
        case 'status': this.say(this.status()); break;
        case 'vehicle': hasAccount ? this.open('vehicle') : this.say('نضيف المركبات بعد تفعيل الحساب. ' + this.status()); break;
        case 'excel': hasAccount ? this.open('excel') : this.say('استيراد الأسطول يتاح بعد تفعيل الحساب.'); break;
        case 'drivers': hasAccount ? this.open('drivers') : this.say('إضافة السائقين تتاح بعد تفعيل الحساب.'); break;
        case 'classic': this.classic(); break;
        case 'support': this.support(); break;
        case 'help': this.say('أقدر أساعدك في: رفع أوراق الشركة ومراجعتها، فتح الحساب، إضافة مركبة وسياسة وقودها، استيراد الأسطول من Excel، وإضافة السائقين. اسألني «كم باقي من التسجيل؟» لأعرض حالتك.'); break;
      }
    } else if (c.card === 'change_limits' || c.card === 'move_vehicles' || c.card === 'refuel_failure') {
      this.say(hasAccount ? 'تعديل الحدود ونقل المركبات وتفسير تعذر التعبئة متاحة في البوابة بصلاحياتك الحالية.' : 'هذا يتاح بعد فتح الحساب. ' + this.status());
    } else if (c.card === 'policy') {
      this.say(hasAccount ? 'افتح بطاقة المركبة وأعبّي لك السياسة، وتراجعها قبل الحفظ.' : 'نحدد سياسة الوقود بعد فتح الحساب مع أول مركبة.');
      if (hasAccount) this.open('vehicle');
    }
  }
  status() {
    const d = this.v(); if (!d) return 'ما عندك طلب محفوظ بعد.';
    const map: Record<string, string> = {
      upload: 'باقي رفع مستندات الشركة.', processing: d.documents.some((x) => !x.replaced && x.status === 'pending_read') ? PENDING_READ : 'نقرأ مستنداتك الآن.',
      review: `باقي مراجعة البيانات${d.blocking.length ? ': ' + d.blocking.map((b) => b.label).join('، ') : ' وتأكيدها'}${d.authorization.satisfied ? '' : '، وإثبات التفويض'}.`,
      verify_phone: 'باقي إدخال رمز التحقق المرسل لجوالك.', submit: 'نفتح حسابك الآن.', submitting: 'نفتح حسابك الآن.',
      first_vehicle: 'حسابك مفعّل. باقي إضافة أول مركبة.', pending_review: `طلبك قيد المراجعة. ${d.account?.nextStep ?? ''}`,
      existing_account: 'وجّهناك لمسار الحساب القائم.', done: 'اكتمل التسجيل وأول مركبة.',
    };
    const docs = d.documents.filter((x) => !x.replaced && x.status === 'needs_review').map((x) => x.name);
    return `طلبك ${d.ref}: ${map[d.next] ?? ''}${docs.length ? ` المستندات التي تحتاج إعادة رفع: ${docs.join('، ')}.` : ''} للمساعدة اطلب «الدعم» واذكر رقم الطلب.`;
  }
}
export { AR };

const PENDING_READ = 'مستنداتك محفوظة، وقراءتها متوقفة مؤقتًا من عندنا. نكملها تلقائيًا أول ما ترجع، وتلقى طلبك في نفس الخطوة. لا تحتاج تعيد الرفع.';
