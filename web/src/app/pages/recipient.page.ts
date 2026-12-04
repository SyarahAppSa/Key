import { Component, inject, signal, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Api, ApiError } from '../core/api';

const FREQ: Record<string, string> = { daily: 'اليومي', weekly: 'الأسبوعي', monthly: 'الشهري' };

/** صفحة المستلم: تأكيد استلام التقارير والموافقة عليها، أو إيقاف الاستلام — بلا عرض لبيانات الحساب */
@Component({
  selector: 'app-recipient',
  template: `
    <div class="card stack box" data-testid="recipient-page">
      <span class="chip violet" style="align-self:flex-start">تقارير مفتاح · سيارة آب</span>
      @if (mode() === 'stop') {
        @if (done()) { <h1>أوقفنا الاستلام</h1><p>ما راح يوصلك هذا التقرير بعد الآن.</p> }
        @else { <h1>إيقاف استلام التقرير</h1><p>تبي توقف استلام هذا التقرير؟</p><button class="btn" (click)="stop()">أوقف الاستلام</button> }
      } @else if (info(); as i) {
        @if (done()) { <h1>{{ done() === 'confirmed' ? 'تم التأكيد' : 'تم' }}</h1><p>{{ done() === 'confirmed' ? 'بيوصلك التقرير في موعده. وتقدر توقفه في أي وقت من رابط داخل الرسالة.' : 'ما راح يوصلك هذا التقرير.' }}</p> }
        @else {
          <h1>تأكيد استلام تقرير الوقود {{ freq[i.frequency] }}</h1>
          <p>أُضفت لاستلام تقرير الوقود {{ freq[i.frequency] }} من حساب شركتك في سيارة آب عبر {{ i.channel === 'whatsapp' ? 'واتساب' : 'البريد الإلكتروني' }}.
            التقرير يحتوي ملخص الصرف واللترات، والتفاصيل تُفتح داخل الحساب بعد الدخول.</p>
          <div class="row"><button class="btn" (click)="answer(true)">أوافق على الاستلام</button><button class="btn secondary" (click)="answer(false)">لا أرغب</button></div>
        }
      }
      @if (err()) { <p class="note err">{{ err() }}</p> }
    </div>`,
  styles: `.box { max-width: 520px; margin: 32px auto; } h1 { font-size: 1.3rem; margin: 0; }`,
})
export class RecipientPage implements OnInit {
  api = inject(Api); route = inject(ActivatedRoute);
  mode = signal<'confirm' | 'stop'>('confirm'); info = signal<any>(null); done = signal<string | null>(null); err = signal('');
  freq = FREQ;
  private token = '';
  async ngOnInit() {
    this.mode.set(this.route.snapshot.data['mode'] ?? 'confirm');
    this.token = this.route.snapshot.paramMap.get('token') ?? '';
    if (this.mode() === 'confirm') {
      try { this.info.set(await this.api.get(`/api/reports/confirm/${encodeURIComponent(this.token)}`)); } catch (e) { this.err.set((e as ApiError).message); }
    }
  }
  async answer(accept: boolean) { try { this.done.set((await this.api.post('/api/reports/confirm', { token: this.token, accept })).status); } catch (e) { this.err.set((e as ApiError).message); } }
  async stop() { try { await this.api.post('/api/reports/stop', { token: this.token }); this.done.set('stopped'); } catch (e) { this.err.set((e as ApiError).message); } }
}
