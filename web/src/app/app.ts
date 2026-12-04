import { Component, inject, signal, OnInit } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { Api } from './core/api';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink],
  template: `
    <header class="top">
      <a routerLink="/app" class="brand" aria-label="مفتاح من سيارة آب — الرئيسية">
        <img src="brand/miftah-mark.svg" alt="" width="34" height="34" />
        <span class="word"><b>مفتاح</b><small>من سيارة آب</small></span>
      </a>
      <span class="spacer"></span>
      @if (api.config()?.demoMode) {
        <span class="demo" role="status">بيئة تجريبية</span>
        <button class="btn ghost small" (click)="toggleInbox()" [attr.aria-expanded]="inboxOpen()" aria-controls="inbox">رسائل الجوال</button>
      }
      <nav class="nav" aria-label="روابط">
        <a routerLink="/portal">البوابة</a>
        @if (api.config()?.demoMode) { <a routerLink="/metrics">القياس</a> <a routerLink="/admin">الإدارة</a> }
      </nav>
    </header>
    @if (inboxOpen()) {
      <aside id="inbox" class="inbox card" aria-label="صندوق الرسائل التجريبي">
        <div class="row"><b>صندوق الجوال التجريبي</b><span class="spacer"></span><button class="btn ghost small" (click)="loadInbox()">تحديث</button><button class="btn ghost small" (click)="toggleInbox()">إغلاق</button></div>
        <p class="muted small">يمثل هاتف العميل في العرض فقط. الرموز لا تمر عبر المحادثة.</p>
        @for (m of inbox(); track m.id) {
          <div class="msg"><div class="small muted"><span class="num">{{ m.to }}</span> · {{ time(m.at) }}</div><div class="body">{{ m.body }}</div></div>
        } @empty { <p class="muted small">لا توجد رسائل بعد.</p> }
      </aside>
    }
    <main><router-outlet /></main>
  `,
  styles: `
    .top { display: flex; align-items: center; gap: 12px; padding: 10px 16px; color: #fff; background: linear-gradient(100deg, var(--night) 0%, #2e1b68 70%, var(--night-2) 100%); box-shadow: inset 0 -3px 0 var(--brand); position: sticky; top: 0; z-index: 20; flex-wrap: wrap; }
    .brand { display: flex; align-items: center; gap: 8px; text-decoration: none; color: #fff; }
    .word { display: flex; flex-direction: column; line-height: 1.1; }
    .word b { font-size: 1.25rem; } .word small { color: #d8ccff; font-size: 0.75rem; }
    .demo { background: var(--warn-soft); color: var(--warn); border: 1px dashed #f0b44c; padding: 2px 10px; border-radius: 999px; font-size: 0.8rem; font-weight: 700; }
    .nav { display: flex; gap: 14px; font-size: 0.95rem; } .nav a { color: #fff; text-decoration: none; opacity: .9; } .nav a:hover { opacity: 1; text-decoration: underline; }
    .top .btn.ghost { color: #fff; } .top .btn.ghost:hover:not(:disabled) { background: rgba(255,255,255,.12); }
    .inbox { position: fixed; inset-inline-start: 12px; top: 64px; width: min(360px, calc(100vw - 24px)); max-height: 70vh; overflow: auto; z-index: 30; }
    .msg { border-top: 1px solid var(--bg-2); padding: 8px 0; } .body { white-space: pre-line; }
    main { max-width: 1100px; margin: 0 auto; padding: 16px; }
    @media (max-width: 560px) { .nav { width: 100%; } }
  `,
})
export class App implements OnInit {
  api = inject(Api);
  inboxOpen = signal(false);
  inbox = signal<any[]>([]);
  private timer: any;
  ngOnInit() { this.api.loadConfig(); }
  toggleInbox() {
    this.inboxOpen.update((x) => !x);
    clearInterval(this.timer);
    if (this.inboxOpen()) { this.loadInbox(); this.timer = setInterval(() => this.loadInbox(), 2500); }
  }
  async loadInbox() { try { this.inbox.set(await this.api.get('/api/dev/inbox')); } catch {} }
  time(t: number) { return new Date(t).toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' }); }
}
