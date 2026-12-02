-- Uji keamanan dan perilaku migrasi 002_publishing.sql di Postgres.
-- Jalankan lewat tests/sql/run.sh. Berhenti pada kegagalan pertama.
\set ON_ERROR_STOP on
\set QUIET on

-- Pembantu (schema biasa, bukan pg_temp, supaya bisa dipanggil setelah SET ROLE).
create schema if not exists testutil;
grant usage on schema testutil to public;
-- Pastikan sebuah perintah GAGAL dengan pesan tertentu.
create or replace function testutil.expect_error(q text, pattern text) returns void language plpgsql as $$
begin
  begin
    execute q;
  exception when others then
    if sqlerrm ~* pattern then return; end if;
    raise exception 'GAGAL: error tidak sesuai. Diharapkan /%/, dapat: %', pattern, sqlerrm;
  end;
  raise exception 'GAGAL: perintah seharusnya ditolak: %', q;
end $$;
create or replace function testutil.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not cond then raise exception 'GAGAL: %', msg; end if; end $$;

-- Data awal (sebagai superuser)
insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-000000000001', 'a@x'), ('bbbbbbbb-0000-0000-0000-000000000002', 'b@x');
insert into public.contents (id, user_id, title) values
  ('a1a1a1a1-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Konten A'),
  ('b2b2b2b2-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'Konten B');

-- ===== Sebagai pengguna A =====
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000001', false);

-- Akun contoh
select id as ig_acc from public.social_connect_mock('instagram') \gset
select id as tt_acc from public.social_connect_mock('tiktok') \gset
select testutil.ok((select count(*) from public.social_accounts) = 2, 'A harus punya 2 akun');
select testutil.ok((select count(*) from public.social_connect_mock('instagram') where id = :'ig_acc'::uuid) = 1, 'connect dua kali tidak membuat duplikat');
select testutil.ok((select count(*) from public.social_accounts) = 2, 'tetap 2 akun');
select testutil.ok((select capabilities->'privacy_options'->>0 from public.social_accounts where id = :'tt_acc'::uuid) = 'SELF_ONLY', 'TikTok contoh hanya SELF_ONLY');

-- Token tidak bisa dibaca / ditulis pengguna
select testutil.expect_error('select * from public.social_account_tokens', 'permission denied');
select testutil.expect_error('select * from public.oauth_states', 'permission denied');
select testutil.expect_error($q$insert into public.social_account_tokens (account_id, access_token_enc) values ('$q$ || :'ig_acc' || $q$', 'x')$q$, 'permission denied');

-- Tabel yang bisa dibaca pengguna tidak boleh punya kolom rahasia; penanda "hubungkan ulang" boleh dibaca tapi tidak ditulis
select testutil.ok(not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'social_accounts' and column_name ~ '(access|refresh|secret|password)'), 'social_accounts tidak punya kolom rahasia');
select testutil.ok((select count(*) from (select reconnect_by from public.social_accounts) s) = 2, 'reconnect_by bisa dibaca pengguna');
select testutil.expect_error($q$update public.social_accounts set reconnect_by = now()$q$, 'permission denied');

-- Pengguna tidak bisa menulis langsung ke tabel publikasi
select testutil.expect_error($q$insert into public.publishing_jobs (content_id, platform, status) values ('a1a1a1a1-0000-0000-0000-000000000001', 'instagram', 'published')$q$, 'permission denied');
select testutil.expect_error($q$update public.social_accounts set status = 'connected' where true$q$, 'permission denied');
select testutil.expect_error($q$delete from public.published_posts$q$, 'permission denied');
select testutil.expect_error($q$insert into public.published_posts (user_id, content_id, platform, external_id) values ('aaaaaaaa-0000-0000-0000-000000000001', 'a1a1a1a1-0000-0000-0000-000000000001', 'instagram', 'x')$q$, 'permission denied');

-- Draf tanpa video boleh
select id as job1 from public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', :'ig_acc'::uuid, '{"caption":"halo"}', 'draft') \gset
select testutil.ok((select status from public.publishing_jobs where id = :'job1'::uuid) = 'draft', 'status draft');

-- Jadwal/langsung tanpa video ditolak; video milik orang lain ditolak; path traversal ditolak
select testutil.expect_error($q$select public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', '$q$ || :'ig_acc' || $q$', '{}', 'now')$q$, 'Video belum tersedia');
select testutil.expect_error($q$select public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', '$q$ || :'ig_acc' || $q$', '{"video_path":"bbbbbbbb-0000-0000-0000-000000000002/b2b2b2b2-0000-0000-0000-000000000002/video.mp4"}', 'now')$q$, 'Video belum tersedia');
select testutil.expect_error($q$select public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', '$q$ || :'ig_acc' || $q$', '{"video_path":"aaaaaaaa-0000-0000-0000-000000000001/a1a1a1a1-0000-0000-0000-000000000001/../x.mp4"}', 'now')$q$, 'Video belum tersedia');
-- Jadwal di masa lalu ditolak
select testutil.expect_error($q$select public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', '$q$ || :'ig_acc' || $q$', '{"video_path":"aaaaaaaa-0000-0000-0000-000000000001/a1a1a1a1-0000-0000-0000-000000000001/v.mp4"}', 'schedule', now() - interval '1 day')$q$, 'masa depan');

-- Jadwal valid memperbarui job yang sama (tidak membuat duplikat)
select id as job1b from public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', :'ig_acc'::uuid,
  '{"caption":"halo","video_path":"aaaaaaaa-0000-0000-0000-000000000001/a1a1a1a1-0000-0000-0000-000000000001/v.mp4"}', 'schedule', now() + interval '2 hours') \gset
select testutil.ok(:'job1' = :'job1b', 'jadwal memperbarui job yang sama');
select testutil.ok((select count(*) from public.publishing_jobs) = 1, 'masih satu job');
select testutil.ok((select status from public.publishing_jobs where id = :'job1'::uuid) = 'scheduled', 'status scheduled');

-- Dobel klik "publish sekarang" tidak membuat job kedua
select id as job1c from public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', :'ig_acc'::uuid,
  '{"video_path":"aaaaaaaa-0000-0000-0000-000000000001/a1a1a1a1-0000-0000-0000-000000000001/v.mp4"}', 'now') \gset
select id as job1d from public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', :'ig_acc'::uuid,
  '{"video_path":"aaaaaaaa-0000-0000-0000-000000000001/a1a1a1a1-0000-0000-0000-000000000001/v.mp4"}', 'now') \gset
select testutil.ok(:'job1c' = :'job1d' and (select count(*) from public.publishing_jobs) = 1, 'dobel klik = satu job');

-- Job kedua untuk TikTok (akun lain) dijadwalkan nanti
select id as job2 from public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', :'tt_acc'::uuid,
  '{"video_path":"aaaaaaaa-0000-0000-0000-000000000001/a1a1a1a1-0000-0000-0000-000000000001/v.mp4"}', 'schedule', now() + interval '3 hours') \gset

-- ===== Sebagai pengguna B: tidak bisa melihat atau mengubah milik A =====
select set_config('request.jwt.claim.sub', 'bbbbbbbb-0000-0000-0000-000000000002', false);
select testutil.ok((select count(*) from public.social_accounts) = 0, 'B tidak melihat akun A');
select testutil.ok((select count(*) from public.publishing_jobs) = 0, 'B tidak melihat job A');
select testutil.ok((select count(*) from public.publication_logs) = 0, 'B tidak melihat log A');
select testutil.expect_error($q$select public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', '$q$ || :'ig_acc' || $q$', '{}', 'draft')$q$, 'Konten tidak ditemukan');
select testutil.expect_error($q$select public.publishing_cancel_job('$q$ || :'job1' || $q$')$q$, 'Job tidak ditemukan');
select testutil.expect_error($q$select public.social_disconnect('$q$ || :'ig_acc' || $q$')$q$, 'Akun tidak ditemukan');
-- Fungsi worker tidak boleh dipanggil pengguna
select testutil.expect_error($q$select * from public.publishing_claim_job('hacker')$q$, 'permission denied');

-- ===== Sebagai worker (service_role) =====
reset role;
select set_config('request.jwt.claim.sub', '', false);
set role service_role;

-- job1 (publish sekarang) siap; job2 (3 jam lagi) belum
select id as claimed from public.publishing_claim_job('worker-1') \gset
select testutil.ok(:'claimed' = :'job1', 'worker mengambil job yang siap');
select testutil.ok((select status from public.publishing_jobs where id = :'job1'::uuid) = 'processing', 'job menjadi processing');
select testutil.ok((select count(*) from public.publishing_claim_job('worker-2')) = 0, 'job terjadwal masa depan tidak diambil, job processing tidak diambil dua kali');

-- Job terkunci terlalu lama (worker mati) diambil ulang
update public.publishing_jobs set locked_at = now() - interval '30 minutes' where id = :'job1'::uuid;
select testutil.ok((select count(*) from public.publishing_claim_job('worker-2')) = 1, 'job macet diambil ulang');

-- Menunggu platform: processing + locked_at null + next_attempt_at di masa depan = belum diambil; setelah waktunya = diambil
update public.publishing_jobs set locked_at = null, next_attempt_at = now() + interval '1 hour' where id = :'job1'::uuid;
select testutil.ok((select count(*) from public.publishing_claim_job('w')) = 0, 'menunggu platform belum waktunya');
update public.publishing_jobs set next_attempt_at = now() - interval '1 second' where id = :'job1'::uuid;
select testutil.ok((select count(*) from public.publishing_claim_job('w')) = 1, 'menunggu platform sudah waktunya');

-- Retry dengan backoff: scheduled tetapi next_attempt_at di masa depan = tidak diambil
update public.publishing_jobs set status = 'scheduled', locked_at = null, next_attempt_at = now() + interval '5 minutes' where id = :'job1'::uuid;
select testutil.ok((select count(*) from public.publishing_claim_job('w')) = 0, 'backoff dihormati');
update public.publishing_jobs set next_attempt_at = now() where id = :'job1'::uuid;

-- Satu job = paling banyak satu postingan
update public.publishing_jobs set status = 'processing' where id = :'job1'::uuid;
insert into public.published_posts (user_id, job_id, content_id, account_id, platform, external_id, permalink, visibility)
  values ('aaaaaaaa-0000-0000-0000-000000000001', :'job1'::uuid, 'a1a1a1a1-0000-0000-0000-000000000001', :'ig_acc'::uuid, 'instagram', 'media-1', 'https://example.test/p/1', 'public');
select testutil.expect_error($q$insert into public.published_posts (user_id, job_id, content_id, platform, external_id) values ('aaaaaaaa-0000-0000-0000-000000000001', '$q$ || :'job1' || $q$', 'a1a1a1a1-0000-0000-0000-000000000001', 'instagram', 'media-2')$q$, 'duplicate key');

-- Setelah status published, konten otomatis menjadi "terupload" dan tanggal terisi
update public.publishing_jobs set status = 'published', published_at = now() where id = :'job1'::uuid;
select testutil.ok((select status from public.contents where id = 'a1a1a1a1-0000-0000-0000-000000000001') = 'terupload', 'konten menjadi terupload');
select testutil.ok((select publish_date from public.contents where id = 'a1a1a1a1-0000-0000-0000-000000000001') is not null, 'tanggal tayang terisi');

-- Dua job aktif untuk konten+akun yang sama ditolak di tingkat database
select testutil.expect_error($q$insert into public.publishing_jobs (user_id, content_id, account_id, platform, status) values
  ('aaaaaaaa-0000-0000-0000-000000000001','a1a1a1a1-0000-0000-0000-000000000001','$q$ || :'tt_acc' || $q$','tiktok','scheduled')$q$, 'duplicate key');

-- ===== Kembali ke A: batalkan, coba lagi, putuskan akun =====
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000001', false);
select testutil.ok((select count(*) from public.published_posts) = 1, 'A melihat postingan miliknya');
select testutil.expect_error($q$select public.publishing_cancel_job('$q$ || :'job1' || $q$')$q$, 'sudah published');
select testutil.expect_error($q$select public.publishing_retry_job('$q$ || :'job2' || $q$')$q$, 'yang gagal');
select testutil.ok((select status from public.publishing_cancel_job(:'job2'::uuid)) = 'cancelled', 'A membatalkan job terjadwal');

reset role; set role service_role;
update public.publishing_jobs set status = 'failed', last_error = 'x', attempts = 5 where id = :'job2'::uuid;
set role authenticated; select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000001', false);
select testutil.ok((select status || ':' || attempts::text from public.publishing_retry_job(:'job2'::uuid)) = 'scheduled:0', 'retry mengembalikan ke scheduled dan reset percobaan');
-- Mengubah job yang sudah setengah jalan: unggahan lama dibuang; bila sudah mulai terbit, ditolak
reset role; set role service_role;
update public.publishing_jobs set step_state = '{"uploadId":"up_1"}', step = 'uploading' where id = :'job2'::uuid;
set role authenticated; select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000001', false);
select public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', :'tt_acc'::uuid, '{"caption":"baru"}', 'draft');
select testutil.ok((select step_state = '{}'::jsonb and step = 'queued' and status = 'draft' from public.publishing_jobs where id = :'job2'::uuid), 'mengubah isi mereset unggahan setengah jalan');
reset role; set role service_role;
update public.publishing_jobs set step_state = '{"uploadId":"up_1","publishStartedAt":"2026-01-01T00:00:00Z"}' where id = :'job2'::uuid;
set role authenticated; select set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000001', false);
select testutil.expect_error($q$select public.publishing_save_job('a1a1a1a1-0000-0000-0000-000000000001', '$q$ || :'tt_acc' || $q$', '{"caption":"x"}', 'draft')$q$, 'sudah mulai diterbitkan');

select public.social_disconnect(:'tt_acc'::uuid);
select testutil.ok((select count(*) from public.social_accounts) = 1, 'akun TikTok terhapus');
select testutil.ok((select status from public.publishing_jobs where id = :'job2'::uuid) = 'cancelled', 'job aktif dibatalkan saat akun diputuskan');

\echo SEMUA UJI SQL LULUS
