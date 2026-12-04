/**
 * فحص جودة صورة الصفحة قبل الرفع — دوال صافية على مصفوفة بكسلات RGBA (قابلة للاختبار بلا متصفح).
 * - الوضوح: تباين مرشّح لابلاس على نسخة مصغّرة بالرمادي، محسوب على أعلى ربع من المربعات (مناطق النص)، حتى لا تظلم الصفحة الفارغة الجزء الواضح.
 * - اللمعان: مربعات «محروقة» (بكسلات شبه بيضاء غير ملوّنة ≥ ٢٥٠) أفتح بوضوح من مستوى الورق في الصورة.
 * - الإضاءة: متوسط سطوع منخفض جدًا.
 */
export type Quality = { ok: boolean; blurry: boolean; glare: boolean; dark: boolean; lowRes: boolean; sharpness: number; glareShare: number; brightness: number; issues: string[] };
export const THRESHOLDS = { sharpness: 120, glareShare: 0.025, dark: 60, workWidth: 480, block: 16, minSide: 480 };

export function toGray(rgba: ArrayLike<number>, w: number, h: number): Float32Array {
  const g = new Float32Array(w * h);
  for (let i = 0, p = 0; p < w * h; p++, i += 4) g[p] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  return g;
}

/** تصغير بمتوسط المربعات إلى عرض محدد (لا تكبير) */
export function downscale(gray: Float32Array, w: number, h: number, targetW: number): { gray: Float32Array; w: number; h: number } {
  if (w <= targetW) return { gray, w, h };
  const f = w / targetW, nw = targetW, nh = Math.max(1, Math.round(h / f));
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const x0 = Math.floor(x * f), x1 = Math.min(w, Math.floor((x + 1) * f)), y0 = Math.floor(y * f), y1 = Math.min(h, Math.floor((y + 1) * f));
    let s = 0, n = 0;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { s += gray[yy * w + xx]; n++; }
    out[y * nw + x] = n ? s / n : 0;
  }
  return { gray: out, w: nw, h: nh };
}

/** تباين لابلاس لكل مربع، ثم متوسط أعلى ربع (مناطق المحتوى) */
export function sharpness(gray: Float32Array, w: number, h: number, block = THRESHOLDS.block): number {
  const bw = Math.floor((w - 2) / block), bh = Math.floor((h - 2) / block);
  const vals: number[] = [];
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    let s = 0, s2 = 0, n = 0;
    for (let y = 1 + by * block; y < 1 + (by + 1) * block; y++) for (let x = 1 + bx * block; x < 1 + (bx + 1) * block; x++) {
      const i = y * w + x;
      const l = gray[i - 1] + gray[i + 1] + gray[i - w] + gray[i + w] - 4 * gray[i];
      s += l; s2 += l * l; n++;
    }
    vals.push(s2 / n - (s / n) ** 2);
  }
  if (!vals.length) return 0;
  vals.sort((a, b) => b - a);
  const top = vals.slice(0, Math.max(1, Math.ceil(vals.length / 4)));
  return top.reduce((a, b) => a + b, 0) / top.length;
}

/** نسبة المربعات المحروقة الأفتح من مستوى الورق */
export function glare(rgba: ArrayLike<number>, w: number, h: number, block = 8): { share: number; paper: number } {
  const bw = Math.floor(w / block), bh = Math.floor(h / block);
  const clippedShare: number[] = [], lum: number[] = [];
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    let c = 0, s = 0, n = 0;
    for (let y = by * block; y < (by + 1) * block; y++) for (let x = bx * block; x < (bx + 1) * block; x++) {
      const i = (y * w + x) * 4, r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mn >= 250 && mx - mn < 12) c++;
      s += 0.299 * r + 0.587 * g + 0.114 * b; n++;
    }
    clippedShare.push(c / n); lum.push(s / n);
  }
  if (!lum.length) return { share: 0, paper: 0 };
  // مستوى الورق: الوسيط بين المربعات الفاتحة (أعلى نصف السطوع)
  const sorted = [...lum].sort((a, b) => a - b);
  const paper = sorted[Math.floor(sorted.length * 0.6)];
  // ورق أبيض تمامًا (ملف مولّد أو ماسح ضوئي) ليس لمعانًا
  if (paper >= 245) return { share: 0, paper };
  const burnt = clippedShare.filter((x) => x >= 0.9).length;
  return { share: burnt / clippedShare.length, paper };
}

export function assessQuality(rgba: ArrayLike<number>, w: number, h: number, t = THRESHOLDS): Quality {
  const g0 = toGray(rgba, w, h);
  const { gray, w: sw, h: sh } = downscale(g0, w, h, t.workWidth);
  let mean = 0; for (let i = 0; i < gray.length; i++) mean += gray[i]; mean /= gray.length || 1;
  const sharp = sharpness(gray, sw, sh);
  const gl = glare(rgba, w, h, Math.max(4, Math.round(w / 120)));
  const dark = mean < t.dark;
  const blurry = !dark && sharp < t.sharpness;
  const isGlare = gl.share > t.glareShare;
  const lowRes = Math.min(w, h) < t.minSide;
  const issues: string[] = [];
  if (lowRes) issues.push('الصورة صغيرة، قرّب الجوال من الورقة');
  if (dark) issues.push('الصورة مظلمة، صوّر في مكان أنور');
  if (blurry) issues.push('الصورة غير واضحة، ثبّت الجوال وقرّب شوي');
  if (isGlare) issues.push('فيه لمعان على الورقة، غيّر زاوية الجوال أو أبعد عن الضوء');
  return { ok: !issues.length, blurry, glare: isGlare, dark, lowRes, sharpness: Math.round(sharp), glareShare: Math.round(gl.share * 1000) / 1000, brightness: Math.round(mean), issues };
}
