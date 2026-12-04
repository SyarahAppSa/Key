import { Component, inject, signal, OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Api, ApiError } from '../core/api';

/** صفحة تسجيل الشركات (محاكاة للصفحة الحالية) مع مدخل «سجّل مع مفتاح» خلف مفتاح التفعيل */
@Component({
  selector: 'app-register',
  imports: [RouterLink, FormsModule],
  template: `
    <section class="hero hero-band">
      <div class="stack">
        <span class="chip on-dark">تسجيل الشركات · سيارة آب</span>
        <h1>جهّز حساب شركتك وأسطولك</h1>
        <p class="muted">أرسل أوراق شركتك، وجهّز حسابك وأسطولك من محادثة واحدة.</p>
      </div>
    </section>
    <div class="grid2">
      @if (available()) {
        <section class="card stack miftah">
          <div class="row"><img src="brand/miftah-mark.svg" width="40" height="40" alt="" /><h2>سجّل مع مفتاح</h2></div>
          <p>ارفع السجل التجاري وشهادة الضريبة والعنوان الوطني، ومفتاح يقرأها ويعبّي الطلب. تراجع، تتحقق من جوالك، ويُفتح حسابك ثم تضيف أول مركبة.</p>
          <ul class="muted small"><li>PDF أو JPG أو PNG</li><li>تقدر تكمل لاحقًا من جوالك برقم الطلب</li></ul>
          <button class="btn block" (click)="start()" [disabled]="busy()">سجّل مع مفتاح</button>
          @if (hasDraft()) { <button class="btn secondary block" (click)="router.navigate(['/miftah'])">أكمل طلبك المحفوظ</button> }
          <a class="small" routerLink="/miftah" [queryParams]="{ resume: 1 }">عندك رقم طلب من جهاز آخر؟</a>
        </section>
      }
      <section class="card stack">
        <h2>التسجيل المعتاد</h2>
        <p class="muted">نموذج التسجيل الحالي بإدخال البيانات يدويًا.</p>
        <a class="btn secondary block" routerLink="/register/classic">المتابعة بالطريقة المعتادة</a>
        <a class="small" routerLink="/portal">لديك حساب؟ ادخل البوابة</a>
      </section>
    </div>
    @if (!available() && api.config()?.demoMode) {
      <section class="card stack pilot">
        <h3>تجربة مفتاح لمجموعة محددة</h3>
        <p class="muted small">الميزة مفعّلة الآن للمجموعة التجريبية فقط. أدخل رمز التجربة لتظهر لك.</p>
        <form class="row" (ngSubmit)="pilot()">
          <label class="sr-only" for="pc">رمز التجربة</label>
          <input id="pc" name="pc" [(ngModel)]="code" placeholder="PILOT-2026" class="ltr" style="max-width:220px" />
          <button class="btn" type="submit">تفعيل</button>
        </form>
        @if (err()) { <p class="note err">{{ err() }}</p> }
      </section>
    }
  `,
  styles: `
    .hero { margin-bottom: 16px; }
    .chip.on-dark { background: rgba(255,255,255,.12); color: #fff; align-self: flex-start; }
    .miftah { border-color: color-mix(in srgb, var(--brand) 35%, var(--line)); }
    .pilot { margin-top: 16px; }
    ul { margin: 0; padding-inline-start: 18px; }
  `,
})
export class RegisterPage implements OnInit {
  api = inject(Api);
  router = inject(Router);
  available = signal(false);
  hasDraft = signal(false);
  busy = signal(false);
  err = signal('');
  code = '';
  async ngOnInit() {
    const c = await this.api.loadConfig();
    this.available.set(!!c?.miftahAvailable);
    if (c?.miftahAvailable) { const d = await this.api.get('/api/drafts/current'); this.hasDraft.set(!!d.draft && !d.draft.firstVehicle?.saved); }
  }
  async start() {
    this.busy.set(true);
    try { this.router.navigate(['/miftah'], { queryParams: { new: 1 } }); }
    catch (e) { this.err.set((e as ApiError).message); }
    finally { this.busy.set(false); }
  }
  async pilot() {
    this.err.set('');
    try { await this.api.post('/api/pilot', { code: this.code.trim() }); await this.ngOnInit(); }
    catch (e) { this.err.set((e as ApiError).message); }
  }
}
