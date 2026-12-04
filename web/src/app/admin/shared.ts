import { Component, Injectable, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError, AR } from '../core/api';

export type StaffView = { id: string; name: string; role: string; roleLabel: string; active: boolean; perms: string[] };

/** حالة الموظف الداخل: الصلاحيات تخفي الأزرار فقط؛ التحقق الفعلي في الخادم */
@Injectable({ providedIn: 'root' })
export class AdminState {
  private api = inject(Api);
  readonly me = signal<StaffView | null>(null);
  readonly demoStaff = signal<StaffView[]>([]);
  readonly demoMode = signal(false);
  readonly loaded = signal(false);
  can(p: string) { return !!this.me()?.perms.includes(p); }
  async load() {
    const r = await this.api.get('/api/admin/me');
    this.me.set(r.staff); this.demoStaff.set(r.demoStaff ?? []); this.demoMode.set(!!r.demoMode); this.loaded.set(true);
  }
}

export const ar = (n: number | string | null | undefined) => (n === null || n === undefined ? '—' : AR(n));
export function ago(ts: number | null | undefined, now = Date.now()) {
  if (!ts) return '—';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `منذ ${AR(s)} ث`;
  const m = Math.round(s / 60);
  if (m < 60) return `منذ ${AR(m)} د`;
  const h = Math.round(m / 60);
  if (h < 48) return `منذ ${AR(h)} س`;
  return `منذ ${AR(Math.round(h / 24))} يوم`;
}
export const clock = (ts: number | null | undefined) => (ts ? new Date(ts).toLocaleString('ar-SA', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }) : '—');
export const minutes = (m: number) => (m < 60 ? `${AR(m)} د` : m < 2880 ? `${AR(Math.round(m / 60))} س` : `${AR(Math.round(m / 1440))} يوم`);
export const usd = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `$${n < 1 ? n.toFixed(4) : n.toFixed(2)}`);
export const pct = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `${AR(Math.round(n * 10) / 10)}٪`);

export const STATE: Record<string, { label: string; icon: string; cls: string }> = {
  ok: { label: 'تعمل', icon: '✓', cls: 'ok' }, degraded: { label: 'متأثرة', icon: '!', cls: 'warn' }, down: { label: 'متوقفة', icon: '✕', cls: 'err' },
  stale: { label: 'لم يصل تحديث', icon: '⏱', cls: 'stale' }, not_configured: { label: 'غير مهيأة', icon: '–', cls: '' },
};
export const ACTION_TEXT: Record<string, string> = {
  'feature.pause': 'إيقاف ميزة', 'feature.resume': 'استئناف ميزة', 'maintenance.on': 'تفعيل الصيانة', 'maintenance.off': 'إنهاء الصيانة', 'ai.route': 'تحويل المزوّد',
  'staff.update': 'تعديل موظف', 'simulate.outage': 'محاكاة عطل', 'simulate.recover': 'إنهاء محاكاة', 'reading.resume': 'استئناف القراءة', 'incident.ack': 'استلام حادثة',
  'case.claim': 'استلام طلب', 'case.assign': 'تكليف بطلب', 'case.release': 'ترك طلب', 'case.view': 'فتح طلب', 'case.field_edit': 'تصحيح حقل', 'case.retry_reading': 'إعادة قراءة', 'case.notify': 'تذكير العميل', 'case.resolve': 'إغلاق طلب',
  'delivery.retry': 'إعادة إرسال', 'content.propose': 'اقتراح محتوى', 'content.approve': 'اعتماد محتوى', 'content.reject': 'رفض محتوى',
};
export const FEATURE_TARGET: Record<string, string> = { registration: 'التسجيل الجديد', uploads: 'رفع المستندات', reading: 'قراءة المستندات', reports_send: 'إرسال التقارير', assist_ai: 'ردود الذكاء الاصطناعي' };

export type Cmd = { title: string; url: string; body: Record<string, unknown>; preview?: boolean; danger?: boolean; extra?: 'maintenance_message'; method?: 'POST' | 'PATCH' };

/**
 * نافذة تأكيد الأمر: تعرض الأثر من الخادم (عدد الطلبات الجارية، ما يتوقف، ما يستمر) قبل التنفيذ، وتطلب سببًا مكتوبًا.
 */
@Component({
  selector: 'adm-confirm',
  imports: [FormsModule],
  template: `
    <div class="mft-modal" role="dialog" aria-modal="true" aria-labelledby="cmd-title" (keydown.escape)="closed.emit(false)">
      <div class="card stack">
        <h2 id="cmd-title">{{ cmd().title }}</h2>
        @if (cmd().preview !== false) {
          @if (impact(); as i) {
            <div class="impact" data-testid="impact">
              <div class="big"><span class="num">{{ ar(i.inProgress) }}</span> طلب جارٍ الآن <small class="muted">(من {{ ar(i.openTotal) }} غير مكتمل)</small></div>
              @if (i.affected !== undefined) { <div>يتأثر مباشرة: <b class="num">{{ ar(i.affected) }}</b></div> }
              @if (i.stops) { <div class="note err">يتوقف: {{ i.stops }}</div> }
              <div class="note ok">يستمر: {{ i.continues }}</div>
            </div>
          } @else if (!error()) { <div class="row"><span class="spinner"></span> نحسب الأثر…</div> }
        }
        @if (cmd().extra === 'maintenance_message') {
          <label class="field"><span class="lbl">النص الذي يظهر للعملاء</span>
            <textarea rows="2" [(ngModel)]="message" maxlength="240"></textarea></label>
        }
        <label class="field"><span class="lbl">السبب (يُسجَّل باسمك)</span>
          <textarea rows="2" [(ngModel)]="reason" placeholder="مثال: تعطل مزوّد القراءة منذ ١٠ دقائق" data-testid="reason"></textarea></label>
        @if (error()) { <div class="note err" role="alert">{{ error() }}</div> }
        <div class="row">
          <button class="btn" [class.danger]="cmd().danger" (click)="run()" [disabled]="busy() || reason.trim().length < 5 || (cmd().preview !== false && !impact())" data-testid="confirm">تأكيد التنفيذ</button>
          <button class="btn secondary" (click)="closed.emit(false)">إلغاء</button>
          @if (busy()) { <span class="spinner"></span> }
        </div>
      </div>
    </div>`,
  styles: `.impact { display: flex; flex-direction: column; gap: 6px; } .big { font-size: 1.1rem; } .big .num { font-size: 1.6rem; font-weight: 700; }
    .btn.danger { background: var(--err); } .btn.danger:hover:not(:disabled) { background: #8f1d17; }`,
})
export class ConfirmDialog {
  private api = inject(Api);
  cmd = input.required<Cmd>();
  closed = output<boolean>();
  done = output<any>();
  impact = signal<any>(null);
  error = signal('');
  busy = signal(false);
  reason = '';
  message = '';
  ar = ar;
  async ngOnInit() {
    if (this.cmd().preview === false) return;
    try {
      const r = await this.api.post(this.cmd().url, this.cmd().body);
      this.impact.set(r.impact ?? r);
    } catch (e) { this.error.set((e as ApiError).message); }
  }
  async run() {
    this.busy.set(true); this.error.set('');
    try {
      const body: any = { ...this.cmd().body, confirm: true, reason: this.reason.trim() };
      if (this.cmd().extra === 'maintenance_message' && this.message.trim()) body.message = this.message.trim();
      const r = await this.api.req(this.cmd().method ?? 'POST', this.cmd().url, body);
      this.done.emit(r); this.closed.emit(true);
    } catch (e) { this.error.set((e as ApiError).message); } finally { this.busy.set(false); }
  }
}
