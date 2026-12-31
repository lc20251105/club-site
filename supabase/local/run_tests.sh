#!/usr/bin/env bash
# 起一個用完就丟的 Postgres 16，套 shim + migrations，跑測試，結束後關掉。
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
bin="${PGBIN:-/usr/lib/postgresql/16/bin}"
port="${PGTEST_PORT:-55439}"
tmp="$(mktemp -d /tmp/clubpg.XXXXXX)"
if [ "$(id -u)" = 0 ]; then chown postgres "$tmp"; run() { (cd "$tmp" && runuser -u postgres -- "$@"); }; else run() { "$@"; }; fi
cleanup() { run "$bin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$tmp"; }
trap cleanup EXIT

[ -d "$here/node_modules/pg" ] || (cd "$here" && npm install --no-audit --no-fund >/dev/null)
run "$bin/initdb" -D "$tmp/data" -U postgres -A trust -E UTF8 --locale=C.UTF-8 >/dev/null
run "$bin/pg_ctl" -D "$tmp/data" -l "$tmp/log" -w -o "-p $port -k $tmp -c listen_addresses='' -c wal_level=logical" start >/dev/null
sql() { psql -X -q -v ON_ERROR_STOP=1 -h "$tmp" -p "$port" -U postgres -d postgres -f "$1" >/dev/null; }
sql "$here/00_local_shim.sql"
for f in "$root"/migrations/*.sql; do echo "apply $(basename "$f")"; sql "$f"; done
echo "apply seeds/clubs.sql"; sql "$root/seeds/clubs.sql"
PGHOST="$tmp" PGPORT="$port" node "$here/tests.js"
