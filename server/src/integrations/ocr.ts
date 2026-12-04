import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { OcrPort, OcrResult } from './ports.js';

/** OCR محلي عبر Tesseract (ara+eng). يمكن استبداله بمزوّد معتمد بعد اعتماد فئات البيانات المسموح معالجتها. */
/** حد التزامن: كل عملية OCR بخيط واحد، وعدد محدود من العمليات معًا لتجنب تزاحم المعالج */
const MAX_CONCURRENT = Math.max(1, Number(process.env.OCR_CONCURRENCY ?? 2));
let active = 0;
const queue: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((r) => queue.push(r));
  active++;
  try { return await fn(); } finally { active--; queue.shift()?.(); }
}

export class TesseractOcr implements OcrPort {
  static available(): Promise<boolean> {
    return new Promise((res) => execFile('tesseract', ['--version'], (e) => res(!e)));
  }
  recognize(image: Buffer): Promise<OcrResult> { return slot(() => this.run(image)); }
  private async run(image: Buffer): Promise<OcrResult> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mft-ocr-'));
    const f = path.join(dir, 'in');
    try {
      await fs.writeFile(f, image, { mode: 0o600 });
      const tsv: string = await new Promise((res, rej) =>
        execFile('tesseract', [f, '-', '-l', 'ara+eng', '--psm', '4', 'tsv'], { timeout: 60_000, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, OMP_THREAD_LIMIT: '1' } }, (e, out) => (e ? rej(e) : res(out))));
      const lines = new Map<string, { words: string[]; confs: number[] }>();
      for (const row of tsv.split('\n').slice(1)) {
        const c = row.split('\t');
        if (c.length < 12 || c[0] !== '5' || !c[11].trim()) continue;
        const k = `${c[2]}-${c[3]}-${c[4]}`;
        const l = lines.get(k) ?? { words: [], confs: [] };
        l.words.push(c[11]); l.confs.push(Number(c[10]));
        lines.set(k, l);
      }
      const out = [...lines.values()].map((l) => ({ text: l.words.join(' '), confidence: l.confs.reduce((a, b) => a + b, 0) / l.confs.length }));
      const all = out.flatMap((l) => [l.confidence]);
      return { text: out.map((l) => l.text).join('\n'), lines: out, meanConfidence: all.length ? all.reduce((a, b) => a + b, 0) / all.length : 0 };
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
}
