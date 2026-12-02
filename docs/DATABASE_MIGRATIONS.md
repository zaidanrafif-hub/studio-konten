# Migrasi Database

Urutan yang harus dijalankan di Supabase SQL Editor:
1. `supabase/schema.sql`: tabel awal (sudah dijalankan).
2. `supabase/migrations/002_publishing.sql`: **belum dijalankan** di proyek Supabase kamu.

## Isi migrasi 002
- Tabel: `social_accounts`, `social_account_tokens`, `oauth_states`, `publishing_jobs`, `publishing_attempts`, `published_posts`, `publication_logs`.
- Kolom `social_accounts.reconnect_by`: kapan akun harus dihubungkan ulang. Bisa dibaca pengguna, tidak bisa ditulis.
- RLS: pengguna hanya bisa membaca miliknya. Token dan `oauth_states` tertutup total.
- Fungsi (security definer, memeriksa `auth.uid()`): `social_connect_mock`, `social_disconnect`, `publishing_save_job`, `publishing_cancel_job`, `publishing_retry_job`.
- Fungsi khusus worker (hanya service_role): `publishing_claim_job`.
- Trigger `publishing_job_published`: saat job terbit, `contents.status` menjadi `terupload` dan `publish_date` diisi (zona Asia/Jakarta).

## Keamanan migrasi
- Idempoten: aman dijalankan dua kali (sudah diuji).
- Tidak menghapus data atau tabel yang sudah ada.

## Cara menjalankan
1. Buka Supabase → SQL Editor → New query.
2. Tempel isi `supabase/migrations/002_publishing.sql`.
3. Klik Run. Hasil "Success. No rows returned" itu normal.

## Uji
`tests/sql/run.sh` menjalankan migrasi di Postgres 16 lokal dengan stub Supabase (`auth.uid()`, role `authenticated`/`service_role`) dan menguji RLS, grant, ownership, validasi jadwal, satu job aktif per konten+akun, klaim dengan `SKIP LOCKED`, dan perlindungan terhadap perubahan job yang sudah mulai terbit.
Ini **bukan** pengujian terhadap Supabase sungguhan.
