-- 087 — Notifikasi tersimpan (Alur Klaim via Pusat, Fase 1).
--
-- Satu baris per penerima per kejadian. Ditulis hanya dari server lewat
-- service-role (tidak ada policy/grant insert untuk pengguna). Pengguna hanya
-- bisa membaca miliknya sendiri dan menandainya dibaca (kolom read_at saja).
-- Tabel masuk publikasi realtime agar pop-up muncul saat penerima online.

create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.users(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete cascade,
  type        text not null,
  title       text not null,
  body        text not null default '',
  actor_id    uuid references public.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  read_at     timestamptz
);

create index if not exists notifications_user_created_idx
  on public.notifications (user_id, created_at desc);
create index if not exists notifications_user_unread_idx
  on public.notifications (user_id) where read_at is null;

alter table public.notifications enable row level security;

drop policy if exists notifications_select_own on public.notifications;
create policy notifications_select_own on public.notifications
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists notifications_update_own on public.notifications;
create policy notifications_update_own on public.notifications
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Hak tabel: baca semua kolom, ubah hanya read_at, tanpa insert/delete.
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant all on public.notifications to service_role;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications'
  ) then
    alter publication supabase_realtime add table public.notifications;
  end if;
end
$$;
