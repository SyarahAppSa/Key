/**
 * اكتشاف المستندات داخل ملف واحد: تصنيف كل صفحة بقواعد detectKind نفسها، ثم دمج الصفحات المتتالية من النوع نفسه.
 * الصفحة التي لا يُعرف نوعها تُلحق بالمستند الذي قبلها (تكملة)، أو بالذي بعدها إن كانت الأولى.
 * لا يُقسَم الملف إلا إذا وُجد فيه نوعان معروفان مختلفان على الأقل.
 */
import { detectKind, type DocKind, type Line } from './rules.js';

export type Segment = { kind: DocKind; from: number; to: number; lines: Line[] };

export function classifyPages(lines: Line[], pageCount: number): DocKind[] {
  const out: DocKind[] = [];
  for (let p = 1; p <= pageCount; p++) out.push(detectKind(lines.filter((l) => l.page === p).map((l) => l.text).join('\n')));
  return out;
}

export function splitByPages(lines: Line[], pageCount: number): Segment[] {
  if (pageCount < 2) return [];
  const kinds = classifyPages(lines, pageCount);
  const known = kinds.filter((k) => k !== 'unknown');
  if (new Set(known).size < 2) return [];
  // تعبئة الصفحات المجهولة: من السابق، وأول الملف من اللاحق
  const filled = [...kinds];
  for (let i = 0; i < filled.length; i++) if (filled[i] === 'unknown' && i > 0) filled[i] = filled[i - 1];
  const firstKnown = filled.find((k) => k !== 'unknown')!;
  for (let i = 0; i < filled.length && filled[i] === 'unknown'; i++) filled[i] = firstKnown;
  const segs: Segment[] = [];
  for (let i = 0; i < filled.length; i++) {
    const page = i + 1;
    const last = segs[segs.length - 1];
    if (last && last.kind === filled[i]) last.to = page;
    else segs.push({ kind: filled[i], from: page, to: page, lines: [] });
  }
  for (const s of segs) s.lines = lines.filter((l) => l.page >= s.from && l.page <= s.to);
  return segs;
}
