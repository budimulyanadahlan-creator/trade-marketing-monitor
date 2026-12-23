-- 097: Isian Depo pada SKP — Fase 1 (plans/plan-depo-skp.md)
-- Master depo: cabang/gudang milik satu distributor di satu region.
--
-- Isi:
--   1. Tabel distributor_depots, unik per distributor + region + nama yang
--      dinormalkan (huruf kecil, tanpa spasi tepi), termasuk depo nonaktif.
--   2. RLS: dibaca semua pengguna terautentikasi, ditambah hanya oleh
--      admin/superadmin aktif. Belum ada policy UPDATE (ganti nama dan
--      nonaktif menyusul di Fase 2); tidak ada policy DELETE — depo tidak
--      pernah dihapus dari aplikasi.
--
-- Distributor atau region yang sudah punya depo tidak bisa dihapus (FK tanpa
-- cascade); nonaktifkan saja.
--
-- Padanan sisi aplikasi: lib/distributor-depots.ts.
-- WAJIB dijalankan SEBELUM push aplikasi Fase 1: halaman Master Data →
-- Distributor membaca tabel ini. Aman untuk aplikasi lama.

-- ============================================================
-- 1. TABEL
-- ============================================================

create table if not exists public.distributor_depots (
  id             uuid        primary key default gen_random_uuid(),
  distributor_id uuid        not null references public.distributors(id),
  region_id      uuid        not null references public.regions(id),
  name           text        not null check (length(trim(name)) > 0),
  is_active      boolean     not null default true,
  created_at     timestamptz not null default now()
);

create unique index if not exists distributor_depots_name_unique
  on public.distributor_depots (distributor_id, region_id, lower(trim(name)));

create index if not exists distributor_depots_region_id_idx
  on public.distributor_depots (region_id);

-- ============================================================
-- 2. RLS
-- ============================================================

alter table public.distributor_depots enable row level security;

drop policy if exists "distributor_depots_select" on public.distributor_depots;
create policy "distributor_depots_select"
  on public.distributor_depots for select to authenticated
  using (true);

drop policy if exists "distributor_depots_insert_admin" on public.distributor_depots;
create policy "distributor_depots_insert_admin"
  on public.distributor_depots for insert to authenticated
  with check (
    exists (
      select 1 from public.users u
      where u.id = (select auth.uid())
        and u.role in ('admin', 'superadmin')
        and u.is_active = true
    )
  );

grant select, insert on public.distributor_depots to authenticated;
grant all on public.distributor_depots to service_role;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- supabase/tests/097_distributor_depots.sql  -- harus "SEMUA LOLOS"
