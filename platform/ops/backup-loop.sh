#!/bin/sh
# خدمة النسخ في docker compose: نسخة عند الإقلاع ثم كل BACKUP_EVERY_SECONDS، واختبار استرجاع بعد كل نسخة
# انتظار ترحيلات قاعدة البيانات عند أول تشغيل
until psql -Atqd "${PGDATABASE:-miftah}" -c 'SELECT 1 FROM "__EFMigrationsHistory" LIMIT 1' >/dev/null 2>&1; do sleep 5; done
while true; do
  if sh /ops/backup.sh && sh /ops/restore-test.sh; then echo "$(date -u) backup+restore-test ok"; else echo "$(date -u) BACKUP FAILED" >&2; fi
  sleep "${BACKUP_EVERY_SECONDS:-86400}"
done
