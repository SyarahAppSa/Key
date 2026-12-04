#!/bin/sh
# اختبار الاسترجاع: آخر نسخة تُسترجع في قاعدة مؤقتة، ثم نقارن عدد الصفوف بالمصدر ونتحقق من سلامة الملفات
set -eu
OUT=${BACKUP_DIR:-/backups}
TS=${1:-$(cat "$OUT/LATEST")}
DIR="$OUT/$TS"
SRC=${PGDATABASE:-miftah}
TMP="restore_test_$(date +%s)"
( cd "$DIR" && sha256sum -c SHA256SUMS >/dev/null ) || { echo "checksum mismatch in $DIR"; exit 1; }
psql -qd postgres -c "CREATE DATABASE $TMP"
trap 'psql -qd postgres -c "DROP DATABASE IF EXISTS $TMP" >/dev/null' EXIT
pg_restore --no-owner -d "$TMP" "$DIR/miftah.dump"
fail=0
for t in Registrations Documents StepRuns PortalUsers Staff Audit Outbox ReportSchedules ImportBatches DataProtectionKeys __EFMigrationsHistory; do
  a=$(psql -Atd "$TMP" -c "SELECT count(*) FROM \"$t\" WHERE true")
  b=$(psql -Atd "$SRC" -c "SELECT count(*) FROM \"$t\"")
  # المصدر قد يزيد بعد لحظة النسخ؛ المسترجع لا يجوز أن يكون أكثر منه أو فارغًا حيث المصدر غير فارغ
  if [ "$a" -gt "$b" ] || { [ "$b" -gt 0 ] && [ "$a" -eq 0 ]; }; then echo "MISMATCH $t restored=$a source=$b"; fail=1; else echo "ok $t $a/$b"; fi
done
if [ -f "$DIR/docs.tgz" ]; then n=$(tar -tzf "$DIR/docs.tgz" | grep -vc '/$' || true); echo "ok docs archive files=$n"; fi
[ $fail -eq 0 ] && echo "RESTORE TEST PASSED ($TS)" || { echo "RESTORE TEST FAILED"; exit 1; }
