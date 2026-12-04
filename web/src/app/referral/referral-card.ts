import { Component, computed, input, signal } from '@angular/core';
import { AR } from '../core/api';

export type ReferralSummary = {
  enabled: boolean; percent: number; code: string; url: string; visits: number; started: number; signedUp: number; qualified: number;
  rewards: { available: number; applied: number }; currentDiscount: number; invites: { n: number; status: string; at: number }[];
};
const ST: Record<string, [string, string]> = {
  started: ['بدأت التسجيل', 'violet'], signed_up: ['سجّلت — بانتظار أول مركبة', 'warn'], qualified: ['اكتملت — خصمك جاهز', 'ok'], not_eligible: ['لها حساب سابق — لا تُحتسب', ''],
};

/** «ادعُ شركة واكسب» في الصفحة الأولى للعميل القائم: الرابط، المشاركة، الأرقام، وطريقة الاحتساب */
@Component({
  selector: 'mft-referral',
  template: `
    @if (r(); as r) {
      <section class="hero-ref" aria-labelledby="ref-h">
        <div class="gift" aria-hidden="true">🎁</div>
        <div class="kicker">ادعُ شركة واكسب</div>
        <h2 id="ref-h">خصم {{ AR(r.percent) }}٪ على اشتراكك<br />عن كل شركة تنضم من رابطك</h2>
        <p>كل شركة تسجّل من رابطك وتضيف أول مركبة، تعطيك خصم {{ AR(r.percent) }}٪ على شهر من اشتراكك.</p>
      </section>

      <section class="card stack share">
        <div class="link-row">
          <span class="link num" data-testid="ref-link">{{ display() }}</span>
          <button class="btn secondary small" (click)="copy()" data-testid="ref-copy">{{ copied() ? 'تم النسخ' : 'نسخ' }}</button>
        </div>
        <div class="share-btns">
          <a class="btn wa" [href]="waUrl()" target="_blank" rel="noopener" data-testid="ref-wa">واتساب</a>
          <button class="btn share-b" (click)="share()">مشاركة…</button>
        </div>
        <span class="sr-only" aria-live="polite">{{ copied() ? 'تم نسخ الرابط' : '' }}</span>
      </section>

      <div class="stats" data-testid="ref-stats">
        <div class="stat"><b>{{ AR(r.visits) }}</b><span>زيارات الرابط</span></div>
        <div class="stat"><b>{{ AR(r.signedUp) }}</b><span>سجّلوا</span></div>
        <div class="stat"><b>{{ AR(r.qualified) }}</b><span>أكملوا أول مركبة</span></div>
        <div class="stat cur" [class.on]="r.currentDiscount > 0"><b>{{ AR(r.currentDiscount) }}٪</b><span>خصمك الحالي</span></div>
      </div>

      <section class="card stack">
        <div class="row"><b>شهورك المخفّضة</b><span class="spacer"></span><span class="small muted">{{ AR(r.rewards.available) }} متاح · {{ AR(r.rewards.applied) }} مستخدم</span></div>
        @if (r.rewards.available) {
          <p class="note ok small" data-testid="ref-ready">خصم {{ AR(r.percent) }}٪ يُطبَّق تلقائيًا على فاتورة اشتراكك القادمة{{ r.rewards.available > 1 ? '، والباقي على الفواتير اللي بعدها (شهر لكل شركة)' : '' }}.</p>
        } @else {
          <p class="small muted">أول شركة تكمل تسجيلها من رابطك = خصم {{ AR(r.percent) }}٪ على فاتورتك القادمة.</p>
        }
        @if (r.invites.length) {
          <ul class="invites small" data-testid="ref-invites">
            @for (i of r.invites; track i.n) { <li><span>دعوة {{ AR(i.n) }}</span><span class="chip {{ ST[i.status]?.[1] }}">{{ ST[i.status]?.[0] ?? i.status }}</span></li> }
          </ul>
        }
      </section>

      <section class="card stack how">
        <h3>كيف يشتغل</h3>
        <ol>
          <li><span class="ic" aria-hidden="true">📤</span>شارك رابطك مع الشركات اللي عندها أسطول وتحتاج إدارة وقود.</li>
          <li><span class="ic" aria-hidden="true">📝</span>الشركة تسجّل من رابطك مع مفتاح، ويُفتح لها حساب جديد في سيارة آب.</li>
          <li><span class="ic" aria-hidden="true">🚚</span>أول ما تضيف أول مركبة، نحتسب الدعوة لك.</li>
          <li><span class="ic" aria-hidden="true">🏷️</span>تاخذ خصم {{ AR(r.percent) }}٪ على شهر من اشتراكك، وكل شركة إضافية = شهر مخفّض جديد.</li>
        </ol>
        <p class="small muted">لا تُحتسب الشركات اللي لها حساب سابق في سيارة آب. ما نعرض لك بيانات الشركات المدعوة، فقط حالة كل دعوة.</p>
      </section>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 12px; }
    .hero-ref { border-radius: 22px; padding: 22px 18px; text-align: center; color: #fff;
      background: linear-gradient(120deg, #1f1a6b 0%, #4b2fd6 55%, #b42fd0 100%); box-shadow: var(--shadow); }
    .hero-ref h2 { color: #fff; font-size: 1.45rem; margin: 6px 0 8px; }
    .hero-ref p { margin: 0; opacity: .92; font-size: .92rem; }
    .gift { font-size: 2rem; line-height: 1; } .kicker { opacity: .9; font-size: .9rem; }
    .link-row { display: flex; align-items: center; gap: 8px; border: 1px solid var(--line); border-radius: 12px; padding: 6px 6px 6px 12px; background: #fff; }
    .link { flex: 1; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
    .btn.small { min-height: 36px; padding: 6px 14px; }
    .share-btns { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .btn.wa { background: #128c4a; } .btn.wa:hover { background: #0e6f3a; }
    .btn.share-b { background: linear-gradient(90deg, #6d42ec, #b42fd0); } .btn.share-b:hover { background: #5530cf; }
    .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    @media (max-width: 520px) { .stats { grid-template-columns: repeat(2, 1fr); } }
    .stat { background: #fff; border: 1px solid var(--line); border-radius: 14px; padding: 12px 6px; text-align: center; display: flex; flex-direction: column; gap: 2px; }
    .stat b { font-size: 1.6rem; color: var(--ink); } .stat span { font-size: .82rem; color: var(--muted); }
    .stat.cur.on { background: var(--ok-soft); border-color: var(--ok); } .stat.cur.on b { color: var(--ok); }
    .invites { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
    .invites li { display: flex; justify-content: space-between; align-items: center; border-top: 1px solid var(--line); padding-top: 6px; }
    .how h3 { margin: 0; } .how ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
    .how li { display: flex; gap: 10px; align-items: center; } .ic { width: 36px; height: 36px; border-radius: 10px; background: var(--brand-soft); display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
  `,
})
export class ReferralCard {
  r = input<ReferralSummary | null>(null);
  copied = signal(false);
  ST = ST; AR = AR;
  display = computed(() => (this.r()?.url ?? '').replace(/^https?:\/\//, ''));
  private text = computed(() => `سجّل شركتك في سيارة آب مع مفتاح وجهّز أسطولك ووقوده من محادثة واحدة: ${this.r()?.url ?? ''}`);
  waUrl = computed(() => `https://wa.me/?text=${encodeURIComponent(this.text())}`);
  async copy() {
    try { await navigator.clipboard.writeText(this.r()!.url); } catch { /* المتصفح منع الوصول للحافظة */ }
    this.copied.set(true); setTimeout(() => this.copied.set(false), 2500);
  }
  async share() {
    const r = this.r()!;
    if ((navigator as any).share) { try { await (navigator as any).share({ title: 'سيارة آب', text: this.text(), url: r.url }); return; } catch { return; } }
    this.copy();
  }
}
