/** ترحيل قاعدة «مفتاح» أو استرجاعه: tsx src/jobs/migrate.ts up | down [toId] */
import { loadConfig } from '../config.js';
import { openDb, migrateDown } from '../db.js';

const cfg = loadConfig();
const db = openDb(cfg.dbFile); // openDb يطبّق الترحيلات المعلّقة
const [cmd, to] = process.argv.slice(2);
if (cmd === 'down') migrateDown(db, Number(to ?? 0));
console.log(JSON.stringify(db.prepare('SELECT id, applied_at FROM schema_migrations').all()));
