#!/usr/bin/env bash
# تشغيل العرض محليًا على قواعد بيانات جديدة: صندوق سيارة آب التجريبي + مفتاح، ثم رحلة المتصفح
set -euo pipefail
cd "$(dirname "$0")/.."
PG=${PG:-"host=localhost user=miftah password=miftah"}
RUN=${RUN:-$(mktemp -d)}
pkill -f '[M]iftah.Api.dll|[S]yarah.Sandbox.dll' 2>/dev/null || true
for db in miftah_e2e syarah_e2e; do psql "$PG dbname=postgres" -qc "drop database if exists $db" -c "create database $db"; done
for p in src/Miftah.Api src/Syarah.Sandbox; do dotnet build -c Release -v q "$p" >/dev/null; done
ConnectionStrings__Sandbox="Host=localhost;Database=syarah_e2e;Username=miftah;Password=miftah" ASPNETCORE_URLS=http://127.0.0.1:5081 \
  nohup dotnet src/Syarah.Sandbox/bin/Release/net10.0/Syarah.Sandbox.dll >"$RUN/sandbox.log" 2>&1 &
ConnectionStrings__Miftah="Host=localhost;Database=miftah_e2e;Username=miftah;Password=miftah" Storage__Path="$RUN/docs" ASPNETCORE_URLS=http://127.0.0.1:5080 \
  nohup dotnet src/Miftah.Api/bin/Release/net10.0/Miftah.Api.dll --contentRoot "$PWD/src/Miftah.Api" >"$RUN/api.log" 2>&1 &
for i in $(seq 1 60); do curl -sf localhost:5080/health >/dev/null && curl -sf localhost:5081/health >/dev/null && break; sleep 1; done
NODE_PATH=${NODE_PATH:-$(npm root -g)} node e2e/journey.mjs
