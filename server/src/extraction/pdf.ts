import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { cleanText } from '../util/arabic.js';

const LTR = /[0-9A-Za-z@._+\-\/]/;

/** تحويل سطر بترتيب العرض (من اليسار) إلى الترتيب المنطقي لنص غالبه عربي مع مقاطع أرقام/لاتيني */
export function visualToLogical(vis: string) {
  const runs: [boolean, string][] = [];
  let cur = '', isL: boolean | null = null;
  for (const ch of vis) {
    const l = LTR.test(ch);
    if (isL === null || l === isL || (ch === ' ' && !isL)) { cur += ch; if (ch !== ' ') isL = l; }
    else { runs.push([isL, cur]); cur = ch; isL = l; }
  }
  if (cur) runs.push([isL ?? false, cur]);
  return runs.reverse().map(([l, s]) => (l ? s : [...s].reverse().join(''))).join('');
}

export type PdfInfo = { pages: number; encrypted: boolean; pageTexts: string[]; hasText: boolean };

export async function readPdf(buf: Buffer, maxPages: number): Promise<PdfInfo> {
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  } catch (e: any) {
    if (e?.name === 'PasswordException') return { pages: 0, encrypted: true, pageTexts: [], hasText: false };
    throw e;
  }
  const pages = doc.numPages;
  const pageTexts: string[] = [];
  for (let p = 1; p <= Math.min(pages, maxPages); p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const lines = new Map<number, any[]>();
    for (const it of tc.items as any[]) {
      if (!it.str) continue;
      const y = Math.round(it.transform[5] / 3);
      (lines.get(y) ?? lines.set(y, []).get(y)!).push(it);
    }
    const out: string[] = [];
    for (const [, items] of [...lines].sort((a, b) => b[0] - a[0])) {
      items.sort((a, b) => a.transform[4] - b.transform[4]);
      let vis = '', lastEnd: number | null = null;
      for (const it of items) {
        const x = it.transform[4];
        if (lastEnd !== null && x - lastEnd > 3 && !vis.endsWith(' ')) vis += ' ';
        vis += it.dir === 'rtl' ? [...it.str].reverse().join('') : it.str;
        lastEnd = x + it.width;
      }
      const line = cleanText(visualToLogical(vis).normalize('NFKC'));
      if (line) out.push(line);
    }
    pageTexts.push(out.join('\n'));
  }
  await doc.destroy();
  return { pages, encrypted: false, pageTexts, hasText: pageTexts.join('').replace(/\s/g, '').length > 20 };
}
