#!/bin/bash
# Pasang Dashboard Timo di Mac mini supaya menyala terus (otomatis jalan saat Mac mini hidup,
# dan hidup lagi kalau crash). Jalankan DARI folder proyek ini:   bash deploy/mac/install.sh
set -euo pipefail

LABEL="id.timo.dashboard"
APP_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
PLIST="/Library/LaunchDaemons/${LABEL}.plist"
ME="$(id -un)"

# 1. Node harus 22.5 atau lebih baru
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Node belum terpasang. Jalankan:  brew install node"; exit 1; }
"$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=5)?0:1)' \
  || { echo "Node terlalu lama ($("$NODE" -v)). Butuh >= 22.5:  brew upgrade node"; exit 1; }

# 2. Jangan taruh proyek di Desktop/Documents/Downloads: macOS memblokir layanan latar belakang membacanya
case "$APP_DIR" in
  "$HOME/Desktop"*|"$HOME/Documents"*|"$HOME/Downloads"*)
    echo "Pindahkan folder ini ke luar Desktop/Documents/Downloads dulu, misalnya ke ~/robot-dashboard, lalu jalankan ulang."; exit 1;;
esac

# 3. File .env (berisi sandi, jadi hanya bisa dibaca pemiliknya)
if [ ! -f "$APP_DIR/.env" ]; then
  cp "$APP_DIR/.env.example" "$APP_DIR/.env"
  echo "Dibuat $APP_DIR/.env dari contoh."
fi
chmod 600 "$APP_DIR/.env"
if grep -q 'ganti-dengan-sandi-panjang' "$APP_DIR/.env" && [ ! -f "$APP_DIR/data/dashboard.db" ]; then
  echo "Isi dulu ADMIN_EMAIL dan ADMIN_PASSWORD di $APP_DIR/.env, lalu jalankan ulang skrip ini."; exit 1
fi
mkdir -p "$APP_DIR/data" "$APP_DIR/logs"

# 4. Skrip pembungkus: memuat .env lalu menjalankan server
cat > "$APP_DIR/deploy/mac/run.sh" <<RUN
#!/bin/bash
cd "$APP_DIR"
set -a; . "$APP_DIR/.env"; set +a
export PORT="\${PORT:-8080}" DB_PATH="$APP_DIR/data/dashboard.db"
exec "$NODE" --experimental-sqlite server.js
RUN
chmod +x "$APP_DIR/deploy/mac/run.sh"

# 5. launchd daemon: jalan saat boot, tanpa perlu login, dihidupkan ulang otomatis
sudo tee "$PLIST" >/dev/null <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>UserName</key><string>${ME}</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>${APP_DIR}/deploy/mac/run.sh</string></array>
  <key>WorkingDirectory</key><string>${APP_DIR}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${APP_DIR}/logs/dashboard.log</string>
  <key>StandardErrorPath</key><string>${APP_DIR}/logs/dashboard.log</string>
</dict></plist>
PL
sudo chown root:wheel "$PLIST"; sudo chmod 644 "$PLIST"
sudo launchctl bootout system "$PLIST" 2>/dev/null || true
sudo launchctl bootstrap system "$PLIST"
sudo launchctl kickstart -k "system/${LABEL}"

# 6. Cek hidup
PORT_USED="$(grep -E '^PORT=' "$APP_DIR/.env" | tail -1 | cut -d= -f2 || true)"; PORT_USED="${PORT_USED:-8080}"
for i in 1 2 3 4 5 6 7 8 9 10; do
  curl -fs "http://127.0.0.1:${PORT_USED}/" >/dev/null && { echo "Dashboard hidup di http://127.0.0.1:${PORT_USED}"; break; }
  sleep 1; [ "$i" = 10 ] && { echo "Belum merespons. Lihat: tail -n 30 $APP_DIR/logs/dashboard.log"; exit 1; }
done

# 7. Tailscale: alamat HTTPS di dalam tailnet (bukan internet publik)
TS="$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)"
if [ -x "$TS" ]; then
  "$TS" serve --bg --https=443 "http://127.0.0.1:${PORT_USED}" || echo "Perintah 'tailscale serve' gagal; lihat deploy/mac/README.md bagian Tailscale."
  "$TS" serve status || true
else
  echo "CLI Tailscale tidak ketemu. Lihat deploy/mac/README.md bagian Tailscale."
fi
echo "Selesai."
