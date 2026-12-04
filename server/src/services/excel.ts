import ExcelJS from 'exceljs';
import { foldArabic } from '../util/arabic.js';
import { newId, sha256 } from '../util/ids.js';
import { j } from '../db.js';
import type { PortalUser } from '../integrations/ports.js';
import { AppError, type Ctx } from './context.js';

export const VEHICLE_COLUMNS = [
  { key: 'plate', header: 'رقم اللوحة', required: true, desc: 'حروف اللوحة وأرقامها بالعربي أو اللاتيني، مثل «أ ب ح 1234» أو «ABJ 1234»', example: ['أ ب ح 4821', 'ABJ 4822', 'د ر س 1907'] },
  { key: 'branch', header: 'رمز الفرع', required: true, desc: 'رمز الفرع كما يظهر في البوابة (مثل RUH أو JED)', example: ['RUH', 'RUH', 'JED'] },
  { key: 'fuelType', header: 'نوع الوقود', required: false, desc: 'ديزل، بنزين 91، بنزين 95 — اتركه فارغًا لتطبيق سياسة الدفعة', example: ['ديزل', 'ديزل', 'بنزين 91'] },
  { key: 'value', header: 'قيمة الحد', required: false, desc: 'رقم فقط', example: ['60', '60', '80'] },
  { key: 'unit', header: 'وحدة الحد', required: false, desc: 'لتر أو ريال', example: ['لتر', 'لتر', 'لتر'] },
  { key: 'period', header: 'دورية الحد', required: false, desc: 'يومي أو أسبوعي أو شهري', example: ['يومي', 'يومي', 'يومي'] },
];
export const DRIVER_COLUMNS = [
  { key: 'name', header: 'اسم السائق', required: true, desc: 'الاسم كما سيظهر في التطبيق', example: ['سائق تجريبي أول', 'سائق تجريبي ثاني'] },
  { key: 'phone', header: 'رقم الجوال', required: true, desc: 'جوال سعودي يبدأ بـ05 — يُقرأ نصًا للحفاظ على الصفر', example: ['0500000201', '0500000202'] },
  { key: 'vehicle', header: 'رقم لوحة المركبة', required: true, desc: 'لوحة مركبة موجودة في حسابك', example: ['أ ب ح 4821', 'ABJ 4822'] },
  { key: 'branch', header: 'رمز الفرع', required: false, desc: 'اختياري للتأكيد', example: ['RUH', 'RUH'] },
];

export async function buildTemplate(kind: 'vehicles' | 'drivers') {
  const cols = kind === 'vehicles' ? VEHICLE_COLUMNS : DRIVER_COLUMNS;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'مفتاح من سيارة آب';
  const ws = wb.addWorksheet(kind === 'vehicles' ? 'المركبات' : 'السائقون', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: 22, style: { numFmt: '@' } }));
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5B10F2' } };
  const n = cols[0].example.length;
  for (let i = 0; i < n; i++) ws.addRow(Object.fromEntries(cols.map((c) => [c.key, c.example[i]])));
  for (let r = 2; r <= 500; r++) for (let c = 1; c <= cols.length; c++) ws.getCell(r, c).numFmt = '@';
  const def = wb.addWorksheet('تعريف الأعمدة', { views: [{ rightToLeft: true }] });
  def.columns = [{ header: 'العمود', key: 'h', width: 20 }, { header: 'إلزامي', key: 'r', width: 10 }, { header: 'الوصف', key: 'd', width: 80 }];
  def.getRow(1).font = { bold: true };
  for (const c of cols) def.addRow({ h: c.header, r: c.required ? 'نعم' : 'لا', d: c.desc });
  def.addRow({});
  def.addRow({ h: 'ملاحظة', d: 'البيانات في الأمثلة اصطناعية للاختبار. احذفها قبل الرفع.' });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** قراءة الملف: كل الخلايا نصوص، ولا تُنفّذ صيغ — نأخذ النص الظاهر فقط */
export async function parseUpload(ctx: Ctx, user: PortalUser, kind: 'vehicles' | 'drivers', filename: string, buf: Buffer) {
  if (!/\.xlsx$/i.test(filename) || buf.subarray(0, 2).toString('latin1') !== 'PK') throw new AppError(422, 'bad_file', 'ارفع ملف Excel بصيغة xlsx');
  if (buf.length > ctx.cfg.upload.maxBytes) throw new AppError(422, 'too_large', 'حجم الملف كبير');
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as any); } catch { throw new AppError(422, 'bad_file', 'تعذر قراءة ملف Excel'); }
  const ws = wb.worksheets[0];
  if (!ws) throw new AppError(422, 'bad_file', 'الملف لا يحتوي ورقة عمل');
  const cols = kind === 'vehicles' ? VEHICLE_COLUMNS : DRIVER_COLUMNS;
  const header = ws.getRow(1);
  const map = new Map<string, number>();
  header.eachCell((cell, col) => {
    const h = foldArabic(cell.text ?? '');
    const c = cols.find((x) => foldArabic(x.header) === h);
    if (c) map.set(c.key, col);
  });
  const missing = cols.filter((c) => c.required && !map.has(c.key)).map((c) => c.header);
  if (missing.length) throw new AppError(422, 'bad_columns', `أعمدة ناقصة: ${missing.join('، ')}. استخدم القالب`, { missing });
  const rows: any[] = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNo) => {
    if (rowNo === 1) return;
    const get = (k: string) => { const c = map.get(k); return c ? String(row.getCell(c).text ?? '').trim().slice(0, 100) : ''; };
    const vals = Object.fromEntries(cols.map((c) => [c.key, get(c.key)]));
    if (Object.values(vals).every((v) => !v)) return;
    rows.push(kind === 'vehicles'
      ? { rowNo, plate: vals.plate, branch: vals.branch, policy: { fuelType: vals.fuelType || undefined, value: vals.value || undefined, unit: vals.unit || undefined, period: vals.period || undefined } }
      : { rowNo, name: vals.name, phone: vals.phone, vehicle: vals.vehicle, branch: vals.branch });
  });
  if (!rows.length) throw new AppError(422, 'empty', 'الملف لا يحتوي صفوفًا');
  if (rows.length > ctx.cfg.upload.maxExcelRows) throw new AppError(422, 'too_many_rows', `الحد الأقصى ${ctx.cfg.upload.maxExcelRows} صف`);
  const id = newId('xl_');
  ctx.db.prepare('INSERT INTO uploads_excel(id,account_id,user_id,kind,sha256,rows,created_at) VALUES(?,?,?,?,?,?,?)').run(id, user.accountId, user.id, kind, sha256(buf), j.str(rows), Date.now());
  return { uploadId: id, rows: rows.length };
}
