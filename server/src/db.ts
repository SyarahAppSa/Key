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
