/** يستخرج قيمة "reply" من JSON يصل تدريجيًا، لبث النص للعميل قبل اكتمال المخرجات */
export class ReplyExtractor {
  private buf = '';
  private start = -1;
  private emitted = 0;
  private done = false;
  push(chunk: string): string {
    this.buf += chunk;
    if (this.done) return '';
    if (this.start < 0) {
      const m = /"reply"\s*:\s*"/.exec(this.buf);
      if (!m) return '';
      this.start = m.index + m[0].length;
    }
    // نقرأ حتى أول علامة اقتباس غير مهربة
    let out = '';
    let i = this.start;
    let decoded = '';
    while (i < this.buf.length) {
      const c = this.buf[i];
      if (c === '\\') {
        if (i + 1 >= this.buf.length) break;
        const n = this.buf[i + 1];
        if (n === 'u') {
          if (i + 6 > this.buf.length) break;
          decoded += String.fromCharCode(parseInt(this.buf.slice(i + 2, i + 6), 16)); i += 6; continue;
        }
        decoded += ({ n: '\n', t: '\t', r: '', '"': '"', '\\': '\\', '/': '/' } as Record<string, string>)[n] ?? n; i += 2; continue;
      }
      if (c === '"') { this.done = true; break; }
      decoded += c; i++;
    }
    out = decoded.slice(this.emitted);
    this.emitted = decoded.length;
    return out;
  }
  get text() { return this.buf; }
}
