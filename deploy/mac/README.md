# Dashboard Timo di Mac mini (menyala 24 jam + Tailscale)

## A. Sekali saja di Mac mini

1. Pasang Node (butuh 22.5+): `brew install node`
2. Salin folder `robot-dashboard` ke `~/robot-dashboard` (jangan di Desktop/Documents/Downloads).
3. `cd ~/robot-dashboard && cp .env.example .env`, lalu isi `ADMIN_EMAIL` dan `ADMIN_PASSWORD` (sandi panjang).
4. `bash deploy/mac/install.sh` (akan minta sandi Mac untuk `sudo`).
   Skrip ini: membuat layanan launchd yang jalan saat boot dan hidup lagi bila crash, lalu menjalankan `tailscale serve`.
5. Di Tailscale admin console (login.tailscale.com/admin/dns) pastikan **MagicDNS** dan **HTTPS Certificates** aktif.
   Kalau `tailscale serve` meminta, buka link yang ditampilkan untuk mengaktifkannya.

Alamat dashboard: `https://<nama-mac>.<nama-tailnet>.ts.net` (lihat `tailscale serve status`).

## B. Hubungkan ke aplikasi robot

Di aplikasi: Pengaturan → Dashboard pengelola
- **Alamat dashboard**: `https://<nama-mac>.<tailnet>.ts.net` (tanpa `/api/...`, tanpa port)
- **Token**: dari dashboard → Pengaturan → Tambah robot.
Tekan **Tes dashboard**; event "Tes" harus muncul di Riwayat.

PENTING: perangkat yang menjalankan aplikasi (robot/tablet/HP) harus ikut login Tailscale dengan akun tailnet yang sama.
Alamat ini tidak bisa dibuka dari luar tailnet.
Kalau perangkat robot tidak bisa memasang Tailscale, gunakan Tailscale Funnel (`tailscale funnel --bg 443`),
tapi itu membuka dashboard ke internet publik: sandi admin harus kuat dan token robot dijaga.

## C. Supaya Mac mini benar-benar tidak mati
- System Settings → Energy: *Prevent automatic sleeping when the display is off* = ON, dan *Start up automatically after a power failure* = ON.
- Kalau FileVault aktif, setelah mati listrik Mac menunggu sandi dulu sebelum layanan jalan. Matikan FileVault bila Mac mini tidak dijaga.
- Tailscale: matikan *key expiry* untuk Mac mini di admin console (Machines → ⋯ → Disable key expiry), kalau tidak ia terputus tiap ±6 bulan.
- Pakai Tailscale versi yang berjalan saat boot (Standalone / `brew install tailscale` dengan `sudo brew services start tailscale`) bila ingin hidup tanpa ada yang login ke macOS.

## D. Perawatan
| Perlu | Perintah |
|---|---|
| Lihat log | `tail -f ~/robot-dashboard/logs/dashboard.log` |
| Mulai ulang | `sudo launchctl kickstart -k system/id.timo.dashboard` |
| Hentikan | `sudo launchctl bootout system /Library/LaunchDaemons/id.timo.dashboard.plist` |
| Cadangan DB | `bash deploy/mac/backup.sh` (simpan 14 terakhir di `~/cadangan-dashboard`) |
| Update versi baru | timpa file proyek (jangan hapus `.env` dan `data/`), lalu `bash deploy/mac/update.sh` |
| Status Tailscale | `tailscale serve status` |

Mau cadangan harian otomatis: `crontab -e` lalu tambah `0 3 * * * /bin/bash $HOME/robot-dashboard/deploy/mac/backup.sh`
