import { Component, OnInit, inject, signal } from '@angular/core';
import { Api, ApiError } from '../core/api';
import { CameraCapture, type Uploader } from '../capture/camera';

/** يُقرأ الرمز من بعد # (لا يصل الخادم في عنوان الطلب) ثم يُحذف من شريط العنوان */
export function takeFragmentToken(storageKey: string) {
  const m = /[#&]t=([A-Za-z0-9_-]{20,100})/.exec(location.hash);
  if (m) { sessionStorage.setItem(storageKey, m[1]); history.replaceState(null, '', location.pathname); return m[1]; }
  return sessionStorage.getItem(storageKey) ?? '';
}

/**
 * صفحة «اطلب الورقة من صاحبها»: خانة رفع لمستند واحد فقط.
 * لا تعرض شيئًا من الطلب: لا اسم المنشأة ولا رقم الطلب ولا بقية المستندات.
 */
@Component({
  selector: 'app-share',
  imports: [CameraCapture],
  template: `
    <section class="card stack narrow" aria-labelledby="sh-h">
      @if (state() === 'loading') { <p class="row muted"><span class="spinner"></span> نفتح الرابط…</p> }
      @if (state() === 'invalid') {
        <h1 id="sh-h">الرابط غير صالح</h1>
        <p class="muted">{{ msg() || 'الرابط منتهي أو مستخدم. اطلب رابطًا جديدًا من صاحب الطلب.' }}</p>
      }
      @if (state() === 'ready' || state() === 'busy') {
        <h1 id="sh-h">ارفع {{ label() }}</h1>
        <p class="muted small">طلب منك صاحب الطلب {{ label() }} فقط لتسجيل منشأته في سيارة آب. ما تشوف شيئًا من طلبه، والرابط يُستخدم مرة وحدة.</p>
        @if (msg()) { <p class="note warn small" role="alert">{{ msg() }}</p> }
        <div class="grid2">
          <label class="btn big">رفع PDF<input type="file" class="sr-only" accept=".pdf,.jpg,.jpeg,.png" (change)="pick($event)" data-testid="share-input" [disabled]="state() === 'busy'" /></label>
          @if (!camFailed()) { <button class="btn big secondary" (click)="cam.set(true)" [disabled]="cam() || state() === 'busy'">تصوير بالكاميرا</button> }
        </div>
        @if (state() === 'busy') { <p class="row muted"><span class="spinner"></span> نرفعها ونقرأها…</p> }
        @if (cam()) { <mft-camera [uploader]="camUpload" (closed)="cam.set(false)" (unavailable)="camFailed.set(true); cam.set(false); msg.set($event)" /> }
      }
      @if (state() === 'done') {
        <h1 id="sh-h">شكرًا لك</h1>
        <p class="note ok" data-testid="share-done">{{ msg() }}</p>
      }
    </section>
  `,
  styles: `.narrow { max-width: 560px; margin: 12px auto; } .btn.big { min-height: 64px; font-size: 1.05rem; border-radius: 16px; cursor: pointer; }`,
})
export class SharePage implements OnInit {
  api = inject(Api);
  state = signal<'loading' | 'invalid' | 'ready' | 'busy' | 'done'>('loading');
  label = signal('');
  msg = signal('');
  cam = signal(false);
  camFailed = signal(false);
  private token = '';
  async ngOnInit() {
    this.api.loadConfig().catch(() => null);
    this.token = takeFragmentToken('mft-share');
    if (!this.token) { this.state.set('invalid'); return; }
    try { const r = await this.api.getWith('/api/share/request', { 'x-share-token': this.token }); this.label.set(r.kindLabel); this.state.set('ready'); }
    catch (e) { this.msg.set((e as ApiError).message); this.state.set('invalid'); }
  }
  pick(e: Event) { const i = e.target as HTMLInputElement; const f = i.files?.[0]; i.value = ''; if (f) this.send(f).catch(() => null); }
  camUpload: Uploader = async (file) => {
    const r = await this.send(file);
    return { id: '', status: r.ok ? 'read' : 'needs_review', kind: '', kindLabel: this.label(), error: r.ok ? null : r.message };
  };
  async send(f: File) {
    this.state.set('busy'); this.msg.set('');
    try {
      const r = await this.api.upload('/api/share/request/upload', f, { 'x-share-token': this.token });
      if (r.ok) { this.cam.set(false); sessionStorage.removeItem('mft-share'); this.msg.set(r.message); this.state.set('done'); }
      else { this.msg.set(r.message); this.state.set(r.attemptsLeft > 0 ? 'ready' : 'invalid'); }
      return r;
    } catch (e) {
      const er = e as ApiError;
      this.msg.set(er.message); this.state.set(er.status === 404 ? 'invalid' : 'ready');
      throw e;
    }
  }
}
