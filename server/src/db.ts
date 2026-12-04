import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export type DB = DatabaseSync;

/**
 * مخزن «مفتاح» الخاص بالرحلة (مسودات، تحديات التحقق، المعاينات، الدفعات، القياس، التدقيق).
 * بيانات النظام الأساسي لسيارة آب (الحسابات والمركبات…) ليست هنا؛ تمثلها المحاكاة في integrations/demo/core.ts
 */
export const MIGRATIONS: { id: number; up: string; down: string }[] = [
  {
    id: 1,
    up: `
CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  user_id TEXT, account_id TEXT, pilot INTEGER NOT NULL DEFAULT 0);
CREATE TABLE drafts (id TEXT PRIMARY KEY, ref TEXT UNIQUE NOT NULL, session_id TEXT NOT NULL,
  status TEXT NOT NULL, fields TEXT NOT NULL, confirmed_hash TEXT, confirmed_at INTEGER,
  verified_phone TEXT, verified_email TEXT, account TEXT, first_vehicle TEXT, extras TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE documents (id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, kind TEXT NOT NULL, display_name TEXT NOT NULL,
  mime TEXT NOT NULL, size INTEGER NOT NULL, pages INTEGER, storage_key TEXT, sha256 TEXT NOT NULL,
  status TEXT NOT NULL, error TEXT, extraction TEXT, replaced_by TEXT, created_at INTEGER NOT NULL);
CREATE INDEX documents_draft ON documents(draft_id);
CREATE TABLE otp_challenges (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, draft_id TEXT NOT NULL, purpose TEXT NOT NULL,
  channel TEXT NOT NULL, target TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, consumed_at INTEGER, superseded INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX otp_target ON otp_challenges(target, created_at);
CREATE TABLE idempotency (key TEXT PRIMARY KEY, scope TEXT NOT NULL, request_hash TEXT NOT NULL, status TEXT NOT NULL,
  response TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE previews (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, user_id TEXT NOT NULL, kind TEXT NOT NULL,
  hash TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, batch_id TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE batches (id TEXT PRIMARY KEY, preview_id TEXT NOT NULL UNIQUE, account_id TEXT NOT NULL, user_id TEXT NOT NULL,
  kind TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, finished_at INTEGER);
CREATE TABLE batch_rows (batch_id TEXT NOT NULL, row_no INTEGER NOT NULL, item TEXT NOT NULL, status TEXT NOT NULL,
  steps TEXT NOT NULL, result TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(batch_id,row_no));
CREATE TABLE uploads_excel (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, user_id TEXT NOT NULL, kind TEXT NOT NULL,
  sha256 TEXT NOT NULL, rows TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE journey_events (id INTEGER PRIMARY KEY AUTOINCREMENT, draft_id TEXT NOT NULL, event TEXT NOT NULL,
  at INTEGER NOT NULL, meta TEXT);
CREATE INDEX journey_draft ON journey_events(draft_id);
CREATE TABLE audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, op_ref TEXT NOT NULL, actor TEXT, account_id TEXT,
  action TEXT NOT NULL, status TEXT NOT NULL, duration_ms INTEGER, summary TEXT, at INTEGER NOT NULL);
`,
    down: `DROP TABLE audit_log; DROP TABLE journey_events; DROP TABLE uploads_excel; DROP TABLE batch_rows; DROP TABLE batches;
DROP TABLE previews; DROP TABLE idempotency; DROP TABLE otp_challenges; DROP TABLE documents; DROP TABLE drafts; DROP TABLE sessions;`,
  },
  {
    id: 2,
    up: `
-- قياس استدعاءات المزوّدين: مراجع وتوقيتات واستهلاك فقط، بلا نص المحادثة أو المستندات
CREATE TABLE ai_calls (id INTEGER PRIMARY KEY AUTOINCREMENT, request_ref TEXT NOT NULL, task TEXT NOT NULL, provider TEXT NOT NULL,
  model TEXT NOT NULL, outcome TEXT NOT NULL, attempt INTEGER NOT NULL, fallback INTEGER NOT NULL DEFAULT 0,
  ttft_ms INTEGER, total_ms INTEGER NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0, at INTEGER NOT NULL);
CREATE INDEX ai_calls_at ON ai_calls(at);
-- زمن الإشارة وأول رد مفيد واكتمال الرد لكل طلب محادثة
CREATE TABLE assist_requests (ref TEXT PRIMARY KEY, session_id TEXT, ack_ms INTEGER, first_useful_ms INTEGER, total_ms INTEGER,
  served_by TEXT, fallback INTEGER NOT NULL DEFAULT 0, outcome TEXT NOT NULL, at INTEGER NOT NULL);
-- عمليات المرحلة الثالثة (تعديل الحدود ونقل المركبات): معاينة ثم اعتماد صريح
CREATE TABLE fleet_ops (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, user_id TEXT NOT NULL, kind TEXT NOT NULL,
  preview_hash TEXT NOT NULL, status TEXT NOT NULL, results TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
`,
    down: `DROP TABLE fleet_ops; DROP TABLE assist_requests; DROP TABLE ai_calls;`,
  },
  {
    id: 3,
    up: `
-- تقارير مفتاح: جداول الإرسال، المستلمون وموافقتهم، لقطات التقارير، والتسليم متساوي الأثر
CREATE TABLE report_schedules (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, created_by TEXT NOT NULL, frequency TEXT NOT NULL,
  weekday INTEGER, monthday INTEGER, time_hm TEXT NOT NULL, scope TEXT NOT NULL, status TEXT NOT NULL,
  next_run_at INTEGER, last_run_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX report_schedules_due ON report_schedules(status, next_run_at);
CREATE TABLE report_recipients (id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, account_id TEXT NOT NULL, user_id TEXT NOT NULL,
  channel TEXT NOT NULL, status TEXT NOT NULL, consent_at INTEGER, consent_template TEXT, token_hash TEXT, token_expires INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX report_recipients_schedule ON report_recipients(schedule_id);
CREATE TABLE report_snapshots (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, schedule_id TEXT, created_by TEXT, frequency TEXT NOT NULL,
  scope TEXT NOT NULL, period_from INTEGER NOT NULL, period_to INTEGER NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE report_runs (schedule_id TEXT NOT NULL, period_from INTEGER NOT NULL, snapshot_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(schedule_id, period_from));
CREATE TABLE report_deliveries (key TEXT PRIMARY KEY, schedule_id TEXT, recipient_id TEXT NOT NULL, snapshot_id TEXT NOT NULL,
  channel TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, message_id TEXT, error TEXT,
  next_attempt_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX report_deliveries_pending ON report_deliveries(status, next_attempt_at);
-- كيف حُلّ كل سؤال (بلا نموذج أو به) وتكلفته، لقياس التكلفة لكل محادثة
ALTER TABLE assist_requests ADD COLUMN resolution TEXT;
ALTER TABLE assist_requests ADD COLUMN used_ai INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assist_requests ADD COLUMN cost_usd REAL NOT NULL DEFAULT 0;
`,
    down: `ALTER TABLE assist_requests DROP COLUMN cost_usd; ALTER TABLE assist_requests DROP COLUMN used_ai; ALTER TABLE assist_requests DROP COLUMN resolution;
DROP TABLE report_deliveries; DROP TABLE report_runs; DROP TABLE report_snapshots; DROP TABLE report_recipients; DROP TABLE report_schedules;`,
  },
  {
    id: 4,
    up: `
-- مستند مركّب (عدة أوراق في PDF واحد): كل جزء مكتشف صف مستقل يشير للأصل ونطاق صفحاته
ALTER TABLE documents ADD COLUMN parent_id TEXT;
ALTER TABLE documents ADD COLUMN page_from INTEGER;
ALTER TABLE documents ADD COLUMN page_to INTEGER;
-- «اطلب الورقة من صاحبها»: رابط لمستند واحد، الرمز مخزن كبصمة فقط
CREATE TABLE doc_requests (id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, kind TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, doc_id TEXT, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
  used_at INTEGER, revoked_at INTEGER, notified_at INTEGER);
CREATE INDEX doc_requests_draft ON doc_requests(draft_id);
-- «صوّرها بجوالك»: ربط جوال بمسودة برمز قصير يؤكده صاحب الجلسة على الكمبيوتر
CREATE TABLE device_links (id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, session_id TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL,
  phone_key_hash TEXT UNIQUE, code_hash TEXT, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, uploads INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, claimed_at INTEGER, confirmed_at INTEGER);
CREATE INDEX device_links_draft ON device_links(draft_id);
-- «أكمل مع موظف»: ملخص الحالة فقط وبموافقة العميل
CREATE TABLE handoffs (id TEXT PRIMARY KEY, ref TEXT UNIQUE NOT NULL, draft_id TEXT NOT NULL, summary TEXT NOT NULL,
  status TEXT NOT NULL, consent_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
`,
    down: `DROP TABLE handoffs; DROP TABLE device_links; DROP TABLE doc_requests;
ALTER TABLE documents DROP COLUMN page_to; ALTER TABLE documents DROP COLUMN page_from; ALTER TABLE documents DROP COLUMN parent_id;`,
  },
  {
    id: 5,
    up: `
-- بوابة الأدمن: الموظفون وأدوارهم (في الإنتاج تأتي الهوية من الدخول الموحد، والدور من هنا)
CREATE TABLE staff_users (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
-- سجل الإجراءات الإدارية: من، ماذا، على ماذا، لماذا، الأثر المعروض قبل التنفيذ، والنتيجة
CREATE TABLE admin_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, staff_id TEXT, role TEXT, action TEXT NOT NULL,
  target TEXT, reason TEXT, impact TEXT, result TEXT NOT NULL, ip TEXT);
CREATE INDEX admin_audit_at ON admin_audit(at);
-- أوامر التشغيل: إيقاف ميزة، وضع الصيانة، المزوّد المفضّل
CREATE TABLE controls (key TEXT PRIMARY KEY, value TEXT NOT NULL, reason TEXT, updated_by TEXT, updated_at INTEGER NOT NULL);
-- الحوادث: التنبيهات المتكررة لنفس المشكلة تُجمع في حادثة واحدة
CREATE TABLE incidents (id TEXT PRIMARY KEY, key TEXT NOT NULL, service TEXT, title TEXT NOT NULL, severity TEXT NOT NULL, status TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, acked_by TEXT, acked_at INTEGER, resolved_at INTEGER, detail TEXT);
CREATE INDEX incidents_open ON incidents(key, status);
-- تكليف الطلبات: الموظف يستلم الطلب ويكمله من آخر خطوة محفوظة
CREATE TABLE case_assignments (draft_id TEXT PRIMARY KEY, staff_id TEXT NOT NULL, claimed_at INTEGER NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'open', updated_at INTEGER NOT NULL);
-- محتوى مفتاح المعتمد: الإجابات، مصادر المحطات، العملاء المسموح بنشرهم — كل نسخة بمن اقترحها ومن اعتمدها
CREATE TABLE content_items (id TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, status TEXT NOT NULL,
  proposed_by TEXT, proposed_at INTEGER NOT NULL, approved_by TEXT, approved_at INTEGER, note TEXT, PRIMARY KEY (id, version));
CREATE INDEX content_items_kind ON content_items(kind, status);
-- محاولات دخول الموظفين والوصول المرفوض (للوحة الأمان)
CREATE TABLE security_events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT, detail TEXT, ip TEXT);
CREATE INDEX security_events_at ON security_events(at);
`,
    down: `DROP TABLE security_events; DROP TABLE content_items; DROP TABLE case_assignments; DROP TABLE incidents; DROP TABLE controls; DROP TABLE admin_audit; DROP TABLE staff_users;`,
  },
  {
    id: 6,
    up: `
-- «ادعُ شركة واكسب»: رمز دعوة لكل حساب، الزيارات (بصمة الجلسة فقط)، نسبة الطلب للداعي، والمكافأة بعد اكتمال التسجيل
ALTER TABLE sessions ADD COLUMN ref_code TEXT;
ALTER TABLE sessions ADD COLUMN ref_at INTEGER;
CREATE TABLE referral_codes (account_id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, created_by TEXT, created_at INTEGER NOT NULL);
CREATE TABLE referral_visits (code TEXT NOT NULL, visitor_hash TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (code, visitor_hash));
CREATE TABLE referral_attributions (draft_id TEXT PRIMARY KEY, code TEXT NOT NULL, referrer_account_id TEXT NOT NULL, status TEXT NOT NULL,
  referred_account_id TEXT, created_at INTEGER NOT NULL, signed_up_at INTEGER, qualified_at INTEGER);
CREATE INDEX referral_attr_referrer ON referral_attributions(referrer_account_id);
CREATE TABLE referral_rewards (id TEXT PRIMARY KEY, referrer_account_id TEXT NOT NULL, draft_id TEXT UNIQUE NOT NULL, percent INTEGER NOT NULL,
  status TEXT NOT NULL, created_at INTEGER NOT NULL, applied_at INTEGER, applied_invoice TEXT);
CREATE INDEX referral_rewards_referrer ON referral_rewards(referrer_account_id, status);
`,
    down: `DROP TABLE referral_rewards; DROP TABLE referral_attributions; DROP TABLE referral_visits; DROP TABLE referral_codes;
ALTER TABLE sessions DROP COLUMN ref_at; ALTER TABLE sessions DROP COLUMN ref_code;`,
  },
];

export function openDb(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  migrateUp(db);
  return db;
}

export function migrateUp(db: DB) {
  const done = new Set((db.prepare('SELECT id FROM schema_migrations').all() as { id: number }[]).map((r) => r.id));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    tx(db, () => {
      db.exec(m.up);
      db.prepare('INSERT INTO schema_migrations(id, applied_at) VALUES(?,?)').run(m.id, Date.now());
    });
  }
}

export function migrateDown(db: DB, toId = 0) {
  for (const m of [...MIGRATIONS].reverse()) {
    if (m.id <= toId) break;
    tx(db, () => {
      db.exec(m.down);
      db.prepare('DELETE FROM schema_migrations WHERE id=?').run(m.id);
    });
  }
}

export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const j = {
  parse<T = any>(s: unknown): T {
    return s == null ? (null as T) : (JSON.parse(String(s)) as T);
  },
  str(v: unknown) {
    return JSON.stringify(v);
  },
};
