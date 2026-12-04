import { Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Api, AR } from '../core/api';

/** صفحة رابط الدعوة /i/:code — تسجّل الزيارة وتوجّه الشركة للتسجيل مع مفتاح */
@Component({
  selector: 'app-invite',
  imports: [RouterLink],
  template: `
    <section class="hero-ref">
      <div class="gift" aria-hidden="true">🎁</div>
      <h1>وصلتك دعوة لسيارة آب</h1>
      <p>أحد عملائنا يرشّح لكم سيارة آب لإدارة وقود أسطولكم. سجّل شركتك مع مفتاح من صور أوراقها، وأضف أول مركبة بحدها في دقائق.</p>
    </section>
    <section class="card stack">
      @if (state() === 'invalid') { <p class="note warn small" data-testid="invite-invalid">رابط الدعوة غير صحيح أو انتهى، وتقدر تسجّل عادي.</p> }
      @if (state() === 'self') { <p class="note info small">هذا رابط دعوة حسابك؛ شاركه مع شركات أخرى.</p> }
      <a class="btn block" routerLink="/register" data-testid="invite-start">سجّل شركتك الآن</a>
      <a class="btn secondary block" routerLink="/app">اسأل مفتاح عن الخدمة</a>
      <ul class="muted small"><li>تحتاج السجل التجاري وشهادة الضريبة والعنوان الوطني (PDF أو صورة).</li><li>إذا لشركتك حساب سابق، ندلّك عليه بدل فتح حساب جديد.</li></ul>
    </section>
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 12px; max-width: 560px; margin: 0 auto; }
    .hero-ref { border-radius: 22px; padding: 24px 18px; text-align: center; color: #fff; background: linear-gradient(120deg, #1f1a6b 0%, #4b2fd6 55%, #b42fd0 100%); }
    .hero-ref h1 { color: #fff; } .hero-ref p { margin: 0; opacity: .92; } .gift { font-size: 2rem; }
  `,
})
export class InvitePage implements OnInit {
  private api = inject(Api);
  private route = inject(ActivatedRoute);
  state = signal<'loading' | 'ok' | 'invalid' | 'self'>('loading');
  AR = AR;
  async ngOnInit() {
    const code = this.route.snapshot.paramMap.get('code') ?? '';
    try {
      const r = await this.api.post('/api/referral/visit', { code });
      this.state.set(!r.valid ? 'invalid' : r.self ? 'self' : 'ok');
    } catch { this.state.set('ok'); }
  }
}
