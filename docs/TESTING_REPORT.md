# Laporan Pengujian

Tanggal: 26 Nov 2026. Lingkungan: Node (bawaan), Postgres 16 lokal, Chromium (Playwright), ffmpeg/ffprobe.

## Ringkasan
| Lapisan | Perintah | Hasil |
|---|---|---|
| Unit + integrasi JS | `node --test "tests/*.test.cjs" "tests/*.test.mjs"` | **92 dari 92 lulus** |
| SQL (migrasi, RLS, fungsi, konkurensi) | `bash tests/sql/run.sh` | **Lulus** ("SEMUA UJI SQL LULUS") |
| UI demo di Chromium | `tests/` + skrip Playwright (lihat di bawah) | **17 dari 17 pemeriksaan lulus**, tanpa galat halaman |
| Render video | `worker/render.mjs --local` | **Lulus**: H.264 1080×1920, AAC 48 kHz stereo, keyframe ≤2 dtk |

## Rincian JS (92 tes)
- `engine.test.cjs`: jalur sukses (3 platform); retry dengan backoff 30 dtk → 60 dtk; percobaan habis → failed; penolakan permanen; retryAfterSec; validasi gagal tanpa menyentuh platform; akun expired/revoked/error; akun tanpa token; refresh token (sebelum habis, saat 401, gagal, dan token baru tersimpan); token tidak bocor ke log/riwayat; BLOCKED untuk ketiga platform; **idempotensi** (publish terputus setelah diterima → tepat satu postingan); pending tidak dihitung gagal; timeout 45 menit; jadwal masa depan; job berstatus non-antrean tidak diambil; kunci basi diambil alih; dua worker tidak mengambil job yang sama; TikTok privat dicatat peringatan.
- `vault.test.cjs`: enkripsi/dekripsi, IV acak, AAD mencegah pemindahan token antar akun, deteksi perubahan data, kunci salah, format tidak dikenal, kunci tidak valid.
- `rules.test.cjs`: durasi, resolusi, rasio, fps (Instagram); durasi dan rasio (YouTube); judul/deskripsi (YouTube); privasi TikTok dan batas durasi kreator; caption 2200 karakter; hashtag; video tidak terbaca; backoff dan jitter; wrap galat.
- `supabase-db.test.cjs`: kontrak permintaan REST (header kunci, filter, on_conflict, RPC); token dienkripsi sebelum dikirim; token terikat akun; `reconnect_by` menandai akun kedaluwarsa dan menulis log.
- `worker.test.mjs`: parser ffprobe; penolakan jalur video milik konten lain atau berisi `..` **sebelum** unduhan; video sungguhan diunduh sekali dan lolos aturan Reels; berkas bukan video ditolak.
- `worker-e2e.test.mjs`: **worker sungguhan (proses terpisah)** melawan server HTTP palsu yang meniru PostgREST dan Storage. Job diambil, video diunduh, menunggu platform, lalu terbit tepat satu kali. Semua permintaan membawa kunci di header dan kunci tidak tercetak di log. Uji ini dibuat hermetis: `WORKER_SKIP_ENV_FILE` mencegah `worker/.env` dibaca, dan dibuktikan dengan file `.env` palsu yang sengaja dibuat.
- `publishing-ui.test.mjs`: **paritas validasi** antara browser dan server untuk 32 kombinasi kasus (16 payload × 2 akun), plus perhitungan karakter, parsing hashtag, zona waktu, dan status kesehatan akun.

## Rincian SQL
Migrasi 002 dijalankan dua kali (idempoten). Pengujian mencakup: tidak ada kolom rahasia di `social_accounts`; `reconnect_by` bisa dibaca tetapi tidak ditulis pengguna; pengguna tidak bisa menulis langsung ke tabel publikasi; RLS dan kepemilikan; jadwal harus di masa depan; satu job aktif per konten+akun; mengubah isi job menghapus unggahan setengah jalan; mengubah job yang sudah mulai terbit **ditolak**; klaim dua sesi dengan `SKIP LOCKED` tidak mengambil job yang sama.

## Rincian UI (Playwright, demo)
Alur yang diuji dari awal sampai akhir: panel kosong dan akun sungguhan BLOCKED → hubungkan 3 akun contoh → validasi (TikTok tanpa privasi, 31 hashtag) → simpan draf → jadwalkan (job yang sama diperbarui, tidak duplikat) → batalkan → publikasikan sekarang → status berjalan sendiri sampai PUBLISHED → TikTok ditandai PRIVAT → konten menjadi Terupload di papan → terbit ulang meminta konfirmasi → log tampil → putuskan akun → job FAILED menampilkan galat BLOCKED → Coba lagi → cadangan manual tetap ada → tidak ada scroll horizontal pada 390 px.

Galat yang ditemukan dan diperbaiki selama pengujian UI:
- Atribut `data-id` bentrok dengan handler papan (`openDetail`), sehingga klik tombol membuka dialog konten. Diganti menjadi `data-pub-id`.
- Mengubah centang akun membangun ulang seluruh panel dan menghilangkan fokus. Sekarang hanya bagian bidang yang digambar ulang.
- Demo: satu job bisa menghasilkan dua postingan. Sekarang dijaga satu per job.
- Tombol-tombol di kartu akun sempat melebar. Diperbaiki dengan `flex-direction: row`.

Yang **tidak** diuji di UI: tampilan di Safari/Firefox, dan mode Supabase sungguhan (tidak ada proyek yang bisa dijangkau dari sandbox).

## Hal yang belum diuji
- **Supabase sungguhan.** Lapisan REST (`publishing/supabase-db.cjs`) hanya diuji terhadap tiruan HTTP. Perilaku PostgREST yang sebenarnya belum dibuktikan.
- **Platform sungguhan.** Ketiga adapter masih BLOCKED. Tidak ada panggilan ke Instagram, TikTok, atau YouTube, dan tidak ada unggahan publik.
- **OAuth dan Vercel (Tahap B).** Belum dibangun.
- **Penjadwalan 24 jam.** Hanya diuji dengan jam palsu, belum berjalan lama.
- **Refresh token sungguhan** dan masa berlakunya (aplikasi Testing di Google kabarnya ±7 hari; belum terverifikasi).

## Cara mengulang
```
node --test "tests/*.test.cjs" "tests/*.test.mjs"
bash tests/sql/run.sh        # butuh psql dan Postgres
```
