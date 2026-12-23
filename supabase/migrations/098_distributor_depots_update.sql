-- 098: Isian Depo pada SKP — Fase 2 (plans/plan-depo-skp.md)
-- Ganti nama dan nonaktif/aktif depo oleh admin.
--
-- Isi:
--   1. Trigger: distributor dan region depo terkunci sejak dibuat, dari jalur
--      mana pun (termasuk service_role dan SQL editor), supaya SKP yang
--      memakainya tidak tiba-tiba menunjuk depo perusahaan/region lain.
--   2. Policy UPDATE: hanya admin/superadmin aktif. Tetap tanpa policy DELETE.
--
-- Aturan nama unik dan nama kosong dari migrasi 097 berlaku juga saat ganti nama.
--
-- Bergantung pada migrasi 097. WAJIB dijalankan SEBELUM push aplikasi Fase 2:
-- tanpa ini ganti nama dan nonaktif selalu ditolak. Aman untuk aplikasi lama.

-- ============================================================
-- 1. DISTRIBUTOR DAN REGION TERKUNCI
-- ============================================================

create or replace function public.lock_distributor_depot_owner()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.distributor_id is distinct from old.distributor_id
     or new.region_id is distinct from old.region_id then
    raise exception 'Distributor dan region depo tidak bisa diubah. Nonaktifkan depo ini lalu tambah depo baru.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists distributor_depots_lock_owner on public.distributor_depots;
create trigger distributor_depots_lock_owner
  before update on public.distributor_depots
  for each row execute function public.lock_distributor_depot_owner();

-- ============================================================
-- 2. RLS
-- ============================================================

drop policy if exists "distributor_depots_update_admin" on public.distributor_depots;
create policy "distributor_depots_update_admin"
  on public.distributor_depots for update to authenticated
  using (
    exists (
      select 1 from public.users u
      where u.id = (select auth.uid())
        and u.role in ('admin', 'superadmin')
        and u.is_active = true
    )
  )
  with check (
    exists (
      select 1 from public.users u
      where u.id = (select auth.uid())
        and u.role in ('admin', 'superadmin')
        and u.is_active = true
    )
  );

grant update on public.distributor_depots to authenticated;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- supabase/tests/098_distributor_depots_update.sql  -- harus "SEMUA LOLOS"
