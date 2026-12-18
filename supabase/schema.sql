-- Studio Konten: skema database + keamanan + penyimpanan file.
-- Cara pakai: Supabase → SQL Editor → New query → tempel seluruh isi file ini → Run.
-- Aman dijalankan berulang kali.

-- 1. Tabel konten ------------------------------------------------------------
create table if not exists public.contents (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title        text not null check (char_length(title) between 1 and 200),
  idea         text not null default '',
  script       text not null default '',
  caption      text not null default '',
  platform     text not null default 'youtube'
               check (platform in ('youtube', 'tiktok', 'instagram', 'facebook', 'lainnya')),
  status       text not null default 'ide'
               check (status in ('ide', 'naskah', 'syuting', 'editing', 'siap', 'terupload')),
  publish_date date,
  link         text not null default '',
  tags         text[] not null default '{}',
  checklist    jsonb not null default '[]'::jsonb,   -- [{ "t": "Tulis naskah", "done": true }]
  files        jsonb not null default '[]'::jsonb,   -- [{ "name", "path", "size", "type" }]
  created_at   timestamptz not null default now(),
  deleted_at   timestamptz,                              -- sampah: diisi saat dihapus sementara
  updated_at   timestamptz not null default now()
);

create index if not exists contents_user_status_idx on public.contents (user_id, status);
create index if not exists contents_user_date_idx   on public.contents (user_id, publish_date);

-- 2. updated_at terisi otomatis ----------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists contents_set_updated_at on public.contents;
create trigger contents_set_updated_at
  before update on public.contents
  for each row execute function public.set_updated_at();

-- 3. Row Level Security: setiap orang hanya bisa melihat/mengubah datanya sendiri
alter table public.contents enable row level security;

drop policy if exists "contents_select_own" on public.contents;
drop policy if exists "contents_insert_own" on public.contents;
drop policy if exists "contents_update_own" on public.contents;
drop policy if exists "contents_delete_own" on public.contents;

create policy "contents_select_own" on public.contents
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "contents_insert_own" on public.contents
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "contents_update_own" on public.contents
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "contents_delete_own" on public.contents
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 4. Storage: bucket privat untuk file (naskah, thumbnail, draft video) ---------
-- Batas 50 MB per file = batas paket gratis Supabase. Naikkan jika paketmu mengizinkan.
insert into storage.buckets (id, name, public, file_size_limit)
values ('konten-aset', 'konten-aset', false, 52428800)
on conflict (id) do nothing;

-- File disimpan di folder "<user_id>/<id_konten>/nama-file", jadi folder pertama = pemilik.
drop policy if exists "aset_select_own" on storage.objects;
drop policy if exists "aset_insert_own" on storage.objects;
drop policy if exists "aset_update_own" on storage.objects;
drop policy if exists "aset_delete_own" on storage.objects;

create policy "aset_select_own" on storage.objects
  for select to authenticated
  using (bucket_id = 'konten-aset' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "aset_insert_own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'konten-aset' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "aset_update_own" on storage.objects
  for update to authenticated
  using (bucket_id = 'konten-aset' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "aset_delete_own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'konten-aset' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- =====================================================================
-- 5. AI Media Studio: data alur kerja, riwayat agen, antrean render
-- =====================================================================

-- Seluruh hasil kerja agen (brief, riset, hook, naskah, storyboard, suara,
-- paket publikasi, metrik) disimpan sebagai satu dokumen JSON per konten.
alter table public.contents add column if not exists pipeline jsonb not null default '{}'::jsonb;

-- Riwayat setiap kali agen dijalankan (juga dipakai untuk batas harian).
create table if not exists public.agent_runs (
  id            bigint generated always as identity primary key,
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  content_id    uuid references public.contents (id) on delete set null,
  agent         text not null,
  ok            boolean not null default true,
  input_tokens  int not null default 0,
  output_tokens int not null default 0,
  note          text not null default '',
  created_at    timestamptz not null default now()
);
create index if not exists agent_runs_user_day_idx on public.agent_runs (user_id, created_at desc);

alter table public.agent_runs enable row level security;
drop policy if exists "runs_select_own" on public.agent_runs;
drop policy if exists "runs_insert_own" on public.agent_runs;
create policy "runs_select_own" on public.agent_runs for select to authenticated using ((select auth.uid()) = user_id);
create policy "runs_insert_own" on public.agent_runs for insert to authenticated with check ((select auth.uid()) = user_id);

-- Antrean render video. Web mengisi, worker (worker/render.mjs) mengerjakan.
create table if not exists public.render_jobs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  content_id  uuid not null references public.contents (id) on delete cascade,
  status      text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  spec        jsonb not null,
  output_path text,
  error       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists render_jobs_status_idx on public.render_jobs (status, created_at);
create index if not exists render_jobs_content_idx on public.render_jobs (content_id, created_at desc);

drop trigger if exists render_jobs_set_updated_at on public.render_jobs;
create trigger render_jobs_set_updated_at before update on public.render_jobs
  for each row execute function public.set_updated_at();

alter table public.render_jobs enable row level security;
drop policy if exists "jobs_select_own" on public.render_jobs;
drop policy if exists "jobs_insert_own" on public.render_jobs;
create policy "jobs_select_own" on public.render_jobs for select to authenticated using ((select auth.uid()) = user_id);
create policy "jobs_insert_own" on public.render_jobs for insert to authenticated
  with check ((select auth.uid()) = user_id and exists (select 1 from public.contents c where c.id = content_id and c.user_id = (select auth.uid())));
-- Worker memakai service_role key (melewati RLS), jadi tidak butuh policy update.
