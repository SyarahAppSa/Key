import { Component, ElementRef, OnDestroy, OnInit, inject, input, output, signal, viewChild } from '@angular/core';
import { Api } from '../core/api';
import { assessQuality, type Quality } from './quality';

export type UploadOutcome = { id: string; status: string; kind: string; kindLabel?: string; error?: string | null; parts?: { kind: string; kindLabel?: string; status: string }[] };
export type Uploader = (file: File, replaceId?: string) => Promise<UploadOutcome>;
type Shot = { n: number; thumb: string; blob: Blob; q: Quality; state: 'bad' | 'uploading' | 'done' | 'failed'; out?: UploadOutcome; err?: string };

const KIND: Record<string, string> = { cr: 'السجل التجاري', vat: 'شهادة الضريبة', address: 'العنوان الوطني', authorization: 'خطاب التفويض', bundle: 'ملف مجمّع', unknown: 'غير معروف' };

/**
 * التصوير داخل التطبيق: الكاميرا الخلفية، إطار يساعد على ضبط الورقة، فحص الوضوح واللمعان قبل الرفع،
 * عدة صفحات، إعادة تصوير الصفحة المتأثرة فقط. كل صفحة سليمة تُرفع وتُقرأ فور التقاطها والعميل يكمل التصوير.
 * في البيئة التجريبية فقط: يمكن تغذية الالتقاط بصور اختبار عبر window.__mftFakeFrames (قائمة data URLs).
 */
@Component({
  selector: 'mft-camera',
  template: `
    <section class="cam card stack" aria-labelledby="cam-h">
      <div class="row"><h3 id="cam-h">صوّر الأوراق</h3><span class="spacer"></span><button class="btn ghost small" (click)="close()">إغلاق الكاميرا</button></div>
      @if (opening()) { <p class="row muted small"><span class="spinner"></span> نفتح الكاميرا…</p> }
      <div class="view" [hidden]="!live()">
        <video #video playsinline muted autoplay aria-label="معاينة الكاميرا"></video>
        <div class="guide" aria-hidden="true"><i class="c1"></i><i class="c2"></i><i class="c3"></i><i class="c4"></i></div>
        <p class="hint">خلّ الورقة كاملة داخل الإطار، وبعيد عن الضوء المباشر</p>
      </div>
      @if (retakeOf()) { <p class="note info small">تعيد تصوير الصفحة {{ ar(retakeOf()!) }} فقط.</p> }
      @if (status()) { <p class="note ok small" aria-live="polite" data-testid="read-status">{{ status() }}</p> }
      <div class="row">
        <button class="btn shoot" (click)="capture()" [disabled]="!live() || busy()" data-testid="cam-capture">
          @if (busy()) { <span class="spinner"></span> } {{ retakeOf() ? 'صوّر الصفحة مرة ثانية' : 'صوّر الصفحة' }}
        </button>
        @if (retakeOf()) { <button class="btn ghost small" (click)="retakeOf.set(null)">إلغاء</button> }
      </div>
      @if (shots().length) {
        <ol class="shots" aria-label="الصفحات الملتقطة">
          @for (s of shots(); track s.n) {
            <li class="shot" [class.bad]="s.state === 'bad' || s.out?.status === 'needs_review' || s.out?.status === 'rejected'" [attr.data-testid]="'shot-' + s.n">
              <img [src]="s.thumb" alt="" />
              <div class="stack info">
                <b>صفحة {{ ar(s.n) }}</b>
                @switch (s.state) {
                  @case ('bad') { <span class="chip warn">{{ s.q.issues[0] }}</span> }
                  @case ('uploading') { <span class="chip violet"><span class="spinner"></span> نرفعها ونقرأها…</span> }
                  @case ('failed') { <span class="chip err">ما وصلت: {{ s.err }}</span> }
                  @case ('done') {
                    @if (s.out!.status === 'read') { <span class="chip ok">تمت قراءة {{ label(s.out!) }}</span> }
                    @else if (s.out!.status === 'split') { <span class="chip ok">فيها {{ partsLabel(s.out!) }}</span> }
                    @else if (s.out!.status === 'needs_review' && s.out!.kind && s.out!.kind !== 'unknown') { <span class="chip warn">قرأنا {{ label(s.out!) }}، وبعض القيم تحتاج مراجعتك</span> }
                    @else { <span class="chip warn">{{ s.out!.error || 'تحتاج مراجعة' }}</span> }
                  }
                }
                <div class="row">
                  @if (s.state === 'bad' || (s.state === 'done' && s.out!.status !== 'read' && s.out!.status !== 'split')) {
                    <button class="btn secondary small" (click)="retake(s)" [attr.data-testid]="'retake-' + s.n">أعد تصوير هذي الصفحة</button>
                  }
                  @if (s.state === 'bad') { <button class="btn ghost small" (click)="send(s)">ارفعها كذا</button> }
                  @if (s.state === 'failed') { <button class="btn secondary small" (click)="send(s)">أعد المحاولة</button> }
                  @if (s.state === 'bad') { <button class="btn ghost small" (click)="drop(s)">احذفها</button> }
                </div>
              </div>
            </li>
          }
        </ol>
      }
    </section>
  `,
  styles: `
    .view { position: relative; border-radius: 14px; overflow: hidden; background: #111; aspect-ratio: 3 / 4; max-height: 62vh; }
    video { width: 100%; height: 100%; object-fit: cover; display: block; }
    .guide { position: absolute; inset: 7% 9%; border: 2px dashed rgba(255,255,255,.55); border-radius: 10px; box-shadow: 0 0 0 999px rgba(0,0,0,.28); }
    .guide i { position: absolute; width: 26px; height: 26px; border: 4px solid #fff; }
    .c1 { top: -3px; left: -3px; border-right: 0 !important; border-bottom: 0 !important; } .c2 { top: -3px; right: -3px; border-left: 0 !important; border-bottom: 0 !important; }
    .c3 { bottom: -3px; left: -3px; border-right: 0 !important; border-top: 0 !important; } .c4 { bottom: -3px; right: -3px; border-left: 0 !important; border-top: 0 !important; }
    .hint { position: absolute; bottom: 8px; inset-inline: 8px; margin: 0; text-align: center; color: #fff; font-size: .85rem; text-shadow: 0 1px 2px #000; }
    .shoot { flex: 1; min-height: 52px; }
    .shots { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    .shot { display: flex; gap: 10px; border: 1px solid var(--bg-2); border-radius: 12px; padding: 8px; }
    .shot.bad { border-color: #f0b44c; background: var(--warn-soft); }
    .shot img { width: 64px; height: 86px; object-fit: cover; border-radius: 6px; background: #eee; flex: none; }
    .info { gap: 4px; flex: 1; min-width: 0; } .chip { white-space: normal; }
  `,
})
export class CameraCapture implements OnInit, OnDestroy {
  api = inject(Api);
  uploader = input.required<Uploader>();
  /** سطر الحالة من الصفحة الأم: «تمت قراءة السجل التجاري. باقي العنوان الوطني» */
  status = input('');
  closed = output<void>();
  /** تعذر فتح الكاميرا: الصفحة الأم تعرض «رفع PDF» مباشرة */
  unavailable = output<string>();
  video = viewChild<ElementRef<HTMLVideoElement>>('video');
  opening = signal(true);
  live = signal(false);
  busy = signal(false);
  shots = signal<Shot[]>([]);
  retakeOf = signal<number | null>(null);
  ar = (n: number) => String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]);
  private stream: MediaStream | null = null;
  private seq = 0;

  async ngOnInit() {
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } });
      const v = this.video()!.nativeElement;
      v.srcObject = this.stream;
      await v.play().catch(() => undefined);
      this.live.set(true);
    } catch (e: any) {
      const denied = e?.name === 'NotAllowedError' || e?.name === 'SecurityError';
      this.unavailable.emit(denied ? 'ما عندنا إذن للكاميرا. ارفع الأوراق PDF أو صور من جهازك.' : 'ما قدرنا نفتح الكاميرا على هذا الجهاز. ارفع الأوراق PDF أو صور من جهازك.');
    } finally { this.opening.set(false); }
  }
  ngOnDestroy() { this.stop(); this.shots().forEach((s) => URL.revokeObjectURL(s.thumb)); }
  private stop() { this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null; }
  close() { this.stop(); this.closed.emit(); }

  label(o: UploadOutcome) { return o.kindLabel ?? KIND[o.kind] ?? 'المستند'; }
  partsLabel(o: UploadOutcome) { return (o.parts ?? []).map((p) => p.kindLabel ?? KIND[p.kind]).join(' و'); }

  /** الضلع الأطول بين ١٨٠٠ و٢٠٠٠ بكسل: التكبير الخفيف يحسّن القراءة الآلية للصور الصغيرة */
  private scale(w: number, h: number) { const m = Math.max(w, h); return m > 2000 ? 2000 / m : m < 1800 ? 1800 / m : 1; }
  /** مصدر الإطار: الفيديو، أو صورة اختبار في البيئة التجريبية */
  private async frame(): Promise<HTMLCanvasElement> {
    const fake: string[] | undefined = (window as any).__mftFakeFrames;
    const c = document.createElement('canvas');
    if (this.api.config()?.demoMode && fake?.length) {
      const img = new Image(); img.src = fake.shift()!; await img.decode();
      const sc = this.scale(img.naturalWidth, img.naturalHeight);
      c.width = Math.round(img.naturalWidth * sc); c.height = Math.round(img.naturalHeight * sc);
      const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
      return c;
    }
    const v = this.video()!.nativeElement;
    const sc = this.scale(v.videoWidth, v.videoHeight);
    c.width = Math.round(v.videoWidth * sc); c.height = Math.round(v.videoHeight * sc);
    const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(v, 0, 0, c.width, c.height);
    return c;
  }

  async capture() {
    this.busy.set(true);
    try {
      const c = await this.frame();
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      const q = assessQuality(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.9));
      const thumb = URL.createObjectURL(blob);
      const re = this.retakeOf();
      const prev = re ? this.shots().find((s) => s.n === re) : undefined;
      const shot: Shot = { n: re ?? ++this.seq, thumb, blob, q, state: q.ok ? 'uploading' : 'bad' };
      if (prev) { URL.revokeObjectURL(prev.thumb); shot.out = prev.out; }
      this.shots.update((list) => (prev ? list.map((s) => (s.n === shot.n ? shot : s)) : [...list, shot]));
      this.retakeOf.set(null);
      // صورة غير واضحة أو فيها لمعان: ننبه قبل الرفع ولا نرسلها
      if (q.ok) this.send(shot);
    } finally { this.busy.set(false); }
  }

  /** الرفع لا يوقف التصوير: كل صفحة تُرسل وتُقرأ والعميل يكمل */
  async send(s: Shot) {
    this.patch(s.n, { state: 'uploading', err: undefined });
    const replaceId = s.out?.id && s.out.status !== 'read' ? s.out.id : undefined;
    try {
      const file = new File([s.blob], `صفحة-${s.n}.jpg`, { type: 'image/jpeg' });
      const out = await this.uploader()(file, replaceId);
      this.patch(s.n, { state: 'done', out });
    } catch (e: any) {
      this.patch(s.n, { state: 'failed', err: e?.message ?? 'انقطع الاتصال' });
    }
  }
  retake(s: Shot) { this.retakeOf.set(s.n); this.video()?.nativeElement.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  drop(s: Shot) { URL.revokeObjectURL(s.thumb); this.shots.update((l) => l.filter((x) => x.n !== s.n)); }
  private patch(n: number, p: Partial<Shot>) { this.shots.update((l) => l.map((x) => (x.n === n ? { ...x, ...p } : x))); }
}
