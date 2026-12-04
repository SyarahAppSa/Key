import { Component, inject, signal, OnInit } from '@angular/core';
import { Api, AR } from '../core/api';

/** صندوق رسائل التقارير التجريبي (واتساب والبريد) — وضع العرض فقط، لا يرسل شيئًا خارج النظام */
@Component({
  selector: 'app-outbox',
  template: `
    <div class="row"><h1>رسائل التقارير التجريبية</h1><span class="spacer"></span><button class="btn secondary small" (click)="load()">تحديث</button></div>
    <p class="note info small">بيئة تجريبية: هذي الرسائل لم تُرسل فعليًا. تحاكي قوالب واتساب للأعمال المعتمدة والبريد، وروابطها تعمل داخل هذه النسخة.</p>
    <div class="stack">
      @for (m of list(); track m.messageId) {
        <div class="card stack msg" [class.wa]="m.channel === 'whatsapp'" data-testid="outbox-msg">
          <div class="row"><span class="chip {{ m.channel === 'whatsapp' ? 'ok' : 'violet' }}">{{ m.channel === 'whatsapp' ? 'واتساب · ' + (m.template ?? '') : 'بريد' }}</span>
            <span class="small muted ltr">{{ m.to }}</span><span class="spacer"></span><span class="small muted">{{ when(m.at) }}</span></div>
          @if (m.subject) { <b>{{ m.subject }}</b> }
          @if (m.params) { @for (p of m.params; track $index) { <span [class.b]="$index === 0">{{ p }}</span> } }
          @if (m.text) { <span class="pre">{{ m.text }}</span> }
          @if (m.buttonUrl) { <a class="btn small" style="align-self:flex-start" [href]="local(m.buttonUrl)">{{ m.buttonLabel ?? (m.buttonUrl.includes('/r/confirm/') ? 'تأكيد الاستلام' : 'عرض التقرير الكامل') }}</a> }
        </div>
      } @empty { <p class="muted">ما فيه رسائل بعد. فعّل جدول تقرير من البوابة.</p> }
    </div>`,
  styles: `.msg.wa { border-inline-start: 4px solid #25d366; } .b { font-weight: 700; } .pre { white-space: pre-line; }`,
})
export class OutboxPage implements OnInit {
  api = inject(Api);
  list = signal<any[]>([]);
  when = (t: number) => new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-arab', { timeZone: 'Asia/Riyadh', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(t);
  ar = AR;
  ngOnInit() { this.load(); }
  async load() { this.list.set(await this.api.get('/api/dev/outbox').catch(() => [])); }
  /** الروابط تحمل الرابط العام؛ في العرض نفتحها على النسخة الحالية */
  local(u: string) { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } }
}
