# Arsitektur Publishing Center

## Gambaran
```
Browser (js/publishing.js)
   │  RPC / SELECT terbatas (anon key + login pengguna)
   ▼
Supabase Postgres ── publishing_jobs, publishing_attempts, published_posts, publication_logs
   │  ▲                       (RLS: pengguna hanya bisa BACA miliknya)
   │  │ publishing_claim_job (service_role, FOR UPDATE SKIP LOCKED)
   ▼  │
Worker (worker/publish.mjs, Node, service_role)
   └─ publishing/engine.cjs  → adapter (publishing/providers/*)
        mock.cjs (uji & akun contoh)   instagram/tiktok/youtube.cjs (BLOCKED)
```

## Prinsip keamanan
- Token akun (`social_account_tokens`) tidak bisa dibaca atau ditulis pengguna biasa (RLS aktif tanpa policy, hak akses dicabut).
- Token dienkripsi AES-256-GCM dengan `TOKEN_ENCRYPTION_KEY` di server. Ciphertext terikat ke ID akun (AAD), jadi baris yang dipindah ke akun lain tidak bisa dibuka.
- Browser hanya menerima data tampilan (nama, status, masa berlaku). Tidak ada token atau client secret di frontend.
- `service_role` hanya ada di `worker/.env` (tidak di-commit, tidak di Vercel, tidak di browser).
- Video harus berada di `<user_id>/<content_id>/` milik konten tersebut. Dicek di fungsi SQL dan di worker, karena service_role melewati RLS.

## Status job
`draft → scheduled → processing → published`, atau `failed` / `cancelled`.
Tahap di dalam `processing`: `queued → uploading → processing_platform → publishing → done`.
"Menunggu platform memproses" berstatus `processing` dan **tidak** dihitung sebagai percobaan gagal.

## Keandalan
- **Idempoten.** ID dari platform (uploadId, externalId, publishStartedAt) disimpan di `step_state` segera setelah diterima. Percobaan ulang melanjutkan dari tahap terakhir.
- **Satu job = satu postingan.** `published_posts` unik per `job_id`. Indeks parsial memastikan satu job aktif per konten + akun.
- **Rekonsiliasi.** Jika publish terputus setelah platform menerima, adapter memeriksa dulu sebelum mengirim lagi. Diuji di `tests/engine.test.cjs` dengan `failPublishAfterAccept`.
- **Retry.** Backoff eksponensial mulai 30 dtk, naik dua kali lipat, maksimal 1 jam, jitter ±20%, maksimal 5 percobaan. `retryAfterSec` dari platform dipakai bila ada.
- **Klaim job.** `FOR UPDATE SKIP LOCKED`. Kunci basi (>15 menit) diambil alih, jadi worker yang mati tidak menahan job selamanya.
- **Batas waktu.** Menunggu platform lebih dari 45 menit menjadi `TIMEOUT`.
- **Token.** Diperbarui sekali per percobaan, baik karena hampir habis maupun ditolak 401. Jika tetap ditolak, akun ditandai `expired` dan pengguna diminta menghubungkan ulang.

## Penjadwalan
Vercel Hobby hanya mendukung cron harian, jadi penjadwalan dilakukan worker. Job terjadwal terbit bila worker sedang berjalan. Jika laptop mati, job menunggu. Untuk produksi, jalankan worker di server yang selalu hidup.

## Alur data video
1. Worker mengunduh video dari bucket privat `konten-aset` (service_role), sekali per job.
2. `ffprobe` membaca durasi, resolusi, fps, dan codec audio.
3. `publishing/rules.cjs` memvalidasi terhadap aturan platform (`publishing/limits.json`).
4. Adapter menerima URL bertanda tangan berwaktu terbatas bila platform perlu menarik video sendiri.

## Mode demo (browser tanpa Supabase)
`js/store.js` mensimulasikan seluruh antrean di localStorage. Simulasi ini hanya meniru urutan status dan aturan dasar. Tidak ada postingan dibuat. Setiap hasil diberi label "Simulasi".
