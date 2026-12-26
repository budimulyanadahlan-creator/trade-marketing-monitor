-- 105: Aktivitas Klaim dan Syarat Dokumen Klaim Baru — Fase 3
-- (plans/plan-aktivitas-klaim-dokumen.md)
-- Aktivitas Klaim pada SKP.
--
-- Isi:
--   1. Kolom campaigns.claim_activity_id, boleh kosong.
--   2. Trigger campaigns_claim_activity_guard:
--        - aktivitas harus termasuk pilihan (aktif) kategori promosi SKP;
--        - kategori berganti dan aktivitas tidak lagi cocok → dikosongkan;
--        - kategori dengan satu aktivitas → diisi otomatis, lewat jalur mana
--          pun (form, skrip impor, klaim turunan);
--        - menjadi Diajukan ditolak bila kategori punya lebih dari satu
--          aktivitas dan belum dipilih. Draft boleh kosong. SKP yang sudah
--          dalam proses approval tidak diperiksa lagi;
--        - pengguna login selain admin hanya bisa mengubah aktivitas selama
--          SKP Draft/Ditolak (tombol "Ubah Aktivitas" admin menyusul di Fase 4).
--   3. save_campaign_form ikut menyimpan claim_activity_id. Form yang tidak
--      mengirimnya (aplikasi lama) tidak mengubah aktivitas tersimpan.
--   4. SKP lama yang kategorinya hanya punya satu aktivitas ditandai. Status,
--      budget, dan notifikasi tidak tersentuh; hanya updated_at yang ikut
--      berubah. Trade Promo Fund dan Trading Term ditandai di Fase 5.
--
-- Belum ada alur klaim yang membaca kolom ini: checklist dan verifikasi tetap
-- memakai claim_requirements sampai Fase 6.
--
-- Bergantung pada migrasi 099 dan 104. WAJIB dijalankan SEBELUM push aplikasi
-- Fase 3: form dan detail SKP membaca kolom ini. Aman dijalankan ulang.
--
-- PERHATIAN: push aplikasi SEGERA setelah migrasi ini. Aplikasi lama belum
-- punya isian Aktivitas Klaim, jadi di antara migrasi dan push, pengajuan SKP
-- Trade Promo Fund / Trading Term ditolak ("Aktivitas Klaim harus dipilih").
-- Simpan Draft, approval, dan klaim tidak terpengaruh.

-- ============================================================
-- 1. KOLOM
-- ============================================================

alter table public.campaigns
  add column if not exists claim_activity_id uuid references public.claim_activities(id);

create index if not exists campaigns_claim_activity_id_idx
  on public.campaigns (claim_activity_id);

comment on column public.campaigns.claim_activity_id is
  'Aktivitas Klaim: menentukan daftar dokumen klaim. Harus termasuk pilihan kategori promosinya. (105)';

-- ============================================================
-- 2. TRIGGER
-- ============================================================

create or replace function public.campaigns_claim_activity_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid              uuid := auth.uid();
  v_activity_changed boolean;
  v_submitting       boolean;
  v_options          uuid[];
begin
  if tg_op = 'INSERT' then
    v_activity_changed := new.claim_activity_id is not null;
    v_submitting       := new.status = 'submitted';
  else
    v_activity_changed := new.claim_activity_id is distinct from old.claim_activity_id;
    v_submitting       := new.status = 'submitted' and old.status is distinct from 'submitted';

    if not v_activity_changed and not v_submitting
       and new.promotion_category_id is not distinct from old.promotion_category_id then
      return new;
    end if;

    -- auth.uid() kosong = hak layanan / SQL editor (skrip penandaan Fase 5).
    if v_activity_changed
       and old.status not in ('draft', 'rejected')
       and v_uid is not null
       and not exists (
         select 1 from public.users u
          where u.id = v_uid
            and u.role in ('admin', 'superadmin')
            and u.is_active = true
       ) then
      raise exception 'Aktivitas Klaim hanya dapat diubah selama SKP masih Draft atau Ditolak'
        using errcode = '42501';
    end if;
  end if;

  select coalesce(array_agg(a.id), '{}') into v_options
    from public.claim_activity_categories l
    join public.claim_activities a on a.id = l.claim_activity_id
   where l.promotion_category_id = new.promotion_category_id
     and a.is_active;

  if new.claim_activity_id is not null and new.claim_activity_id <> all (v_options) then
    if v_activity_changed then
      raise exception 'Aktivitas Klaim tidak termasuk pilihan kategori promosi SKP ini'
        using errcode = '23514';
    end if;
    -- Kategori berganti (atau pilihan lama tidak lagi ditawarkan saat diajukan).
    new.claim_activity_id := null;
  end if;

  if new.claim_activity_id is null then
    if cardinality(v_options) = 1 then
      new.claim_activity_id := v_options[1];
    elsif cardinality(v_options) > 1 and v_submitting then
      raise exception 'Aktivitas Klaim harus dipilih'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists campaigns_claim_activity_guard on public.campaigns;
create trigger campaigns_claim_activity_guard
  before insert or update on public.campaigns
  for each row execute function public.campaigns_claim_activity_guard();

-- ============================================================
-- 3. SIMPAN FORM SKP BESERTA AKTIVITAS KLAIM
-- ============================================================
-- Sama dengan 099, ditambah kolom claim_activity_id.

create or replace function public.save_campaign_form(
  p_id        uuid,
  p_fields    jsonb,
  p_depot_ids uuid[] default null
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_row        public.campaigns;
  v_new        public.campaigns;
  v_old_status public.campaign_status;
begin
  if coalesce(p_fields ->> 'status', '') not in ('draft', 'submitted') then
    raise exception 'Form SKP hanya dapat disimpan sebagai draft atau diajukan'
      using errcode = 'check_violation';
  end if;

  if p_id is null then
    v_new := jsonb_populate_record(null::public.campaigns, p_fields);
    if v_new.status <> 'draft' then
      raise exception 'SKP baru harus disimpan sebagai draft dulu'
        using errcode = 'check_violation';
    end if;
    v_new.id := gen_random_uuid();

    insert into public.campaigns (
      id, created_by, status,
      name, department_id, brand_id, region_id, channel_id,
      promotion_category_id, claim_activity_id, action_approval_id, vendor_id, distributor_id,
      store_id, objective, mechanism, avg_sales_3months, requested_budget,
      sales_projection, start_date, end_date, is_national, claim_deadline
    ) values (
      v_new.id, auth.uid(), 'draft',
      v_new.name, v_new.department_id, v_new.brand_id, v_new.region_id, v_new.channel_id,
      v_new.promotion_category_id, v_new.claim_activity_id, v_new.action_approval_id, v_new.vendor_id, v_new.distributor_id,
      v_new.store_id, v_new.objective, v_new.mechanism, v_new.avg_sales_3months, v_new.requested_budget,
      v_new.sales_projection, v_new.start_date, v_new.end_date,
      coalesce(v_new.is_national, false), v_new.claim_deadline
    );
  else
    -- FOR UPDATE tunduk pada policy campaigns_update: baris yang tidak boleh
    -- diedit pemanggil tidak ditemukan.
    select * into v_row from public.campaigns
     where id = p_id and status in ('draft', 'rejected')
       for update;
    if not found then
      return null;
    end if;
    v_old_status := v_row.status;
    v_new := jsonb_populate_record(v_row, p_fields);
    v_new.id := p_id;

    -- Status Diajukan baru dipasang setelah depo tersimpan (di bawah): depo
    -- hanya boleh ditulis selama SKP masih Draft/Ditolak.
    update public.campaigns set
      status                = case when v_new.status = 'draft' then v_new.status else v_old_status end,
      name                  = v_new.name,
      department_id         = v_new.department_id,
      brand_id              = v_new.brand_id,
      region_id             = v_new.region_id,
      channel_id            = v_new.channel_id,
      promotion_category_id = v_new.promotion_category_id,
      claim_activity_id     = v_new.claim_activity_id,
      action_approval_id    = v_new.action_approval_id,
      vendor_id             = v_new.vendor_id,
      distributor_id        = v_new.distributor_id,
      store_id              = v_new.store_id,
      objective             = v_new.objective,
      mechanism             = v_new.mechanism,
      avg_sales_3months     = v_new.avg_sales_3months,
      requested_budget      = v_new.requested_budget,
      sales_projection      = v_new.sales_projection,
      start_date            = v_new.start_date,
      end_date              = v_new.end_date,
      is_national           = v_new.is_national,
      claim_deadline        = v_new.claim_deadline
    where id = p_id;
  end if;

  if p_depot_ids is not null then
    delete from public.campaign_depots
     where campaign_id = v_new.id and depot_id <> all (p_depot_ids);

    -- Yang sudah terpasang dilewati, bukan disisipkan ulang: depo nonaktif
    -- yang sudah terpasang tetap sah.
    insert into public.campaign_depots (campaign_id, depot_id)
    select distinct v_new.id, x.depot_id
      from unnest(p_depot_ids) as x(depot_id)
     where not exists (
       select 1 from public.campaign_depots k
        where k.campaign_id = v_new.id and k.depot_id = x.depot_id
     );
  end if;

  if v_new.status = 'submitted' then
    update public.campaigns
       set status = 'submitted', submitted_at = now()
     where id = v_new.id;
  end if;

  return v_new.id;
end;
$$;

revoke all on function public.save_campaign_form(uuid, jsonb, uuid[]) from public, anon;
grant execute on function public.save_campaign_form(uuid, jsonb, uuid[]) to authenticated;

-- ============================================================
-- 4. TANDAI SKP LAMA BERKATEGORI AKTIVITAS TUNGGAL
-- ============================================================

do $$
declare
  v_n integer;
begin
  with single as (
    select l.promotion_category_id, (array_agg(a.id))[1] as claim_activity_id
      from public.claim_activity_categories l
      join public.claim_activities a on a.id = l.claim_activity_id and a.is_active
     group by l.promotion_category_id
    having count(*) = 1
  )
  update public.campaigns c
     set claim_activity_id = s.claim_activity_id
    from single s
   where c.promotion_category_id = s.promotion_category_id
     and c.claim_activity_id is null;
  get diagnostics v_n = row_count;
  raise notice 'Selesai: % SKP ditandai aktivitas klaimnya', v_n;
end
$$;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- Harus 0: SKP berkategori aktivitas tunggal yang belum tertanda.
--   select count(*) from public.campaigns c
--    where c.claim_activity_id is null
--      and (select count(*) from public.claim_activity_categories l
--             join public.claim_activities a on a.id = l.claim_activity_id and a.is_active
--            where l.promotion_category_id = c.promotion_category_id) = 1;
-- supabase/tests/105_campaign_claim_activity.sql  -- harus "SEMUA LOLOS"
