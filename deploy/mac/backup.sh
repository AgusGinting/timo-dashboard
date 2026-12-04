#!/bin/bash
# Cadangan database yang aman walau server sedang jalan.  Pemakaian: bash deploy/mac/backup.sh [folder-tujuan]
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
DEST="${1:-$HOME/cadangan-dashboard}"; mkdir -p "$DEST"
OUT="$DEST/dashboard-$(date +%Y%m%d-%H%M).db"
"$(command -v node)" --experimental-sqlite -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]); db.exec(`VACUUM INTO \x27${process.argv[2]}\x27`);' "$APP_DIR/data/dashboard.db" "$OUT" 2>/dev/null
ls -1t "$DEST"/dashboard-*.db | tail -n +15 | xargs -r rm -f   # simpan 14 terakhir
echo "Tersimpan: $OUT"
