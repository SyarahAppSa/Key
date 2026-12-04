/** فحص نوع الملف من محتواه (لا من الامتداد وحده) وحدوده */
export type Sniffed = { mime: 'application/pdf' | 'image/png' | 'image/jpeg'; width?: number; height?: number } | null;

export function sniff(buf: Buffer): Sniffed {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf' };
  if (buf.length > 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { mime: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    // البحث عن مقطع SOF لقراءة الأبعاد
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { mime: 'image/jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + len;
    }
    return { mime: 'image/jpeg' };
  }
  return null;
}
const EXT: Record<string, string[]> = { 'application/pdf': ['pdf'], 'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'] };
export function extensionMatches(filename: string, mime: string) {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  return EXT[mime]?.includes(ext) ?? false;
}
/** اسم عرض آمن: لا مسارات ولا محارف تحكم */
export function safeDisplayName(name: string) {
  return (name.split(/[\\/]/).pop() || 'ملف').replace(/[\u0000-\u001f\u007f<>"'`]/g, '').slice(0, 120);
}
