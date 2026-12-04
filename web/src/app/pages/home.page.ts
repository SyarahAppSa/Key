import { Component, OnInit, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, AR } from '../core/api';
import { Thread, type Msg } from '../chat/thread';
import { streamInto } from '../chat/stream';
import { AnswerCard, ReportsManager, StationsCard } from '../chat/report-cards';
import { Progress } from './progress';
import { ReferralCard } from '../referral/referral-card';

const DOC: Record<string, string> = { cr: 'السجل التجاري', vat: 'الشهادة الضريبية', address: 'العنوان الوطني', authorization: 'خطاب التفويض', unknown: 'مستند', bundle: 'ملف مجمّع' };
const DOC_ST: Record<string, [string, string]> = { read: ['مقروء', 'ok'], needs_review: ['يحتاج مراجعة', 'warn'], rejected: ['مرفوض', 'err'], pending_read: ['محفوظ — بانتظار القراءة', 'violet'], processing: ['قيد القراءة', 'violet'], uploaded: ['تم الرفع', 'violet'] };
const ROLE: Record<string, string> = { owner: 'مالك الحساب', admin: 'مدير', branch_manager: 'مدير فرع', viewer: 'اطلاع فقط' };

/**
 * الصفحة الأولى للعميل (للجوال أولًا): «اسأل مفتاح» أول ما يظهر، ثم الإجراءات حسب حالة الحساب،
 * ثم «طلباتي» بحالة كل طلب وسبب توقفه وخطوته التالية، ثم «تقاريري» للعميل القائم.
 */
@Component({
  selector: 'app-home',
  imports: [Thread, RouterLink, AnswerCard, StationsCard, ReportsManager, Progress, ReferralCard],
  template: `
    @if (h(); as h) {
      @if (h.maintenance.on) { <div class="note warn maint" role="status" data-testid="maintenance">{{ h.maintenance.message }}</div> }
      <section class="ask hero-band" aria-labelledby="ask-h">
        <div class="row"><img src="brand/miftah-mark.svg" width="30" height="30" alt="" /><h1 id="ask-h">اسأل مفتاح</h1></div>
        <p>{{ h.user ? 'أهلًا ' + first(h.user.name) + '. اسأل عن أسطولك وحدودك وتقاريرك، أو اطلب إجراء.' : 'اسأل عن التسجيل وطلبك والمحطات والتغطية، وأجاوبك من الأنظمة مباشرة.' }}</p>
      </section>
      <section class="card chat" aria-label="محادثة مفتاح">
        <mft-thread [messages]="msgs()" (said)="ask($event)" [placeholder]="h.user ? 'مثال: كم صرفنا هذا الأسبوع في فرع جدة؟' : 'مثال: وين وصل طلبي؟'">
          <div class="row chips">
            @for (s of suggestions(); track s) { <button class="choice" (click)="ask(s)">{{ s }}</button> }
          </div>
          @if (card(); as c) {
            @if (c.card === 'answer') { <mft-answer [title]="c.title" [action]="c.action" (act)="act($event)" /> }
            @if (c.card === 'stations') { <mft-stations [fuel]="c.fuel ?? null" [initialResults]="c.results ?? []" [updatedAt]="c.updatedAt ?? 0" /> }
          }
        </mft-thread>
      </section>

      <section class="stack" aria-labelledby="act-h">
        <h2 id="act-h" class="sr-only">الإجراءات</h2>
        <div class="actions" data-testid="actions">
          @for (a of h.actions; track a.id) { <button class="btn {{ $first ? '' : 'secondary' }}" [attr.data-action]="a.id" (click)="act(a.id)">{{ a.label }}</button> }
        </div>
        @if (!h.features.registration && h.mode === 'new') { <p class="note info small">التسجيل الجديد متوقف مؤقتًا. الطلبات السابقة تكمل كالمعتاد.</p> }
      </section>

      @if (h.account; as a) {
        <section class="card acct" data-testid="account">
          <div class="row"><b>{{ a.name }}</b><span class="chip">{{ ROLE[a.role] ?? a.role }}</span><span class="chip {{ a.status === 'active' ? 'ok' : 'warn' }}">{{ a.status === 'active' ? 'الحساب مفعّل' : a.status === 'suspended' ? 'الحساب متوقف' : 'قيد المراجعة' }}</span></div>
          <div class="small muted">{{ AR(a.vehicles) }} مركبة · {{ a.branches.join('، ') }}</div>
        </section>
      }

      <section class="stack" aria-labelledby="req-h" data-testid="my-requests">
        <h2 id="req-h">طلباتي</h2>
        @if (h.draft; as d) {
          <article class="card stack req" [attr.data-ref]="d.ref">
            <div class="row"><b>طلب تسجيل</b><span class="num">{{ d.ref }}</span><span class="spacer"></span>
              <span class="chip {{ d.next === 'done' ? 'ok' : d.reason ? 'warn' : 'violet' }}">{{ d.next === 'done' ? 'مكتمل' : d.step }}</span></div>
            <mft-progress [steps]="d.progress" [stage]="d.stage" />
            @if (d.reason) { <div class="note warn small" data-testid="reason"><b>سبب التوقف:</b> {{ d.reason }}</div> }
            @if (d.nextAction) { <div class="small" data-testid="next"><b>الخطوة التالية:</b> {{ d.nextAction }}</div> }
            @if (d.account?.accountId) { <div class="small">رقم الحساب في سيارة آب: <b class="num">{{ d.account.accountId }}</b></div> }
            @if (d.documents.length) {
              <ul class="docs small">@for (x of d.documents; track $index) { <li>{{ DOC[x.kind] ?? 'مستند' }} <span class="chip {{ DOC_ST[x.status]?.[1] }}">{{ DOC_ST[x.status]?.[0] ?? x.status }}</span></li> }</ul>
            }
            @if (d.staff) { <div class="note info small" data-testid="staff">يتابع طلبك {{ d.staff.firstName }} من فريق الدعم. تقدر تكمل بنفسك من نفس الخطوة في أي وقت.</div> }
            @else if (d.handoff?.status === 'open') { <div class="note info small">وصل طلبك للموظف (مرجع <span class="num">{{ d.handoff.ref }}</span>)، وبيتواصل معك.</div> }
            @if (d.next !== 'done') {
              <div class="row"><a class="btn" routerLink="/miftah" data-testid="continue">كمل من نفس الخطوة</a>
                @if (!d.handoff || d.handoff.status !== 'open') { <a class="btn ghost" routerLink="/miftah" [queryParams]="{ help: 'handoff' }">أكمل مع موظف</a> }</div>
            }
          </article>
        } @else {
          <p class="muted small">ما عندك طلبات مفتوحة على هذا الجهاز. @if (!h.user) { عندك رقم طلب من جهاز آخر؟ <a routerLink="/miftah" [queryParams]="{ resume: 1 }">استرجعه</a> }</p>
        }
      </section>

      @if (h.referral) {
        <section class="stack" aria-labelledby="inv-h" data-testid="referral" id="referral">
          <h2 id="inv-h">ادعُ شركة واكسب</h2>
          <mft-referral [r]="h.referral" />
        </section>
      }

      @if (h.user) {
        <section class="stack" aria-labelledby="rep-h" data-testid="my-reports">
          <h2 id="rep-h">تقاريري</h2>
          @if (!h.features.reports) { <p class="note info small">إرسال التقارير متوقف مؤقتًا؛ تقاريرك تُجهز في موعدها وتصلك أول ما يعود.</p> }
          @if (branches(); as b) { <mft-reports [branches]="b" /> }
        </section>
      }
    } @else { <div class="row"><span class="spinner"></span> تحميل…</div> }
  `,
  styles: `
    :host { display: block; max-width: 720px; margin: 0 auto; }
    .maint { margin-bottom: 10px; font-weight: 500; }
    .ask { padding-bottom: 36px; } .ask h1 { margin: 0; } .ask p { margin: 6px 0 0; }
    .chat { margin-top: -26px; position: relative; z-index: 2; margin-inline: 8px; }
    .chips { margin-top: 4px; } .chips .choice { font-size: .88rem; min-height: 36px; }
    .actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin: 14px 0; }
    .actions .btn { min-height: 48px; }
    section + section { margin-top: 14px; } h2 { margin-top: 6px; }
    .req { gap: 8px; } .docs { margin: 0; padding-inline-start: 18px; display: flex; flex-direction: column; gap: 4px; }
    .acct { padding: 12px; }
  `,
})
export class HomePage implements OnInit {
  api = inject(Api);
  router = inject(Router);
  h = signal<any>(null);
  msgs = signal<Msg[]>([]);
  card = signal<any>(null);
  branches = signal<any[] | null>(null);
  suggestions = signal<string[]>([]);
  DOC = DOC; DOC_ST = DOC_ST; ROLE = ROLE; AR = AR;
  private seq = 0;
  first = (n: string) => n.split(' ')[0];
  async ngOnInit() {
    const h = await this.api.get('/api/customer/home');
    this.h.set(h);
    if (h.user) this.api.get('/api/me').then((m) => this.branches.set(m.user?.branches ?? [])).catch(() => this.branches.set([]));
    // حالة الطلب والخطوة التالية تظهر داخل المحادثة نفسها
    const d = h.draft;
    if (d && d.next !== 'done') {
      this.say(`طلبك ${d.ref} واقف عند «${d.step}».${d.reason ? ' ' + d.reason.replace(/[.،]?$/, '.') : ''}${d.nextAction ? ' الخطوة التالية: ' + d.nextAction + '.' : ''}${d.staff ? ` ويتابعه ${d.staff.firstName} من الدعم.` : ''}`, d.reason ? 'warn' : undefined);
    } else if (h.user) this.say('اسألني عن أسطولك، حدود الوقود، ليش مركبة ما عبّت، أو اطلب تقريرًا يوصلك بالواتساب أو الإيميل.');
    else this.say('حيّاك. أقدر أسجّل شركتك من صور أوراقها، وأجاوبك عن المحطات والتغطية وعملائنا.');
    this.suggestions.set(h.user ? ['كم صرفنا هذا الأسبوع؟', 'ليش مركبة ما عبّت؟', 'كم رصيد المحفظة؟', 'وين أقرب محطة ديزل؟'] : d && d.next !== 'done' ? ['وين وصل طلبي؟', 'وش باقي علي؟', 'كم محطة في جدة؟'] : ['كيف أسجل شركتي؟', 'كم محطة في الرياض؟', 'مين عملاءكم؟']);
  }
  say(text: string, tone?: Msg['tone']) { this.msgs.update((m) => [...m, { id: ++this.seq, from: 'miftah', text, tone }]); }
  async ask(t: string) {
    const h = this.h();
    // العميل القائم: الأسئلة التي تفتح إجراءً تُكمل في البوابة بصلاحياته
    this.msgs.update((m) => [...m, { id: ++this.seq, from: 'user', text: t }]);
    this.card.set(null);
    const r = await streamInto(this.api, this.msgs, () => ++this.seq, t, h?.user ? 'portal' : h?.draft ? 'review' : 'start');
    if (!r) return;
    const c: any = r.card;
    if (c.card === 'answer' || c.card === 'stations') this.card.set(c);
    else if (c.card === 'customers') for (const x of (c.customers ?? []).filter((x: any) => x.story)) this.say(`${x.name}: ${x.story}`);
    else if (c.card === 'registration_status') { /* الرد نفسه يحمل الحالة */ }
    else if (h?.user && ['open', 'policy', 'change_limits', 'move_vehicles', 'refuel_failure', 'report_schedule', 'report_ready', 'figures'].includes(c.card)) {
      this.say('أكمل لك في البوابة بصلاحياتك…');
      this.router.navigate(['/portal'], { queryParams: { ask: t } });
    }
  }
  act(id: string) {
    const go = (path: string, q?: any) => this.router.navigate([path], { queryParams: q });
    switch (id) {
      case 'register': return go('/register');
      case 'resume': return go('/miftah', { resume: 1 });
      case 'continue': return go('/miftah');
      case 'handoff': return go('/miftah', { help: 'handoff' });
      case 'add_vehicle': case 'vehicle': return go('/portal', { open: 'vehicle' });
      case 'add_driver': case 'drivers': return go('/portal', { open: 'drivers' });
      case 'limits': return go('/portal', { open: 'limits' });
      case 'report': return document.querySelector('[data-testid="my-reports"]')?.scrollIntoView({ behavior: 'smooth' });
      case 'schedule': return go('/portal', { ask: 'جدول لي تقرير أسبوعي' });
      case 'stations': return this.ask('وين أقرب محطة؟');
      case 'customers': return this.ask('مين عملاءكم؟');
      case 'account': return this.ask('كم رصيد المحفظة؟');
      case 'invite': return document.getElementById('referral')?.scrollIntoView({ behavior: 'smooth' });
      default: return go('/portal', { open: id });
    }
  }
}
