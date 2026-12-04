import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { AdminState } from '../admin/shared';
import { AdminBoard } from '../admin/board';
import { AdminCases } from '../admin/cases';
import { AdminContent, AdminPerf, AdminSending, AdminStaff } from '../admin/tabs';

type Tab = { id: string; label: string; perm: string };
const TABS: Tab[] = [
  { id: 'board', label: 'لوحة الطوارئ', perm: 'dashboard.view' },
  { id: 'cases', label: 'طلبات العملاء', perm: 'cases.view' },
  { id: 'sending', label: 'التقارير والإرسال', perm: 'reports.view' },
  { id: 'content', label: 'محتوى مفتاح', perm: 'dashboard.view' },
  { id: 'perf', label: 'التكلفة والأداء', perm: 'cost.view' },
  { id: 'staff', label: 'المستخدمون والسجل', perm: 'dashboard.view' },
];

/** بوابة الإدارة: تبويبات حسب صلاحية الموظف (والتحقق الفعلي في الخادم) */
@Component({
  selector: 'app-admin',
  imports: [AdminBoard, AdminCases, AdminSending, AdminContent, AdminPerf, AdminStaff],
  template: `
    @if (!st.loaded()) { <div class="row"><span class="spinner"></span> تحميل…</div> }
    @else if (!st.me()) {
      <section class="card stack login" aria-labelledby="lg">
        <h1 id="lg">بوابة إدارة مفتاح</h1>
        @if (st.demoMode()) {
          <p class="muted">بيئة تجريبية: اختر موظفًا تجريبيًا لتجربة صلاحيات كل دور. في الإنتاج يكون الدخول بالحساب الموحد للموظفين.</p>
          <div class="stack">@for (s of st.demoStaff(); track s.id) {
            <button class="btn secondary block who" (click)="login(s.id)" [attr.data-staff]="s.id"><b>{{ s.name }}</b><span class="chip violet">{{ s.roleLabel }}</span></button>
          }</div>
        } @else {
          <label class="field"><span class="lbl">معرّف الموظف</span><input #id class="ltr" autocomplete="username" /></label>
          <label class="field"><span class="lbl">مفتاح الدخول</span><input #key type="password" class="ltr" autocomplete="current-password" /></label>
          <button class="btn" (click)="login(id.value, key.value)">دخول</button>
        }
        @if (err()) { <div class="note err" role="alert">{{ err() }}</div> }
      </section>
    } @else {
      <div class="row bar">
        <h1>بوابة الإدارة</h1><span class="spacer"></span>
        <span class="me"><b>{{ st.me()!.name }}</b> <span class="chip violet" data-testid="role">{{ st.me()!.roleLabel }}</span></span>
        <button class="btn ghost small" (click)="logout()">خروج</button>
      </div>
      <nav class="tabs" role="tablist" aria-label="أقسام الإدارة">
        @for (t of tabs(); track t.id) {
          <button role="tab" class="tab" [attr.aria-selected]="tab() === t.id" [attr.data-tab]="t.id" (click)="go(t.id)">{{ t.label }}</button>
        }
      </nav>
      <div role="tabpanel">
        @switch (tab()) {
          @case ('board') { <adm-board (openCase)="openCase($event)" (openSending)="go('sending')" /> }
          @case ('cases') { <adm-cases [focus]="focus()" /> }
          @case ('sending') { <adm-sending /> }
          @case ('content') { <adm-content /> }
          @case ('perf') { <adm-perf /> }
          @case ('staff') { <adm-staff /> }
        }
      </div>
    }
  `,
  styles: `
    :host { display: block; } .login { max-width: 460px; margin: 24px auto; }
    .who { justify-content: space-between; }
    .bar { margin-bottom: 8px; } .bar h1 { margin: 0; }
    .tabs { display: flex; gap: 4px; overflow-x: auto; border-bottom: 1px solid var(--line); margin-bottom: 14px; }
    .tab { appearance: none; background: none; border: 0; border-bottom: 3px solid transparent; padding: 10px 14px; font: inherit; color: var(--muted); cursor: pointer; white-space: nowrap; min-height: 44px; }
    .tab[aria-selected='true'] { color: var(--brand-ink); border-bottom-color: var(--brand); font-weight: 700; }
    .btn.small { min-height: 36px; padding: 6px 12px; }
  `,
})
export class AdminPage implements OnInit {
  private api = inject(Api);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  st = inject(AdminState);
  err = signal('');
  tab = signal('board');
  focus = signal<string | null>(null);
  tabs = computed(() => TABS.filter((t) => this.st.can(t.perm)));
  async ngOnInit() {
    await this.st.load();
    const t = this.route.snapshot.queryParamMap.get('tab');
    if (t) this.tab.set(t);
    const ref = this.route.snapshot.queryParamMap.get('ref');
    if (ref) { this.focus.set(ref); this.tab.set('cases'); }
  }
  go(id: string) { this.tab.set(id); this.focus.set(null); this.router.navigate([], { queryParams: { tab: id }, replaceUrl: true }); }
  openCase(ref: string) { this.focus.set(ref); this.tab.set('cases'); }
  async login(staffId: string, key?: string) {
    this.err.set('');
    try { await this.api.post('/api/admin/login', { staffId, key }); await this.st.load(); if (!this.tabs().some((x) => x.id === this.tab())) this.tab.set('board'); }
    catch (e) { this.err.set((e as ApiError).message); }
  }
  async logout() { await this.api.post('/api/admin/logout', {}); await this.st.load(); }
}
