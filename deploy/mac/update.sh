#!/bin/bash
# Setelah mengganti file proyek dengan versi baru: bash deploy/mac/update.sh
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
bash "$APP_DIR/deploy/mac/backup.sh"
sudo launchctl kickstart -k system/id.timo.dashboard
echo "Dashboard dimulai ulang."
