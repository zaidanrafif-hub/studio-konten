# Menyiapkan API Platform (Instagram, TikTok, YouTube)

**Status saat ini: BLOCKED — CREDENTIALS/APPROVAL REQUIRED.** Tidak ada aplikasi developer yang sudah dibuat atau disetujui untuk proyek ini. Adapter sungguhan hanya melempar galat BLOCKED dan tidak pernah memanggil API. Selama itu, gunakan **akun contoh** untuk menguji seluruh alur.

Sebelum mulai, perlu: domain HTTPS yang sudah di-deploy (untuk OAuth redirect), dan `SUPABASE_SERVICE_ROLE_KEY` di sisi server. Tahap B (endpoint OAuth `api/social/*`) belum dibangun.

## Instagram Reels
- Butuh akun Instagram **profesional** (Bisnis atau Kreator) yang terhubung ke Halaman Facebook.
- Buat aplikasi di Meta for Developers, tambahkan produk Instagram, lalu minta izin publish konten. Izin ini perlu App Review.
- Tidak semua akun bisa memposting lewat API. Akun pribadi tidak didukung.
- Alur API: buat container REELS → cek status sampai FINISHED → `media_publish`.
- Terverifikasi di dokumentasi (dibaca 25 Nov 2026): 3–90 dtk, 9:16, minimal 540×960, 24–60 fps, H.264, AAC 48 kHz, 50 posting per 24 jam, container kedaluwarsa 24 jam.
- **Belum terverifikasi**: nama izin yang tepat dan versi Graph API. Cek saat membangun adapter.

## TikTok
- Daftar sebagai developer, buat aplikasi, dan aktifkan produk Content Posting API (Direct Post).
- **Aplikasi yang belum lolos audit hanya bisa memposting PRIVAT.** Aplikasi harus diaudit untuk bisa posting publik. Aplikasi ini memakai `can_publish_public=false` pada akun contoh untuk meniru perilaku ini.
- Pilihan privasi diambil dari `creator_info`. Tidak ada nilai bawaan.
- Caption maksimal 2200 karakter. Status publish dicek lewat `/v2/post/publish/status/fetch/`.
- **Belum terverifikasi**: aturan chunk untuk FILE_UPLOAD dan bidang penanda konten AI (`is_aigc`).

## YouTube Shorts
- Buat proyek di Google Cloud Console, aktifkan YouTube Data API v3, dan buat kredensial OAuth.
- Layar persetujuan OAuth dengan scope `youtube.upload`.
- Kuota: 100 panggilan per hari. Upload memakai 1 unit dari bucket "Video Uploads".
- **Koreksi atas klaim sebelumnya:** saya sempat menulis bahwa proyek yang belum diverifikasi dibatasi ke privat dan hanya bisa upload beberapa kali per hari. Halaman resmi yang saya baca menyatakan sebaliknya: unggahan dari proyek belum diverifikasi **tidak** dibatasi ke privat. Sumber lain bisa berbeda, jadi periksa dengan proyek Google sungguhan sebelum produksi.
- Bidang `status.containsSyntheticMedia` dipakai untuk penanda konten AI.

## Langkah setelah kredensial tersedia
1. Simpan `*_CLIENT_ID` dan `*_CLIENT_SECRET` di Vercel (Environment Variables), **bukan** di kode.
2. Bangun endpoint OAuth di `api/social/` (Tahap B) dengan `state` acak, CSRF, dan token dienkripsi lewat `publishing/vault.cjs`.
3. Ganti adapter BLOCKED di `publishing/providers/` dengan implementasi sungguhan, satu per platform.
4. Uji dengan akun uji dan video pendek **atas persetujuan pengguna**. Jangan melakukan unggahan publik untuk pengujian.
