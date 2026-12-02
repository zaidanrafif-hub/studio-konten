#!/usr/bin/env bash
# Menguji schema.sql + migrasi 002 + keamanan RLS di Postgres lokal (tanpa Supabase).
# Pakai: PGHOST=... PGPORT=... PGUSER=... bash tests/sql/run.sh   (butuh psql, createdb, dropdb)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$here/../.."
db=studio_test
dropdb --if-exists "$db"; createdb "$db"
psql -q -v ON_ERROR_STOP=1 -d "$db" -f "$here/supabase_stub.sql"
psql -q -v ON_ERROR_STOP=1 -d "$db" -f "$root/supabase/schema.sql" >/dev/null
psql -q -v ON_ERROR_STOP=1 -d "$db" -f "$root/supabase/migrations/002_publishing.sql"
echo "migrasi dijalankan ulang (uji idempoten)…"
psql -q -v ON_ERROR_STOP=1 -d "$db" -f "$root/supabase/schema.sql" >/dev/null
psql -q -v ON_ERROR_STOP=1 -d "$db" -f "$root/supabase/migrations/002_publishing.sql"
psql -q -v ON_ERROR_STOP=1 -d "$db" -f "$here/publishing.test.sql"
