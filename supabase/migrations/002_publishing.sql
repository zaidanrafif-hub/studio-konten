-- =====================================================================
-- 002_publishing.sql: Publishing Center (Instagram Reels, TikTok, YouTube Shorts)
--
-- Prasyarat: supabase/schema.sql sudah dijalankan.
-- Cara pakai: Supabase -> SQL Editor -> New query -> tempel seluruh file -> Run.
-- Aman dijalankan berulang kali.
--
-- Prinsip keamanan:
--  * Token akses/refresh TIDAK PERNAH ada di tabel yang bisa dibaca pengguna. Tabel
--    social_account_tokens dan oauth_states: RLS aktif, tanpa policy, hak akses dicabut.
--  * Pengguna hanya boleh MEMBACA tabel publikasi miliknya. Semua perubahan lewat fungsi
--    (security definer) yang memeriksa kepemilikan, atau lewat service_role (server/worker).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Akun sosial
-- ---------------------------------------------------------------------
create table if not exists public.social_accounts (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  platform         text not null check (platform in ('instagram', 'tiktok', 'youtube')),
  is_mock          boolean not null default false,       -- akun contoh untuk uji tanpa kredensial
  external_id      text not null,                        -- ID akun di platform
  display_name     text not null default '',
  username         text not null default '',
  avatar_url       text not null default '',
  status           text not null default 'connected' check (status in ('connected', 'expired', 'revoked', 'error')),
  scopes           text[] not null default '{}',
  capabilities     jsonb not null default '{}'::jsonb,   -- mis. pilihan privasi TikTok dari creator_info
  token_expires_at timestamptz,                          -- kapan access token habis (diperbarui otomatis sebelum publish)
  reconnect_by     timestamptz,                          -- paling lambat kapan pengguna harus menghubungkan ulang (bukan rahasia)
  connected_at     timestamptz not null default now(),
  last_checked_at  timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (user_id, platform, external_id)
);

alter table public.social_accounts add column if not exists reconnect_by timestamptz;

-- Token terpisah dan terenkripsi (AES-256-GCM, kunci di server). Tidak ada policy = tidak bisa dibaca pengguna.
create table if not exists public.social_account_tokens (
  account_id         uuid primary key references public.social_accounts (id) on delete cascade,
  access_token_enc   text not null,
  refresh_token_enc  text,
  token_type         text not null default 'Bearer',
  refresh_expires_at timestamptz,
  updated_at         timestamptz not null default now()
);

-- Status OAuth sekali pakai (perlindungan CSRF). Hanya server yang boleh menyentuhnya.
create table if not exists public.oauth_states (
  state_hash        text primary key,                    -- hash dari nilai "state"
  user_id           uuid not null references auth.users (id) on delete cascade,
  platform          text not null check (platform in ('instagram', 'tiktok', 'youtube')),
  code_verifier_enc text,
  return_to         text not null default '/',
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null default now() + interval '10 minutes',
  used_at           timestamptz
);

-- ---------------------------------------------------------------------
-- 2. Job publikasi
-- ---------------------------------------------------------------------
create table if not exists public.publishing_jobs (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  content_id      uuid not null references public.contents (id) on delete cascade,
  account_id      uuid references public.social_accounts (id) on delete set null,
  platform        text not null check (platform in ('instagram', 'tiktok', 'youtube')),
  status          text not null default 'draft'
                  check (status in ('draft', 'scheduled', 'processing', 'published', 'failed', 'cancelled')),
  payload         jsonb not null default '{}'::jsonb,    -- title, caption, description, hashtags, privacy, ai_disclosure, thumbnail_path, video_path
  scheduled_at    timestamptz,
  idempotency_key text not null default gen_random_uuid()::text,
  step            text not null default 'queued'
                  check (step in ('queued', 'uploading', 'processing_platform', 'publishing', 'done')),
  step_state      jsonb not null default '{}'::jsonb,    -- ID dari platform (upload/container/publish) agar retry melanjutkan, bukan mengulang
  attempts        int not null default 0,                -- jumlah percobaan GAGAL
  max_attempts    int not null default 5,
  next_attempt_at timestamptz not null default now(),
  pending_since   timestamptz,
  locked_at       timestamptz,
  locked_by       text,
  last_error      text,
  last_error_code text,
  published_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (user_id, idempotency_key)
);

-- Satu konten hanya boleh punya SATU job aktif per akun (mencegah dobel klik / dobel antre).
create unique index if not exists publishing_jobs_one_active
  on public.publishing_jobs (content_id, account_id)
  where status in ('draft', 'scheduled', 'processing') and account_id is not null;
create index if not exists publishing_jobs_queue_idx on public.publishing_jobs (status, scheduled_at, next_attempt_at);
create index if not exists publishing_jobs_content_idx on public.publishing_jobs (content_id, created_at desc);

drop trigger if exists publishing_jobs_set_updated_at on public.publishing_jobs;
create trigger publishing_jobs_set_updated_at before update on public.publishing_jobs
  for each row execute function public.set_updated_at();

drop trigger if exists social_accounts_set_updated_at on public.social_accounts;
create trigger social_accounts_set_updated_at before update on public.social_accounts
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- 3. Riwayat percobaan, hasil terbit, log
-- ---------------------------------------------------------------------
create table if not exists public.publishing_attempts (
  id          bigint generated always as identity primary key,
  job_id      uuid not null references public.publishing_jobs (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  attempt_no  int not null,
  step        text,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  ok          boolean,
  outcome     text check (outcome in ('published', 'pending', 'retry', 'failed')),
  error       text,
  error_code  text,
  detail      jsonb not null default '{}'::jsonb
);
create index if not exists publishing_attempts_job_idx on public.publishing_attempts (job_id, id);

create table if not exists public.published_posts (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  job_id       uuid unique references public.publishing_jobs (id) on delete set null,  -- unik: satu job = paling banyak satu postingan
  content_id   uuid not null references public.contents (id) on delete cascade,
  account_id   uuid references public.social_accounts (id) on delete set null,
  platform     text not null check (platform in ('instagram', 'tiktok', 'youtube')),
  external_id  text not null,                            -- media id / publish_id / video id
  permalink    text,
  visibility   text not null default 'unknown' check (visibility in ('public', 'private', 'unlisted', 'draft', 'unknown')),
  published_at timestamptz not null default now(),
  metadata     jsonb not null default '{}'::jsonb,
  unique (platform, external_id)
);
create index if not exists published_posts_content_idx on public.published_posts (content_id, published_at desc);

create table if not exists public.publication_logs (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  job_id     uuid references public.publishing_jobs (id) on delete cascade,
  level      text not null default 'info' check (level in ('info', 'warn', 'error')),
  message    text not null,
  data       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists publication_logs_job_idx on public.publication_logs (job_id, id);

-- ---------------------------------------------------------------------
-- 4. Row Level Security
-- ---------------------------------------------------------------------
alter table public.social_accounts       enable row level security;
alter table public.social_account_tokens enable row level security;
alter table public.oauth_states          enable row level security;
alter table public.publishing_jobs       enable row level security;
alter table public.publishing_attempts   enable row level security;
alter table public.published_posts       enable row level security;
alter table public.publication_logs      enable row level security;

drop policy if exists "accounts_select_own" on public.social_accounts;
drop policy if exists "jobs_select_own_pub" on public.publishing_jobs;
drop policy if exists "attempts_select_own" on public.publishing_attempts;
drop policy if exists "posts_select_own" on public.published_posts;
drop policy if exists "logs_select_own" on public.publication_logs;

create policy "accounts_select_own" on public.social_accounts   for select to authenticated using ((select auth.uid()) = user_id);
create policy "jobs_select_own_pub" on public.publishing_jobs   for select to authenticated using ((select auth.uid()) = user_id);
create policy "attempts_select_own" on public.publishing_attempts for select to authenticated using ((select auth.uid()) = user_id);
create policy "posts_select_own"    on public.published_posts   for select to authenticated using ((select auth.uid()) = user_id);
create policy "logs_select_own"     on public.publication_logs  for select to authenticated using ((select auth.uid()) = user_id);
-- Sengaja TIDAK ada policy untuk social_account_tokens dan oauth_states.

-- Hak akses tabel: pengguna hanya SELECT; token dan state tertutup total.
revoke all on public.social_account_tokens, public.oauth_states from anon, authenticated;
revoke all on public.social_accounts, public.publishing_jobs, public.publishing_attempts,
              public.published_posts, public.publication_logs from anon;
revoke insert, update, delete, truncate on public.social_accounts, public.publishing_jobs, public.publishing_attempts,
              public.published_posts, public.publication_logs from authenticated;
grant select on public.social_accounts, public.publishing_jobs, public.publishing_attempts,
              public.published_posts, public.publication_logs to authenticated;
grant all on public.social_accounts, public.social_account_tokens, public.oauth_states, public.publishing_jobs,
             public.publishing_attempts, public.published_posts, public.publication_logs to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Pastikan tabel lama juga bisa diakses sesuai perannya (aman bila sudah ada).
grant select, insert, update, delete on public.contents to authenticated;
grant select, insert on public.agent_runs to authenticated;
grant select, insert on public.render_jobs to authenticated;
grant all on public.contents, public.agent_runs, public.render_jobs to service_role;

-- ---------------------------------------------------------------------
-- 5. Fungsi untuk pengguna (security definer, selalu memeriksa auth.uid())
-- ---------------------------------------------------------------------

-- Hubungkan akun CONTOH (tanpa kredensial) agar seluruh alur bisa dicoba.
create or replace function public.social_connect_mock(p_platform text)
returns public.social_accounts
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  caps jsonb;
  acc public.social_accounts;
begin
  if uid is null then raise exception 'Belum masuk.'; end if;
  if p_platform not in ('instagram', 'tiktok', 'youtube') then raise exception 'Platform tidak dikenal.'; end if;

  caps := case p_platform
    when 'tiktok'    then '{"privacy_options":["SELF_ONLY"],"can_publish_public":false,"max_video_post_duration_sec":300}'::jsonb
    when 'youtube'   then '{"privacy_options":["private","unlisted","public"],"can_publish_public":true}'::jsonb
    else                  '{"can_publish_public":true}'::jsonb
  end;

  insert into public.social_accounts (user_id, platform, is_mock, external_id, display_name, username, status, scopes, capabilities, token_expires_at, last_checked_at)
  values (uid, p_platform, true, 'mock-' || p_platform, 'Akun contoh ' || initcap(p_platform), 'contoh_' || p_platform,
          'connected', array['mock'], caps, now() + interval '60 days', now())
  on conflict (user_id, platform, external_id) do update
    set status = 'connected', is_mock = true, capabilities = excluded.capabilities,
        token_expires_at = excluded.token_expires_at, last_checked_at = now()
  returning * into acc;
  return acc;
end $$;

-- Putuskan akun: batalkan job yang belum jalan, lalu hapus akun (token ikut terhapus).
create or replace function public.social_disconnect(p_account_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Belum masuk.'; end if;
  if not exists (select 1 from public.social_accounts where id = p_account_id and user_id = uid) then
    raise exception 'Akun tidak ditemukan.';
  end if;
  update public.publishing_jobs
     set status = 'cancelled', last_error = 'Akun diputuskan.', last_error_code = 'ACCOUNT'
   where account_id = p_account_id and user_id = uid and status in ('draft', 'scheduled');
  delete from public.social_accounts where id = p_account_id and user_id = uid;
end $$;

-- Buat / perbarui job. mode: 'draft' | 'schedule' | 'now'.
create or replace function public.publishing_save_job(
  p_content_id uuid, p_account_id uuid, p_payload jsonb, p_mode text, p_scheduled_at timestamptz default null)
returns public.publishing_jobs
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  acc public.social_accounts;
  existing public.publishing_jobs;
  job public.publishing_jobs;
  vpath text := p_payload ->> 'video_path';
  new_status text;
  new_when timestamptz;
begin
  if uid is null then raise exception 'Belum masuk.'; end if;
  if p_mode not in ('draft', 'schedule', 'now') then raise exception 'Mode tidak valid.'; end if;
  if p_payload is null or length(p_payload::text) > 20000 then raise exception 'Isi publikasi tidak valid atau terlalu besar.'; end if;
  if not exists (select 1 from public.contents where id = p_content_id and user_id = uid) then
    raise exception 'Konten tidak ditemukan.';
  end if;
  select * into acc from public.social_accounts where id = p_account_id and user_id = uid;
  if not found then raise exception 'Akun tidak ditemukan.'; end if;

  if p_mode <> 'draft' then
    if acc.status <> 'connected' then raise exception 'Akun % belum terhubung (status: %). Hubungkan ulang.', acc.platform, acc.status; end if;
    -- Video wajib milik konten ini: cegah pengguna menunjuk file orang lain.
    if vpath is null or vpath like '%..%' or vpath not like uid::text || '/' || p_content_id::text || '/%' then
      raise exception 'Video belum tersedia atau bukan milik konten ini. Render video dulu.';
    end if;
  end if;
  if p_mode = 'schedule' and (p_scheduled_at is null or p_scheduled_at < now() - interval '1 minute') then
    raise exception 'Pilih tanggal dan jam di masa depan.';
  end if;

  new_status := case when p_mode = 'draft' then 'draft' else 'scheduled' end;
  new_when := case p_mode when 'now' then now() else p_scheduled_at end;

  select * into existing from public.publishing_jobs
   where content_id = p_content_id and account_id = p_account_id and user_id = uid
     and status in ('draft', 'scheduled', 'processing')
   for update;

  if found then
    if existing.status = 'processing' then raise exception 'Job sedang diproses. Tunggu sampai selesai.'; end if;
    -- Bila platform sudah mulai menerbitkan, mengubah isi bisa menyebabkan postingan ganda.
    if existing.step_state ? 'publishStartedAt' or existing.step_state ? 'externalId' then
      raise exception 'Job ini sudah mulai diterbitkan dan tidak bisa diubah. Batalkan atau tunggu hasilnya.';
    end if;
    -- Isi berubah: unggahan setengah jalan (bila ada) tidak boleh dipakai lagi.
    update public.publishing_jobs
       set payload = p_payload, status = new_status, scheduled_at = new_when,
           next_attempt_at = now(), attempts = 0, last_error = null, last_error_code = null,
           step = 'queued', step_state = '{}'::jsonb, pending_since = null
     where id = existing.id
     returning * into job;
    insert into public.publication_logs (user_id, job_id, message) values (uid, job.id, 'Job diperbarui (' || p_mode || ').');
  else
    begin
      insert into public.publishing_jobs (user_id, content_id, account_id, platform, status, payload, scheduled_at)
      values (uid, p_content_id, p_account_id, acc.platform, new_status, p_payload, new_when)
      returning * into job;
    exception when unique_violation then
      raise exception 'Sudah ada job aktif untuk konten dan akun ini.';
    end;
    insert into public.publication_logs (user_id, job_id, message) values (uid, job.id, 'Job dibuat (' || p_mode || ').');
  end if;
  return job;
end $$;

create or replace function public.publishing_cancel_job(p_job_id uuid)
returns public.publishing_jobs
language plpgsql security definer set search_path = public, pg_temp
as $$
declare uid uuid := auth.uid(); job public.publishing_jobs;
begin
  if uid is null then raise exception 'Belum masuk.'; end if;
  select * into job from public.publishing_jobs where id = p_job_id and user_id = uid for update;
  if not found then raise exception 'Job tidak ditemukan.'; end if;
  if job.status = 'processing' then raise exception 'Job sedang diproses dan tidak bisa dibatalkan.'; end if;
  if job.status in ('published', 'cancelled') then raise exception 'Job sudah %.', job.status; end if;
  update public.publishing_jobs set status = 'cancelled' where id = job.id returning * into job;
  insert into public.publication_logs (user_id, job_id, level, message) values (uid, job.id, 'info', 'Job dibatalkan pengguna.');
  return job;
end $$;

-- Coba lagi job yang gagal. step_state dipertahankan: percobaan ulang MELANJUTKAN, tidak mengulang dari nol.
create or replace function public.publishing_retry_job(p_job_id uuid)
returns public.publishing_jobs
language plpgsql security definer set search_path = public, pg_temp
as $$
declare uid uuid := auth.uid(); job public.publishing_jobs;
begin
  if uid is null then raise exception 'Belum masuk.'; end if;
  select * into job from public.publishing_jobs where id = p_job_id and user_id = uid for update;
  if not found then raise exception 'Job tidak ditemukan.'; end if;
  if job.status <> 'failed' then raise exception 'Hanya job yang gagal yang bisa dicoba lagi.'; end if;
  update public.publishing_jobs
     set status = 'scheduled', attempts = 0, scheduled_at = now(), next_attempt_at = now(),
         last_error = null, last_error_code = null, pending_since = null
   where id = job.id returning * into job;
  insert into public.publication_logs (user_id, job_id, message) values (uid, job.id, 'Pengguna meminta coba lagi.');
  return job;
end $$;

-- ---------------------------------------------------------------------
-- 6. Fungsi untuk worker (hanya service_role)
-- ---------------------------------------------------------------------

-- Ambil SATU job yang siap, atomik (FOR UPDATE SKIP LOCKED): dua worker tidak akan mengambil job yang sama.
-- Siap = dijadwalkan dan waktunya tiba | sedang menunggu platform dan waktunya cek | terkunci terlalu lama (worker mati).
create or replace function public.publishing_claim_job(p_worker text, p_stale_minutes int default 15)
returns setof public.publishing_jobs
language plpgsql security definer set search_path = public, pg_temp
as $$
declare j public.publishing_jobs;
begin
  select * into j from public.publishing_jobs
   where (status = 'scheduled'  and coalesce(scheduled_at, created_at) <= now() and next_attempt_at <= now())
      or (status = 'processing' and locked_at is null and next_attempt_at <= now())
      or (status = 'processing' and locked_at < now() - make_interval(mins => p_stale_minutes))
   order by coalesce(scheduled_at, created_at)
   for update skip locked
   limit 1;
  if not found then return; end if;
  update public.publishing_jobs
     set status = 'processing', locked_at = now(), locked_by = p_worker
   where id = j.id returning * into j;
  return next j;
end $$;

-- Setelah terbit: tandai konten sebagai "Terupload" di papan.
create or replace function public.publishing_job_published()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if new.status = 'published' and old.status is distinct from 'published' then
    update public.contents
       set status = 'terupload',
           publish_date = coalesce(publish_date, (coalesce(new.published_at, now()) at time zone 'Asia/Jakarta')::date)
     where id = new.content_id and status <> 'terupload';
  end if;
  return new;
end $$;

drop trigger if exists publishing_jobs_after_published on public.publishing_jobs;
create trigger publishing_jobs_after_published after update of status on public.publishing_jobs
  for each row execute function public.publishing_job_published();

-- ---------------------------------------------------------------------
-- 7. Hak eksekusi fungsi
-- ---------------------------------------------------------------------
revoke all on function public.social_connect_mock(text) from public, anon;
revoke all on function public.social_disconnect(uuid) from public, anon;
revoke all on function public.publishing_save_job(uuid, uuid, jsonb, text, timestamptz) from public, anon;
revoke all on function public.publishing_cancel_job(uuid) from public, anon;
revoke all on function public.publishing_retry_job(uuid) from public, anon;
revoke all on function public.publishing_claim_job(text, int) from public, anon, authenticated;
revoke all on function public.publishing_job_published() from public, anon, authenticated;

grant execute on function public.social_connect_mock(text) to authenticated;
grant execute on function public.social_disconnect(uuid) to authenticated;
grant execute on function public.publishing_save_job(uuid, uuid, jsonb, text, timestamptz) to authenticated;
grant execute on function public.publishing_cancel_job(uuid) to authenticated;
grant execute on function public.publishing_retry_job(uuid) to authenticated;
grant execute on function public.publishing_claim_job(text, int) to service_role;
