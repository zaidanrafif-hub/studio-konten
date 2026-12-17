-- Sampah untuk konten: hapus sementara (deleted_at diisi) lalu bisa dipulihkan atau dihapus permanen.
-- Aman dijalankan ulang. Tidak mengubah baris lama.
alter table public.contents add column if not exists deleted_at timestamptz;
create index if not exists contents_deleted_at_idx on public.contents (deleted_at);
