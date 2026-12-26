-- 104: Aktivitas Klaim dan Syarat Dokumen Klaim Baru — Fase 2
-- (plans/plan-aktivitas-klaim-dokumen.md)
-- Master Aktivitas Klaim.
--
-- Isi:
--   1. claim_activities           : delapan aktivitas klaim.
--   2. claim_activity_categories  : kategori promosi mana memakai aktivitas mana.
--   3. claim_activity_documents   : dokumen tiap aktivitas, wajib atau opsional.
--   4. RLS: dibaca semua pengguna terautentikasi, ditulis admin/superadmin
--      aktif. Aktivitas tidak bisa dihapus dari aplikasi.
--   5. Isi awal sesuai dua tabel di PRD.
--
-- Belum ada alur klaim yang membaca tabel ini: checklist dan verifikasi tetap
-- memakai claim_requirements sampai Fase 6.
--
-- Jenis dokumen yang masih dipakai sebuah aktivitas tidak bisa dihapus (FK
-- tanpa cascade).
--
-- WAJIB dijalankan SEBELUM push aplikasi Fase 2: halaman Master Data → Syarat
-- Klaim membaca tabel ini. Aman untuk aplikasi lama. Aman dijalankan ulang:
-- isi awal hanya dimasukkan bila belum ada aktivitas, jadi perubahan admin
-- tidak tertimpa.
-- Prasyarat: migrasi 103 sudah dijalankan (nama dokumen baru).

-- ============================================================
-- 1. TABEL
-- ============================================================

create table if not exists public.claim_activities (
  id         uuid        primary key default gen_random_uuid(),
  name       text        not null check (length(trim(name)) > 0),
  sort_order integer     not null,
  is_active  boolean     not null default true,
  created_at timestamptz not null default now()
);

create unique index if not exists claim_activities_name_unique
  on public.claim_activities (lower(trim(name)));

create table if not exists public.claim_activity_categories (
  id                    uuid        primary key default gen_random_uuid(),
  promotion_category_id uuid        not null references public.promotion_categories(id) on delete cascade,
  claim_activity_id     uuid        not null references public.claim_activities(id),
  created_at            timestamptz not null default now(),
  unique (promotion_category_id, claim_activity_id)
);

create index if not exists claim_activity_categories_activity_idx
  on public.claim_activity_categories (claim_activity_id);

create table if not exists public.claim_activity_documents (
  id                uuid        primary key default gen_random_uuid(),
  claim_activity_id uuid        not null references public.claim_activities(id),
  document_type_id  uuid        not null references public.claim_document_types(id),
  is_required       boolean     not null default true,
  created_at        timestamptz not null default now(),
  unique (claim_activity_id, document_type_id)
);

create index if not exists claim_activity_documents_document_type_idx
  on public.claim_activity_documents (document_type_id);

comment on column public.claim_activity_documents.is_required is
  'true = wajib, false = opsional (tampil tetapi tidak menahan klaim). (104)';

-- ============================================================
-- 2. RLS
-- ============================================================

alter table public.claim_activities enable row level security;
alter table public.claim_activity_categories enable row level security;
alter table public.claim_activity_documents enable row level security;

do $$
declare
  c_admin constant text :=
    'exists (select 1 from public.users u where u.id = (select auth.uid())'
    || ' and u.role in (''admin'', ''superadmin'') and u.is_active = true)';
  v record;
begin
  for v in
    select * from (values
      ('claim_activities',          true, true,  false),
      ('claim_activity_categories', true, false, true),
      ('claim_activity_documents',  true, true,  true)
    ) as x(tbl, can_insert, can_update, can_delete)
  loop
    execute format('drop policy if exists %I on public.%I', v.tbl || '_select', v.tbl);
    execute format('create policy %I on public.%I for select to authenticated using (true)',
                   v.tbl || '_select', v.tbl);

    execute format('drop policy if exists %I on public.%I', v.tbl || '_insert_admin', v.tbl);
    if v.can_insert then
      execute format('create policy %I on public.%I for insert to authenticated with check (%s)',
                     v.tbl || '_insert_admin', v.tbl, c_admin);
    end if;

    execute format('drop policy if exists %I on public.%I', v.tbl || '_update_admin', v.tbl);
    if v.can_update then
      execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)',
                     v.tbl || '_update_admin', v.tbl, c_admin, c_admin);
    end if;

    execute format('drop policy if exists %I on public.%I', v.tbl || '_delete_admin', v.tbl);
    if v.can_delete then
      execute format('create policy %I on public.%I for delete to authenticated using (%s)',
                     v.tbl || '_delete_admin', v.tbl, c_admin);
    end if;
  end loop;
end
$$;

grant select, insert, update on public.claim_activities to authenticated;
grant select, insert, delete on public.claim_activity_categories to authenticated;
grant select, insert, update, delete on public.claim_activity_documents to authenticated;
grant all on public.claim_activities, public.claim_activity_categories,
             public.claim_activity_documents to service_role;

-- ============================================================
-- 3. ISI AWAL
-- ============================================================
-- Nama kategori dan dokumen dicocokkan tanpa spasi tepi: di production ada
-- "Display Rent " dan "Listing Fee ".

do $$
declare
  v     record;
  v_ids uuid[];
begin
  if exists (select 1 from public.claim_activities) then
    raise notice 'Aktivitas klaim sudah terisi — isi awal dilewati';
    return;
  end if;

  insert into public.claim_activities (name, sort_order) values
    ('Add. Discount / Trade Promo', 1),
    ('Rafaksi',                     2),
    ('Incentive Distributor',       3),
    ('Incentive Team',              4),
    ('Listing',                     5),
    ('Gondola / Display',           6),
    ('Competition',                 7),
    ('Sample/FOC',                  8);

  for v in
    select * from (values
      ('Trade Promo Fund',                array['Add. Discount / Trade Promo', 'Rafaksi', 'Competition']),
      ('Trading Term and Business Plan',  array['Add. Discount / Trade Promo', 'Rafaksi']),
      ('FOC',                             array['Sample/FOC']),
      ('Distributor Incentives Office',   array['Incentive Distributor']),
      ('Distributor Incentives ASM',      array['Incentive Team']),
      ('Distributor Incentives SPV',      array['Incentive Team']),
      ('Distributor Incentives Salesman', array['Incentive Team']),
      ('Listing Fee',                     array['Listing']),
      ('Listing Fee Additional',          array['Listing']),
      ('Listing Vendor',                  array['Listing']),
      ('Display Rent',                    array['Gondola / Display'])
    ) as x(category, activities)
  loop
    select array_agg(id) into v_ids from public.promotion_categories where btrim(name) = v.category;
    if coalesce(cardinality(v_ids), 0) <> 1 then
      raise exception 'Harus ada tepat satu kategori promosi "%", ada % — periksa Master Data',
        v.category, coalesce(cardinality(v_ids), 0);
    end if;
    insert into public.claim_activity_categories (promotion_category_id, claim_activity_id)
      select v_ids[1], a.id from public.claim_activities a where a.name = any (v.activities);
  end loop;

  for v in
    select * from (values
      ('SKP Number',                  array['Add. Discount / Trade Promo', 'Rafaksi', 'Incentive Distributor', 'Incentive Team', 'Listing', 'Gondola / Display', 'Competition', 'Sample/FOC'], '{}'::text[]),
      ('Checklist Form (ASM Sign)',   array['Add. Discount / Trade Promo', 'Rafaksi', 'Incentive Distributor', 'Incentive Team', 'Listing', 'Gondola / Display', 'Competition', 'Sample/FOC'], '{}'),
      ('Surat Pengantar Klaim',       array['Add. Discount / Trade Promo', 'Rafaksi', 'Incentive Distributor', 'Incentive Team', 'Listing', 'Gondola / Display', 'Competition', 'Sample/FOC'], '{}'),
      ('VAT Document',                array['Add. Discount / Trade Promo', 'Incentive Distributor', 'Listing', 'Gondola / Display', 'Competition', 'Sample/FOC'], array['Rafaksi']),
      ('WHT 23',                      array['Listing'], '{}'),
      ('WHT Final 4(2)',              array['Gondola / Display'], '{}'),
      ('Recap Sell In/Sell Out',      array['Add. Discount / Trade Promo', 'Rafaksi', 'Incentive Distributor', 'Incentive Team', 'Competition', 'Sample/FOC'], '{}'),
      ('Delivery Note / Surat Jalan', array['Add. Discount / Trade Promo', 'Sample/FOC'], '{}'),
      ('Kwitansi Outlet',             array['Rafaksi', 'Listing', 'Gondola / Display', 'Competition'], '{}'),
      ('Transfer Slip',               array['Incentive Team', 'Listing', 'Gondola / Display'], '{}'),
      ('ID Card & Phone No',          array['Incentive Team'], '{}'),
      ('Agreement Store',             array['Rafaksi', 'Listing', 'Gondola / Display'], '{}'),
      ('Foto Timestamp',              array['Rafaksi', 'Listing', 'Gondola / Display', 'Sample/FOC'], '{}')
    ) as x(document, required, optional)
  loop
    select array_agg(id) into v_ids from public.claim_document_types where btrim(name) = v.document;
    if coalesce(cardinality(v_ids), 0) <> 1 then
      raise exception 'Harus ada tepat satu jenis dokumen "%", ada % — periksa Master Data',
        v.document, coalesce(cardinality(v_ids), 0);
    end if;
    insert into public.claim_activity_documents (claim_activity_id, document_type_id, is_required)
      select a.id, v_ids[1], a.name = any (v.required)
        from public.claim_activities a
       where a.name = any (v.required || v.optional);
  end loop;

  raise notice 'Selesai: % aktivitas, % hubungan kategori, % hubungan dokumen',
    (select count(*) from public.claim_activities),
    (select count(*) from public.claim_activity_categories),
    (select count(*) from public.claim_activity_documents);
end
$$;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- Diharapkan: 8 aktivitas, 14 hubungan kategori, 56 hubungan dokumen.
-- supabase/tests/104_claim_activities.sql  -- harus "SEMUA LOLOS"
