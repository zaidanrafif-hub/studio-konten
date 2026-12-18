-- 004_security_hardening.sql
-- Sudah dijalankan ke Supabase (blyrlxgucsfypjscmotc) pada 2026-12-18.

-- Fungsi bawaan Supabase tidak boleh dipanggil lewat API publik.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;

-- Kunci search_path agar fungsi trigger tidak bisa dibajak.
alter function public.set_updated_at() set search_path = '';

-- Fungsi publikasi hanya untuk pengguna yang sudah masuk (dicek di dalam fungsi lewat auth.uid()).
revoke execute on function public.publishing_save_job(uuid, uuid, jsonb, text, timestamptz) from anon;
revoke execute on function public.publishing_cancel_job(uuid) from anon;
revoke execute on function public.publishing_retry_job(uuid) from anon;
revoke execute on function public.social_connect_mock(text) from anon;
revoke execute on function public.social_disconnect(uuid) from anon;
