/** تنظيف دوري وفق سياسة الاحتفاظ (docs/DATA_RETENTION.md) */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { openDb } from '../db.js';

const cfg = loadConfig();
const db = openDb(cfg.dbFile);
const day = 86_400_000, now = Date.now();
const purgeDocs = (draftIds: string[]) => {
  let n = 0;
  for (const id of draftIds) for (const d of db.prepare('SELECT id, storage_key FROM documents WHERE draft_id=? AND storage_key IS NOT NULL').all(id) as any[]) {
    fs.rmSync(path.join(cfg.uploadDir, d.storage_key), { force: true });
    db.prepare("UPDATE documents SET storage_key=NULL, extraction=NULL, display_name='[محذوف]' WHERE id=?").run(d.id); n++;
  }
  return n;
};
const abandoned = (db.prepare('SELECT id FROM drafts WHERE account IS NULL AND updated_at < ?').all(now - cfg.retention.abandonedDraftDays * day) as any[]).map((r) => r.id);
const opened = (db.prepare('SELECT id FROM drafts WHERE account IS NOT NULL AND updated_at < ?').all(now - cfg.retention.documentsAfterOpenDays * day) as any[]).map((r) => r.id);
const files = purgeDocs([...abandoned, ...opened]);
for (const id of abandoned) db.prepare("UPDATE drafts SET fields='{}', extras='{}', status='purged' WHERE id=?").run(id);
db.prepare('DELETE FROM otp_challenges WHERE created_at < ?').run(now - day);
db.prepare('DELETE FROM sessions WHERE last_seen < ?').run(now - 30 * day);
console.log(JSON.stringify({ abandonedDraftsPurged: abandoned.length, documentsDeleted: files }));
