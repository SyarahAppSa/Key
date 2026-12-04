import net from 'node:net';
import type { ScannerPort } from './ports.js';

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/** فحص تجريبي: يكشف ملف EICAR القياسي فقط. لا يغني عن ماسح فعلي. */
export class SignatureScanner implements ScannerPort {
  async scan(buf: Buffer) {
    return buf.includes(Buffer.from(EICAR)) ? { clean: false, signature: 'EICAR-Test-File', engine: 'demo-signature' } : { clean: true, engine: 'demo-signature' };
  }
}

/** ClamAV عبر بروتوكول clamd INSTREAM — يُفعّل بضبط CLAMD_HOST */
export class ClamdScanner implements ScannerPort {
  constructor(private host: string, private port: number) {}
  scan(buf: Buffer): Promise<{ clean: boolean; signature?: string; engine: string }> {
    return new Promise((resolve, reject) => {
      const s = net.connect(this.port, this.host);
      let out = '';
      s.setTimeout(30_000, () => { s.destroy(); reject(new Error('clamd timeout')); });
      s.on('error', reject);
      s.on('data', (d) => (out += d.toString()));
      s.on('end', () => {
        const m = out.match(/stream: (.+) FOUND/);
        if (m) resolve({ clean: false, signature: m[1], engine: 'clamav' });
        else if (/stream: OK/.test(out)) resolve({ clean: true, engine: 'clamav' });
        else reject(new Error('clamd: ' + out.trim()));
      });
      s.write('zINSTREAM\0');
      for (let i = 0; i < buf.length; i += 64 * 1024) {
        const chunk = buf.subarray(i, i + 64 * 1024);
        const len = Buffer.alloc(4); len.writeUInt32BE(chunk.length);
        s.write(len); s.write(chunk);
      }
      s.end(Buffer.alloc(4));
    });
  }
}
