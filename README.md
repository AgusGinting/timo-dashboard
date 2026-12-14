# Dashboard Timo

Dashboard web untuk pengelola mall. Isinya: status robot Timo secara langsung, peringatan real-time dengan tombol **Ditangani**, riwayat event, dan statistik (sapaan, percakapan, pengantaran, jam ramai, pertanyaan terpopuler, dan pertanyaan yang tidak bisa dijawab robot).

Dibuat dengan Node.js saja, memakai `node:http` dan `node:sqlite` bawaan, tanpa `npm install`. Semua data tersimpan di satu file SQLite.

## Menjalankan dengan Docker

```sh
cp .env.example .env      # lalu isi ADMIN_EMAIL dan ADMIN_PASSWORD
docker compose up -d
```

Buka `http://localhost:8080` dan masuk dengan email serta sandi admin tadi. `ADMIN_*` hanya dipakai saat database masih kosong. Setelah itu kamu boleh menghapusnya dari `.env`.

Database tersimpan di volume Docker `data` dan tidak hilang walaupun container dihapus. Cadangkan dengan:

```sh
docker compose cp dashboard:/app/data/dashboard.db ./cadangan-dashboard.db
```

Memperbarui ke versi baru: `docker compose up -d --build`.

## Menjalankan langsung dengan Node

Butuh Node 22.5 atau lebih baru.

```sh
# macOS / Linux
ADMIN_EMAIL=admin@contoh.id ADMIN_PASSWORD='sandi-panjang' npm start
```

```powershell
# Windows PowerShell
$env:ADMIN_EMAIL='admin@contoh.id'; $env:ADMIN_PASSWORD='sandi-panjang'; npm start
```

Database ada di `data/dashboard.db`. Pengaturan lewat variabel lingkungan:

| Variabel | Bawaan | Arti |
|---|---|---|
| `PORT` | `8080` | Port web |
| `DB_PATH` | `data/dashboard.db` | Lokasi file SQLite |
| `RETENTION_DAYS` | `365` | Event yang lebih lama dihapus otomatis, termasuk teks pertanyaan pengunjung |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | – | Admin pusat pertama, hanya dipakai saat database kosong |

Peringatan "SQLite is an experimental feature" di log itu normal untuk Node 22.

Untuk menjalankan tes: `npm test`.

## Menambah mall, robot, dan pengguna

Semuanya dilakukan di tab **Pengaturan**.

1. **Mall** (khusus admin pusat): isi nama dan zona waktu (WIB, WITA, atau WIT). Zona waktu dipakai untuk statistik per hari dan per jam.
2. **Robot**: isi nama robot lalu klik **Tambah robot & buat token**. Token hanya ditampilkan **sekali**, jadi langsung salin.
3. Di aplikasi robot, buka Pengaturan → **Dashboard pengelola**, lalu isi:
   - **Alamat dashboard**: alamat yang bisa dijangkau robot, misalnya `http://192.168.1.20:8080` (IP laptop di Wi-Fi yang sama) atau alamat Cloudflare Tunnel. Isi tanpa `/api/...`.
   - **Token**: token yang tadi disalin.

   Tekan **Tes dashboard** di aplikasi. Event "Tes" seharusnya muncul di tab Riwayat.
4. Kalau token bocor atau robot diganti, klik **Buat token baru**. Token lama langsung tidak berlaku.
5. **Pengguna**: admin pusat bisa menambah semua peran. Pengelola mall bisa menambah pengelola dan petugas untuk mall-nya sendiri.

| Peran | Bisa melihat | Bisa mengelola |
|---|---|---|
| Admin pusat | Semua mall | Mall, robot, pengguna |
| Pengelola mall | Mall-nya | Robot dan pengguna di mall-nya |
| Petugas | Mall-nya | Hanya menekan "Ditangani" dan mengganti sandi sendiri |

Supaya suara dan notifikasi browser berbunyi, klik **Aktifkan suara & notifikasi** setiap kali membuka dashboard. Browser tidak mengizinkan bunyi sebelum ada klik. Selama ada peringatan mendesak (minta petugas, tombol darurat) yang belum ditangani, bunyi diulang tiap 10 detik.

## Kontrak data dari robot

`POST /api/robot/events` dengan header `Authorization: Bearer <token robot>` dan isi JSON:

```json
{ "robot_id": "...", "robot_name": "...", "type": "staff_requested", "level": "alert",
  "message": "...", "at": "2026-12-02T09:15:00Z", "data": { "question": "..." } }
```

Balasan dari dashboard:
- `200`: diterima.
- `401`: token salah atau tidak ada.
- `400`: `type` tidak valid.
- `413`: data lebih dari 64 KB.

Robot membuang event yang dibalas `4xx`, dan mencoba ulang kalau gagal karena hal lain.

Cara dashboard memperlakukan isi event:
- **Robot dikenali dari token**, bukan dari `robot_id`. `robot_id` dan `robot_name` hanya disimpan sebagai info.
- `heartbeat` hanya memperbarui status robot dan tidak masuk ke riwayat. Robot dianggap offline kalau tidak ada kabar lebih dari 3 menit.
- `level` yang tidak dikenal dianggap `info`.
- `at` yang tidak valid diganti dengan waktu event diterima.
- Statistik memakai `greeting`, `conversation` (`data.question`, `data.unknown`), dan `trip` (`data.spot`, `data.result`).

Daftar lengkap jenis event ada di `STATUS.md` milik aplikasi robot (bagian "Kontrak data ke dashboard").

**Peta robot** (aplikasi v0.5.0): `POST /api/robot/map` dengan token yang sama, isi JSON sampai 8 MB: `map_name`, `image_png_base64` (PNG), `resolution` dan `origin` (boleh `null`), `spots` (`name`, `x`, `y`, `rotation`, `home`), `at`. Dashboard menyimpan peta terakhir per robot saja. Balasan: `200`, `401` token salah, `400` isi tidak valid (misalnya bukan PNG), `413` lebih dari 8 MB. Ukuran gambar dibaca dari header PNG. Peta tampil di panel detail robot. Pin lokasi dan posisi robot (`pose` dari heartbeat) baru digambar kalau `resolution` dan `origin` terisi. Rumus skala (`mapToPixel`, `pixelToMap`) ada di `public/mapmath.js`, dipakai browser dan server, sama dengan aplikasi robot.

**Titik lokasi dua arah** (aplikasi v0.6.0): pengelola dan admin bisa menambah, memindah (seret), mengubah, dan menghapus titik di peta, termasuk keterangan untuk AI dan titik tunggu. Petugas hanya bisa melihat. Edit hanya bisa kalau peta punya `resolution` dan `origin`. Robot mengambil titik lewat `GET /api/robot/spots` (token robot) setiap 60 detik dan memakainya kalau `updated_at` lebih baru. Sebaliknya, unggahan peta yang membawa `spots_updated_at` hanya mengganti titik di dashboard kalau lebih baru daripada edit terakhir di dashboard. Aplikasi lama tanpa `spots_updated_at` selalu mengganti.

**Posisi langsung** (aplikasi v0.7.1): robot membuka WebSocket ke `GET /api/robot/live` dengan header `Authorization: Bearer <token robot>`. Lewat koneksi itu robot mengirim satu pesan JSON `{x, y, rotation, moving, at}` setiap 200 ms saat bergerak, dan setiap 5 detik saat diam. Dashboard hanya menyimpan posisi terakhir di memori, tidak ke database. Posisi itu langsung diteruskan lewat SSE ke pengguna mall robot itu, lalu penanda robot di peta bergerak halus. Kalau lebih dari 15 detik tidak ada posisi baru, atau robot offline, penandanya berubah abu-abu. Satu robot hanya punya satu koneksi; koneksi baru menutup yang lama. Pesan lebih dari 4 KB menutup koneksi. Lebih dari 15 pesan per detik diabaikan. Kalau ada proxy di depan dashboard, proxy itu harus meneruskan WebSocket. Event `scale_check` tampil sebagai "Cek skala".

**Pilihan patroli dan tampilan 3D** (aplikasi v0.26.0): centang "Patroli" di daftar titik, atau klik pin di **Tampilan 3D**, untuk memilih titik yang didatangi patroli. Tampilan 3D bisa diputar dan dimiringkan dengan seret, di-zoom dengan roda mouse, dan digeser dengan Shift + seret. CSS murni, tanpa library. Mengubah titik dan jalur tetap di peta datar.

**Urutan patroli** (aplikasi v0.7.0): urutan daftar titik adalah rute patroli robot (titik 1, 2, 3, lalu kembali ke 1). Pengelola bisa mengubahnya dengan tombol Naik/Turun atau menyeret pegangan ⠿, lalu robot memakainya dalam 1 menit. Peta menampilkan nomor titik dan garis rutenya. Event `patrol` tampil sebagai "Patroli". Yang berlevel `warning` (patroli berhenti sendiri) masuk Peringatan. Kartu robot memberi tanda "Patroli" selama `task` diawali "Patroli".

**Jalur perjalanan** (aplikasi v0.12.0): pengelola dan admin menggambar jaringan lorong per robot di panel robot → Peta → **Ubah jalur**:
- klik tempat kosong untuk menambah simpang (tersambung ke simpang yang terpilih), klik dua simpang untuk menyambungnya, klik ruas untuk memilihnya;
- simpang bisa digeser; `Delete` atau tombol Hapus menghapus simpang atau ruas yang terpilih; ada Batalkan; `Esc` melepas pilihan;
- perubahan baru dikirim ke robot setelah **Simpan jalur**.

Robot mengambilnya lewat `GET /api/robot/lanes` (token robot): `{map_name, updated_at, enabled, nodes:[{id,x,y}], edges:[{id,from,to,spacing?}]}`. `spacing` (aplikasi v0.20.0) adalah jarak antar titik yang dilewati robot di ruas itu, 0,3–5 m. Kalau tidak diisi, robot memakai 1 m. Di editor, kolom ini muncul saat ruas dipilih, beserta pratinjau titiknya di peta. `routes` (aplikasi v0.21.0) menentukan perjalanan mana yang memakai jalur:
- `null` (bawaan) = semua perjalanan;
- `[]` = tidak ada perjalanan;
- `[{from, to}]` = hanya antara lokasi itu, dua arah, huruf besar-kecil tidak dibedakan, `"*"` = mana saja. Paling banyak 50 aturan, nama 1–80 karakter; selain itu 400.

Di editor: **Jalur dipakai untuk** → Semua perjalanan / Hanya antara lokasi tertentu, dengan baris Dari ↔ Ke dari daftar lokasi robot., atau `updated_at: null` dan daftar kosong kalau belum ada. `enabled` adalah sakelar "Robot wajib lewat jalur"; bawaannya mati. Penyimpanan memakai `PUT /api/robots/{id}/lanes` dengan `base_updated_at`, jadi balasannya 409 kalau jalurnya baru diubah di tempat lain. Isinya ditolak (400) kalau:
- ada ruas ke simpang yang tidak ada, ruas ke dirinya sendiri, atau ruas dobel;
- ada simpang di luar peta;
- lebih dari 500 simpang atau 1000 ruas.

Unggahan peta boleh membawa `board_tracks` (jalur bawaan papan navigasi); dashboard menyimpannya dan menampilkannya abu-abu putus-putus. Event `lanes_applied` tampil sebagai "Terakhir diterapkan ke robot" di panel jalur dan masuk Riwayat. Kalau `data.mode` bernilai `"points"`, pesan robot ditampilkan apa adanya. Titik lokasi yang lebih dari 1,5 m dari lorong terdekat diberi peringatan.

**Orang dikenal** (aplikasi v0.11.0): satu daftar untuk semua robot, dikelola pengelola dan admin di halaman **Orang dikenal**. Orang baru hanya bisa disimpan kalau kotak persetujuan dicentang. Dashboard mencatat waktu persetujuan dan nama yang mencentangnya. Robot mengambil daftar lewat `GET /api/robot/people` (token robot) setiap 60 detik dan mengganti seluruh daftarnya: `{updated_at, people: [{id, name, title, role, note, greeting, visibility, face}]}`. `visibility` (v0.13.3) adalah apa yang boleh robot ceritakan tentang orang itu kepada orang lain: `"name"` (nama dan peran, bawaan), `"public"` (ditambah keterangan), atau `"hidden"` (tidak disebut). Nilai lain ditolak (400). `face` berisi `{model, vector, enrolled_at, robot_name}` atau `null`. Robot mendaftarkan wajah lewat `POST /api/robot/people/{id}/face` dengan isi `{model, vector, samples, at}` (maksimal 64 KB). Wajah lama diganti, dan `robot_name` diambil dari robot pengirim. Balasan: `200`, `401` token salah, `404` orangnya sudah dihapus, `400` jika `vector` bukan 64–1024 angka atau `model` kosong. Yang disimpan hanya sidik wajah berupa angka, tidak ada foto, dan angka itu tidak pernah dikirim ke browser. Event `person_seen` (`data.person_id`) memperbarui "terakhir terlihat". Menghapus orang atau data wajahnya memajukan `updated_at`, jadi robot ikut melupakannya dalam 1 menit. **Unduh CSV** di halaman itu (`GET /api/people.csv`, pengelola dan admin) berisi nama, panggilan, peran, keterangan, sapaan, status wajah, persetujuan, dan terakhir terlihat, **tanpa sidik wajah**. Cadangan lengkap yang memuat sidik wajah hanya lewat backup database (`deploy/mac/backup.sh`).

**Pengaturan robot** (aplikasi v0.17.0): heartbeat boleh membawa `data.settings` dan `data.settings_updated_at`. Dashboard menyimpan salinannya di tabel `robot_settings`, terpisah dari status robot, sehingga persona dan pengaturan lain tidak terkirim ke petugas. Salinan itu hanya diganti kalau stempel robot lebih baru daripada `updated_at` dashboard, atau kalau belum ada salinan. Kunci yang tidak dikenal dibuang. Pengelola dan admin membukanya lewat panel robot → **Pengaturan robot**. Form dikelompokkan: AI, Mendengar, Ambang suara (`mic_idle` dan `mic_talk` berdampingan), Wajah dan kepala, Baterai, Navigasi, Lainnya. Daftar kunci dan rentangnya ada di `public/robotsettings.js`, dipakai browser dan server. Simpan memakai `PUT /api/robots/{id}/settings` `{base_updated_at, settings}`. Hasilnya `updated_at = sekarang`. Balasannya 409 kalau robot mengubahnya sejak form dibuka, dan 400 kalau ada nilai di luar rentang atau kunci tak dikenal. Robot mengambilnya lewat `GET /api/robot/settings` (token robot): `{updated_at, settings}`, atau `{updated_at: null, settings: {}}` kalau belum ada. Sesudah disimpan, dashboard juga mengirim frame teks `{"type":"settings_changed"}` lewat WebSocket `/api/robot/live` robot itu (aplikasi v0.17.1), sehingga robot langsung mengambil pengaturannya. Kalau robot tidak tersambung, robot tetap mengambilnya pada pemeriksaan tiap 60 detik. Halaman menampilkan kapan robot terakhir melapor. Perubahan dianggap sudah diterapkan kalau `settings_updated_at` robot ≥ `updated_at` dashboard. Kunci API, PIN, kamera, dan kanal mikrofon tidak pernah lewat dashboard. Heartbeat sekarang boleh sampai 256 KB.

## Memakai dashboard

- **Klik apa saja di Dashboard.** Ubin robot membuka panel detail: status, grafik baterai 24 jam, angka hari ini, peringatan, dan aktivitas terakhir. Angka "Hari ini", batang jam ramai, dan item aktivitas membuka Riwayat yang sudah tersaring atau detail event-nya.
- **Riwayat** punya kolom cari (pertanyaan, jawaban, pesan, tujuan), filter cepat, dan daftar filter aktif yang bisa dihapus satu per satu. Klik baris untuk melihat detail event. **Unduh CSV** mengunduh semua event yang cocok dengan filter yang sedang aktif (bukan hanya 100 baris di layar), maksimal 100.000 baris. Waktunya dalam waktu mall, dan kolomnya dipisah titik koma supaya langsung terbaca di Excel berbahasa Indonesia. Petugas dan pengelola hanya mendapat data mall mereka sendiri.
- **Pertanyaan belum terjawab** (Statistik): salin pertanyaannya, tambahkan jawabannya ke info mall di aplikasi robot, lalu klik **Sudah ditambahkan ke info mall**. Pertanyaan itu hilang dari daftar dan muncul lagi hanya kalau robot masih belum bisa menjawabnya setelah itu. Bisa dibatalkan.
- **Grafik baterai** diisi dari heartbeat, paling banyak satu titik tiap 5 menit per robot, disimpan 7 hari. Baterai 0 (belum ada data) tidak dicatat.
- **Pintasan keyboard**: `1`–`5` pindah halaman, `/` cari di Riwayat, `Shift`+`D` tandai panggilan mendesak teratas sudah ditangani, `?` daftar pintasan, `Esc` tutup panel.

## Keamanan

- Kata sandi disimpan dengan scrypt. Token robot dan sesi hanya disimpan sebagai hash SHA-256.
- Cookie sesi `HttpOnly` dan `SameSite=Lax`. Setiap permintaan tulis wajib JSON, sehingga form dari situs lain tidak bisa mengirim perintah atas nama pengguna.
- Setelah 10 kali salah sandi, login untuk email itu dari alamat yang sama dikunci 15 menit.
- Untuk akses dari internet, pakai HTTPS (misalnya Cloudflare Tunnel). Jangan buka port 8080 langsung ke internet.

## Belum termasuk (versi berikutnya)

- Edit konten dari jauh.
- Perintah jarak jauh ke robot.
- Laporan bulanan.
- Lupa sandi: belum ada tombol reset. Admin lain bisa menghapus akun itu lalu membuatnya lagi.
