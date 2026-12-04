import { Component, OnInit, inject, signal } from '@angular/core';
import { Api } from '../core/api';

/** صندوق الموظف (تجريبي): ملخصات الحالات التي وافق أصحابها على مشاركتها — بلا محتوى مستندات أو رموز */
@Component({
  selector: 'app-agent',
  template: `
    <h1>طلبات التحويل لموظف</h1>
    <p class="muted small">صفحة تجريبية تمثل صندوق خدمة العملاء. تظهر فقط الحالات اللي وافق أصحابها على مشاركة ملخصها.</p>
    @if (err()) { <p class="note warn">{{ err() }}</p> }
    <div class="stack">
      @for (h of list(); track h.ref) {
        <article class="card stack" data-testid="agent-handoff">
          <div class="row"><b class="num">{{ h.ref }}</b><span class="chip violet">{{ h.status === 'open' ? 'مفتوح' : h.status }}</span><span class="spacer"></span><span class="small muted">{{ time(h.createdAt) }}</span></div>
          <ul class="small">
            <li>رقم طلب العميل: <span class="num">{{ h.summary.caseRef }}</span></li>
            <li>الخطوة: {{ h.summary.step }}</li>
            @if (h.summary.reason) { <li>سبب العميل: {{ h.summary.reason }}</li> }
            @if (h.summary.stuck.length) { <li>الموقف: {{ h.summary.stuck.join('، ') }}</li> }
            @if (h.summary.missingDocuments.length) { <li>مستندات ناقصة: {{ h.summary.missingDocuments.join('، ') }}</li> }
            @if (h.summary.missingFields.length) { <li>حقول: {{ labels(h.summary.missingFields) }}</li> }
            @if (h.summary.documents.length) { <li>المستندات: {{ docs(h.summary.documents) }}</li> }
          </ul>
        </article>
      } @empty { @if (!err()) { <p class="muted">لا توجد طلبات تحويل.</p> } }
    </div>
  `,
  styles: `ul { margin: 0; padding-inline-start: 18px; }`,
})
export class AgentPage implements OnInit {
  api = inject(Api);
  list = signal<any[]>([]);
  err = signal('');
  async ngOnInit() { try { this.list.set(await this.api.get('/api/agent/handoffs')); } catch { this.err.set('الصفحة متاحة في البيئة التجريبية فقط.'); } }
  time(ms: number) { return new Date(ms).toLocaleString('ar-SA'); }
  labels(f: { label: string; status: string }[]) { return f.map((x) => x.label).join('، '); }
  docs(d: { kind: string; status: string }[]) { const st: Record<string, string> = { read: 'مقروء', needs_review: 'يحتاج مراجعة', rejected: 'مرفوض' }; return d.map((x) => `${x.kind} (${st[x.status] ?? x.status})`).join('، '); }
}
