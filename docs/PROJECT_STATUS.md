# Status Proyek

Terakhir diperbarui: 26 Nov 2026.

## Ringkasan
Publishing Center sudah menjadi bagian dari langkah **Publikasi** (tidak ada UI terpisah). Mesin publikasi, worker, dan pengujiannya sudah jalan. Yang masih BLOCKED adalah integrasi platform sungguhan, yang membutuhkan kredensial dan persetujuan dari Meta, TikTok, dan Google.

## Tahap
| Tahap | Isi | Status |
|---|---|---|
| A | Mesin, worker, database, UI, akun contoh, pengujian | **Selesai** (diuji; lihat TESTING_REPORT.md) |
| B | OAuth (`api/social/*`), state anti-CSRF, enkripsi token di server, deploy Vercel | Belum dimulai |
| C | Adapter Instagram, TikTok, YouTube sungguhan | **BLOCKED — CREDENTIALS/APPROVAL REQUIRED** |

## Yang sudah ada
- Migrasi `002_publishing.sql` (idempoten, RLS, fungsi, trigger).
- `publishing/`: `engine.cjs`, `vault.cjs`, `rules.cjs`, `errors.cjs`, `limits.json`, `supabase-db.cjs`, `providers/` (mock + 3 BLOCKED).
- `worker/publish.mjs` dan perubahan `render.mjs` (AAC 48 kHz stereo, GOP 2 dtk).
- `js/publishing.js` (UI), `js/store.js` (demo + Supabase), `js/studio.js` (langkah Publikasi), `css/style.css`.
- Dokumentasi di `docs/`.

## Yang belum
1. Jalankan `supabase/migrations/002_publishing.sql` di Supabase SQL Editor.
2. Tahap B: endpoint OAuth dan deploy Vercel.
3. Tahap C: adapter sungguhan (menunggu kredensial).
4. Uji terhadap Supabase sungguhan.
5. Penjadwalan yang lebih andal (worker di server yang selalu hidup).

## Risiko dan batasan
- Penjadwalan bergantung pada worker yang menyala.
- Satu `TOKEN_ENCRYPTION_KEY` untuk semua akun. Jika hilang, semua harus dihubungkan ulang.
- Klaim YouTube belum pasti (lihat SOCIAL_API_SETUP.md).
- Sebagian aturan platform belum terverifikasi (ditandai di `publishing/limits.json` dan di setiap adapter).
