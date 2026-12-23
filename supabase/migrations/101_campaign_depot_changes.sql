-- 101: Isian Depo pada SKP — Fase 8 (plans/plan-depo-skp.md)
-- "Ubah Depo" oleh admin/superadmin pada SKP berstatus apa pun, dengan catatan.
-- (Nomor 100 hanya dipakai berkas tes Fase 5.)
--
-- Isi:
--   1. Tabel campaign_depot_changes: SKP, pelaku, waktu, nama depo sebelum dan
--      sesudah. Disimpan sebagai teks nama, bukan id, supaya catatan tetap
--      terbaca walau depo berganti nama. Daftar kosong = "Semua depo".
--   2. RLS: baca mengikuti hak baca SKP. Tidak ada jalur tulis langsung;
--      catatan hanya lahir dari fungsi di butir 3.
--   3. Fungsi change_campaign_depots: mengganti depo SKP dan mencatatnya dalam
--      satu operasi. Tidak menyentuh baris campaigns, jadi status, approval,
--      dan trigger campaigns tidak ikut berjalan. Trigger campaign_depots_guard
--      (099) tetap memeriksa distributor, region, dan status aktif depo.
--
-- Bergantung pada migrasi 099. WAJIB dijalankan SEBELUM push aplikasi Fase 8:
-- tombol "Ubah Depo" memanggil change_campaign_depots. Aman untuk aplikasi lama.

-- ============================================================
-- 1. TABEL
-- ============================================================

create table if not exists public.campaign_depot_changes (
  id           uuid primary key default gen_random_uuid(),
  campaign_id  uuid not null references public.campaigns(id) on delete cascade,
  actor_id     uuid references public.users(id) on delete set null,
  before_names text[] not null,
  after_names  text[] not null,
  created_at   timestamptz not null default now()
);

create index if not exists campaign_depot_changes_campaign_id_idx
  on public.campaign_depot_changes (campaign_id, created_at desc);

-- ============================================================
-- 2. RLS
-- ============================================================

alter table public.campaign_depot_changes enable row level security;

-- Subquery ke campaigns ikut tersaring RLS campaigns: yang tidak bisa melihat
-- SKP tidak bisa melihat catatannya.
drop policy if exists "campaign_depot_changes_select" on public.campaign_depot_changes;
create policy "campaign_depot_changes_select"
  on public.campaign_depot_changes for select to authenticated
  using (exists (select 1 from public.campaigns c where c.id = campaign_depot_changes.campaign_id));

revoke all on public.campaign_depot_changes from anon, authenticated;
grant select on public.campaign_depot_changes to authenticated;
grant all on public.campaign_depot_changes to service_role;

-- ============================================================
-- 3. UBAH DEPO + CATATAN
-- ============================================================
-- p_depot_ids = daftar depo sesudah disimpan; kosong = semua depo.
-- Mengembalikan true bila depo berubah (dan tercatat), false bila tidak ada
-- perubahan (tidak dicatat).

create or replace function public.change_campaign_depots(
  p_campaign_id uuid,
  p_depot_ids   uuid[]
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_distributor_id uuid;
  v_before         text[];
  v_after          text[];
  v_removed        integer;
  v_added          integer;
begin
  if not exists (
    select 1 from public.users u
     where u.id = auth.uid()
       and u.role in ('admin', 'superadmin')
       and u.is_active = true
  ) then
    raise exception 'Hanya admin yang dapat mengubah depo SKP'
      using errcode = 'insufficient_privilege';
  end if;
  if p_depot_ids is null or array_position(p_depot_ids, null) is not null then
    raise exception 'Daftar depo tidak valid' using errcode = 'check_violation';
  end if;

  -- Dikunci: dua penyimpanan bersamaan berurutan, sehingga "sebelum" pada
  -- catatan kedua = "sesudah" pada catatan pertama.
  select c.distributor_id into v_distributor_id
    from public.campaigns c where c.id = p_campaign_id for update;
  if not found then
    raise exception 'SKP tidak ditemukan' using errcode = 'no_data_found';
  end if;
  if v_distributor_id is null then
    raise exception 'SKP tanpa distributor tidak boleh punya depo'
      using errcode = 'check_violation';
  end if;

  select coalesce(array_agg(d.name order by lower(d.name)), '{}') into v_before
    from public.campaign_depots k
    join public.distributor_depots d on d.id = k.depot_id
   where k.campaign_id = p_campaign_id;

  delete from public.campaign_depots
   where campaign_id = p_campaign_id and depot_id <> all (p_depot_ids);
  get diagnostics v_removed = row_count;

  -- Yang sudah terpasang dilewati, bukan disisipkan ulang: depo nonaktif yang
  -- sudah terpasang tetap sah.
  insert into public.campaign_depots (campaign_id, depot_id)
  select distinct p_campaign_id, x.depot_id
    from unnest(p_depot_ids) as x(depot_id)
   where not exists (
     select 1 from public.campaign_depots k
      where k.campaign_id = p_campaign_id and k.depot_id = x.depot_id
   );
  get diagnostics v_added = row_count;

  if v_removed + v_added = 0 then
    return false;
  end if;

  select coalesce(array_agg(d.name order by lower(d.name)), '{}') into v_after
    from public.campaign_depots k
    join public.distributor_depots d on d.id = k.depot_id
   where k.campaign_id = p_campaign_id;

  insert into public.campaign_depot_changes (campaign_id, actor_id, before_names, after_names)
    values (p_campaign_id, auth.uid(), v_before, v_after);
  return true;
end;
$$;

revoke all on function public.change_campaign_depots(uuid, uuid[]) from public, anon;
grant execute on function public.change_campaign_depots(uuid, uuid[]) to authenticated;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- supabase/tests/101_campaign_depot_changes.sql  -- harus "SEMUA LOLOS"
