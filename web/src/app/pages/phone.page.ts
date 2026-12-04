import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { Api, ApiError, AR } from '../core/api';
import { CameraCapture, type Uploader } from '../capture/camera';
import { takeFragmentToken } from './share.page';

/**
 * صفحة التصوير على الجوال بعد مسح رمز QR من الكمبيوتر.
 * ١) يُستهلك رمز QR مرة واحدة، ويحصل الجوال على مفتاح خاص به (في sessionStorage) ورمز من ٤ أرقام يعرضه.
 * ٢) صاحب الجلسة يكتب الرمز على الكمبيوتر — بهذا نتأكد أن الجوال اللي مسح هو جواله.
 * ٣) بعد التأكيد فقط يصوّر ويرفع، والأوراق تظهر في جلسة الكمبيوتر. الجوال لا يرى بيانات الطلب.
 */
@Component({
  selector: 'app-phone',
  imports: [CameraCapture],
  template: `
    <section class="card stack narrow" aria-labelledby="ph-h">
      @switch (state()) {
        @case ('loading') { <p class="row muted"><span class="spinner"></span> نربط جوالك…</p> }
        @case ('invalid') { <h1 id="ph-h">الرمز غير صالح</h1><p class="muted">{{ msg() || 'انتهى الرمز أو استُخدم. اطلب رمز QR جديد من الكمبيوتر.' }}</p> }
        @case ('claimed') {
          <h1 id="ph-h">اكتب هذا الرمز في الكمبيوتر</h1>
          <p class="code num" data-testid="phone-code" [attr.aria-label]="'الرمز ' + code()">{{ code() }}</p>
          <p class="muted small">بعد ما تكتبه في الكمبيوتر تقدر تصوّر الأوراق من هنا.</p>
          <p class="row muted small"><span class="spinner"></span> ننتظر التأكيد…</p>
        }
        @case ('confirmed') {
          <h1 id="ph-h">صوّر أوراق الشركة</h1>
          <p class="muted small">السجل التجاري، شهادة الضريبة، والعنوان الوطني. كل صفحة توصل للكمبيوتر وتنقرأ مباشرة، وتكمل المراجعة هناك.</p>
          @if (msg()) { <p class="note warn small">{{ msg() }}</p> }
          <div class="grid2">
            <label class="btn big">رفع PDF<input type="file" multiple class="sr-only" accept=".pdf,.jpg,.jpeg,.png" (change)="pick($event)" data-testid="phone-input" /></label>
            @if (!camFailed()) { <button class="btn big secondary" (click)="cam.set(true)" [disabled]="cam()">تصوير بالكاميرا</button> }
          </div>
          @if (cam()) { <mft-camera [uploader]="up" [status]="line()" (closed)="cam.set(false)" (unavailable)="camFailed.set(true); cam.set(false); msg.set($event)" /> }
          @if (uploads().length) {
            <ul class="small" aria-live="polite">
              @for (u of uploads(); track $index) { <li>{{ u.kindLabel }}: {{ u.status === 'read' ? 'تمت القراءة' : u.status === 'split' ? 'تم الفرز' : 'تحتاج مراجعة' }}</li> }
            </ul>
            <p class="note ok small">خلصت؟ كمّل المراجعة على الكمبيوتر.</p>
          }
        }
      }
    </section>
  `,
  styles: `.narrow { max-width: 560px; margin: 12px auto; } .code { font-size: 2.6rem; letter-spacing: .3em; font-weight: 700; text-align: center; margin: 8px auto; color: var(--brand-ink); } .btn.big { min-height: 64px; font-size: 1.05rem; border-radius: 16px; cursor: pointer; }`,
})
export class PhonePage implements OnInit, OnDestroy {
  api = inject(Api);
  state = signal<'loading' | 'invalid' | 'claimed' | 'confirmed'>('loading');
  code = signal('');
  msg = signal('');
  cam = signal(false);
  camFailed = signal(false);
  uploads = signal<{ kindLabel: string; status: string }[]>([]);
  line = signal('');
  private key = '';
  private timer: any;
  async ngOnInit() {
    this.api.loadConfig().catch(() => null);
    const tok = takeFragmentToken('mft-link');
    this.key = sessionStorage.getItem('mft-phone-key') ?? '';
    try {
      if (tok && !this.key) {
        const r = await this.api.postWith('/api/handoff/claim', {}, { 'x-link-token': tok });
        this.key = r.phoneKey; sessionStorage.setItem('mft-phone-key', r.phoneKey); sessionStorage.setItem('mft-phone-code', r.code);
        sessionStorage.removeItem('mft-link');
      }
      if (!this.key) { this.state.set('invalid'); return; }
      this.code.set(AR(sessionStorage.getItem('mft-phone-code') ?? ''));
      await this.poll();
      this.timer = setInterval(() => this.poll(), 2000);
    } catch (e) { this.msg.set((e as ApiError).message); this.state.set('invalid'); }
  }
  ngOnDestroy() { clearInterval(this.timer); }
  async poll() {
    try {
      const s = await this.api.getWith('/api/handoff/state', { 'x-phone-key': this.key });
      this.state.set(s.status === 'confirmed' ? 'confirmed' : 'claimed');
      this.uploads.set(s.uploads);
      const read = s.uploads.filter((u: any) => u.status === 'read').map((u: any) => u.kindLabel);
      this.line.set(read.length ? `تمت قراءة ${[...new Set(read)].join(' و')}.` : '');
      if (s.status === 'confirmed') { clearInterval(this.timer); this.timer = setInterval(() => this.poll(), 6000); }
    } catch (e) {
      clearInterval(this.timer);
      sessionStorage.removeItem('mft-phone-key');
      this.msg.set((e as ApiError).message); this.state.set('invalid');
    }
  }
  up: Uploader = async (file, replaceId) => {
    const r = await this.api.upload(`/api/handoff/upload${replaceId ? '?replace=' + encodeURIComponent(replaceId) : ''}`, file, { 'x-phone-key': this.key });
    this.poll();
    return r;
  };
  async pick(e: Event) {
    const i = e.target as HTMLInputElement;
    const files = [...(i.files ?? [])]; i.value = ''; this.msg.set('');
    for (const f of files) { try { await this.up(f); } catch (er) { this.msg.set((er as ApiError).message); } }
  }
}
