import { Component, input } from '@angular/core';

@Component({
  selector: 'mft-progress',
  template: `
    <ol class="prog" aria-label="مراحل التسجيل">
      @for (s of steps(); track s; let i = $index) {
        <li [class.done]="i < stage() - 1 || (i === 3 && stage() === 4 && finished())" [class.now]="i === stage() - 1 && !(i === 3 && finished())" [attr.aria-current]="i === stage() - 1 ? 'step' : null">
          <span class="dot">{{ i < stage() - 1 || (i === 3 && finished()) ? '✓' : '' }}</span>{{ s }}
        </li>
        @if (i < steps().length - 1) { <li class="arrow" aria-hidden="true">←</li> }
      }
    </ol>
  `,
  styles: `
    .prog { list-style: none; display: flex; align-items: center; gap: 6px; padding: 0; margin: 0 0 12px; flex-wrap: wrap; font-size: 0.85rem; color: var(--muted); }
    .prog li { display: flex; align-items: center; gap: 6px; }
    .dot { width: 18px; height: 18px; border-radius: 50%; border: 2px solid var(--line); display: inline-grid; place-items: center; font-size: 0.7rem; color: #fff; }
    .now { color: var(--plum); font-weight: 700; } .now .dot { border-color: var(--violet); }
    .done { color: var(--ok); } .done .dot { background: var(--ok); border-color: var(--ok); }
    .arrow { color: var(--line); }
  `,
})
export class Progress {
  steps = input<string[]>(['أوراق الشركة', 'التحقق', 'تفعيل الحساب', 'أول مركبة']);
  stage = input(1);
  finished = input(false);
}
