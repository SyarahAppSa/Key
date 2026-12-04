#!/bin/sh
# نسخة احتياطية واحدة: قاعدة مفتاح (pg_dump مضغوط) + المستندات المشفرة كما هي (لا تُفك أبدًا)
set -eu
OUT=${BACKUP_DIR:-/backups}
TS=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$OUT/$TS"
pg_dump -Fc -d "${PGDATABASE:-miftah}" -f "$OUT/$TS/miftah.dump"
if [ -d "${DOCS_DIR:-/data/docs}" ]; then tar -C "${DOCS_DIR:-/data/docs}" -czf "$OUT/$TS/docs.tgz" .; fi
( cd "$OUT/$TS" && sha256sum * > SHA256SUMS )
echo "$TS" > "$OUT/LATEST"
# الاحتفاظ: حذف الأقدم من BACKUP_KEEP_DAYS
find "$OUT" -mindepth 1 -maxdepth 1 -type d -mtime +"${BACKUP_KEEP_DAYS:-14}" -exec rm -rf {} +
echo "backup ok $TS $(du -sh "$OUT/$TS" | cut -f1)"
