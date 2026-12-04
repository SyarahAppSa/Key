import { Component, ElementRef, effect, input, output, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

export type Msg = { id: number; from: 'miftah' | 'user'; text: string; tone?: 'ok' | 'warn' | 'err'; typing?: boolean; meta?: string };

/** سجل المحادثة وخانة الكتابة — البطاقات تُعرض بين السجل والخانة عبر ng-content */
@Component({
  selector: 'mft-thread',
  imports: [FormsModule],
  template: `
    <div class="thread" role="log" aria-live="polite" aria-label="محادثة مفتاح">
      @for (m of messages(); track m.id) {
        <div class="bubble {{ m.from }} {{ m.tone ?? '' }}">
          @if (m.from === 'miftah') { <img src="brand/miftah-mark.svg" alt="" width="22" height="22" class="av" /> }
          <p>@if (m.typing && !m.text) { <span class="dots" aria-label="مفتاح يكتب"><i></i><i></i><i></i></span> } @else { {{ m.text }} }
            @if (m.meta) { <small class="meta">{{ m.meta }}</small> }</p>
        </div>
      }
      <div class="cards"><ng-content /></div>
      <div #end></div>
    </div>
    <form class="composer" (ngSubmit)="send()">
      <label for="composer" class="sr-only">اكتب لمفتاح</label>
      <input id="composer" name="composer" [(ngModel)]="text" [placeholder]="placeholder()" autocomplete="off" maxlength="500" />
      <button class="btn" type="submit" [disabled]="!text.trim()">إرسال</button>
    </form>
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 10px; }
    .thread { display: flex; flex-direction: column; gap: 10px; }
    .bubble { display: flex; gap: 8px; align-items: flex-start; max-width: min(640px, 92%); }
    .bubble p { margin: 0; padding: 10px 14px; border-radius: 16px; background: #fff; border: 1px solid var(--line); white-space: pre-line; }
    .bubble.miftah p { border-start-start-radius: 4px; }
    .bubble.user { align-self: flex-end; }
    .bubble.user p { background: var(--brand); color: #fff; border-color: var(--brand); border-start-end-radius: 4px; }
    .bubble.ok p { background: var(--ok-soft); border-color: transparent; }
    .bubble.warn p { background: var(--warn-soft); border-color: transparent; }
    .bubble.err p { background: var(--err-soft); border-color: transparent; }
    .av { margin-top: 8px; flex: none; }
    .meta { display: block; margin-top: 4px; font-size: 0.72rem; color: var(--muted); }
    .dots { display: inline-flex; gap: 4px; padding: 4px 0; } .dots i { width: 6px; height: 6px; border-radius: 50%; background: var(--lavender); animation: b 1s infinite ease-in-out; }
    .dots i:nth-child(2) { animation-delay: .15s; } .dots i:nth-child(3) { animation-delay: .3s; }
    @keyframes b { 0%, 80%, 100% { opacity: .3; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }
    @media (prefers-reduced-motion: reduce) { .dots i { animation: none; opacity: .7; } }
    .cards { display: flex; flex-direction: column; gap: 10px; }
    .composer { position: sticky; bottom: 0; display: flex; gap: 8px; padding: 10px 0 calc(10px + env(safe-area-inset-bottom)); background: linear-gradient(transparent, var(--bg) 30%); }
  `,
})
export class Thread {
  messages = input.required<Msg[]>();
  placeholder = input('اكتب سؤالك أو طلبك…');
  said = output<string>();
  end = viewChild<ElementRef<HTMLElement>>('end');
  text = '';
  constructor() {
    effect(() => { this.messages(); queueMicrotask(() => this.end()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'end' })); });
  }
  send() { const t = this.text.trim(); if (!t) return; this.text = ''; this.said.emit(t); }
}
