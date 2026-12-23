-- 099: Isian Depo pada SKP — Fase 4 (plans/plan-depo-skp.md)
-- Depo pada SKP: penghubung SKP–depo dan simpan form SKP beserta deponya
-- dalam satu operasi.
--
-- Isi:
--   1. Tabel campaign_depots (banyak-ke-banyak). SKP tanpa baris = "Semua
--      depo"; tidak ada kolom penanda. Terhapus bersama SKP-nya.
--   2. Trigger campaign_depots: depo harus sedistributor dan seregion dengan
--      SKP, SKP tanpa distributor (termasuk induk Nasional) menolak depo, dan
--      depo nonaktif tidak boleh DITAMBAHKAN (yang sudah terpasang tetap sah).
--   3. Trigger campaigns: distributor atau region SKP berubah lewat jalur mana
--      pun (termasuk "Jadikan Nasional") → semua deponya dilepas.
--   4. RLS: baca mengikuti hak baca SKP; tulis mengikuti aturan edit SKP
--      (pembuat atau rekan Sales se-region, status Draft/Ditolak).
--   5. Fungsi save_campaign_form: dipakai Simpan Draft dan Ajukan. Berjalan
--      dengan hak pemanggil (SECURITY INVOKER), jadi RLS dan trigger campaigns
--      berlaku persis seperti insert/update langsung. Gagal menyimpan depo =
--      SKP ikut batal.
--
-- Bergantung pada migrasi 086, 097, 098. WAJIB dijalankan SEBELUM push
-- aplikasi Fase 4: form SKP menyimpan lewat save_campaign_form. Aman untuk
-- aplikasi lama.

-- ============================================================
-- 1. TABEL
-- ============================================================

create table if not exists public.campaign_depots (
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  depot_id    uuid not null references public.distributor_depots(id),
  primary key (campaign_id, depot_id)
);

create index if not exists campaign_depots_depot_id_idx
  on public.campaign_depots (depot_id);

-- ============================================================
-- 2. DEPO HARUS COCOK DENGAN SKP
-- ============================================================

create or replace function public.campaign_depots_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_distributor_id uuid;
  v_region_id      uuid;
  v_depot          public.distributor_depots;
begin
  -- for share: distributor/region SKP dan status depo tidak bisa berubah oleh
  -- transaksi lain di antara pemeriksaan ini dan commit.
  select c.distributor_id, c.region_id into v_distributor_id, v_region_id
    from public.campaigns c where c.id = new.campaign_id for share;
  if not found then
    raise exception 'SKP tidak ditemukan' using errcode = 'foreign_key_violation';
  end if;

  select * into v_depot
    from public.distributor_depots d where d.id = new.depot_id for share;
  if not found then
    raise exception 'Depo tidak ditemukan' using errcode = 'foreign_key_violation';
  end if;

  if v_distributor_id is null then
    raise exception 'SKP tanpa distributor tidak boleh punya depo'
      using errcode = 'check_violation';
  end if;
  if v_depot.distributor_id <> v_distributor_id or v_depot.region_id <> v_region_id then
    raise exception 'Depo "%" bukan milik distributor dan region SKP ini. Pilih ulang deponya.', v_depot.name
      using errcode = 'check_violation';
  end if;
  if not v_depot.is_active then
    raise exception 'Depo "%" sudah dinonaktifkan. Lepas centangnya atau pilih depo lain.', v_depot.name
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists campaign_depots_guard on public.campaign_depots;
create trigger campaign_depots_guard
  before insert or update on public.campaign_depots
  for each row execute function public.campaign_depots_guard();

-- ============================================================
-- 3. DISTRIBUTOR / REGION SKP BERUBAH → DEPO DILEPAS
-- ============================================================

create or replace function public.release_campaign_depots()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.campaign_depots where campaign_id = new.id;
  return null;
end;
$$;

drop trigger if exists campaigns_release_depots on public.campaigns;
create trigger campaigns_release_depots
  after update on public.campaigns
  for each row
  when (
    old.distributor_id is distinct from new.distributor_id
    or old.region_id is distinct from new.region_id
  )
  execute function public.release_campaign_depots();

-- ============================================================
-- 4. RLS
-- ============================================================

alter table public.campaign_depots enable row level security;

-- Subquery ke campaigns ikut tersaring RLS campaigns: yang tidak bisa melihat
-- SKP tidak bisa melihat deponya.
drop policy if exists "campaign_depots_select" on public.campaign_depots;
create policy "campaign_depots_select"
  on public.campaign_depots for select to authenticated
  using (exists (select 1 from public.campaigns c where c.id = campaign_depots.campaign_id));

drop policy if exists "campaign_depots_insert_editor" on public.campaign_depots;
create policy "campaign_depots_insert_editor"
  on public.campaign_depots for insert to authenticated
  with check (
    exists (
      select 1 from public.campaigns c
      where c.id = campaign_depots.campaign_id
        and c.status in ('draft', 'rejected')
        and (c.created_by = (select auth.uid()) or public.is_sales_region_peer(c.region_id))
    )
  );

drop policy if exists "campaign_depots_delete_editor" on public.campaign_depots;
create policy "campaign_depots_delete_editor"
  on public.campaign_depots for delete to authenticated
  using (
    exists (
      select 1 from public.campaigns c
      where c.id = campaign_depots.campaign_id
        and c.status in ('draft', 'rejected')
        and (c.created_by = (select auth.uid()) or public.is_sales_region_peer(c.region_id))
    )
  );

grant select, insert, delete on public.campaign_depots to authenticated;
grant all on public.campaign_depots to service_role;

-- ============================================================
-- 5. SIMPAN FORM SKP BESERTA DEPO
-- ============================================================
-- p_id null      → SKP baru (selalu lahir sebagai draft milik pemanggil).
-- p_fields       → kolom form; kolom yang tidak dikirim tidak berubah. Hanya
--                  kolom yang tertulis di bawah yang bisa ditulis.
-- p_depot_ids    → daftar depo sesudah disimpan; null = depo tidak disentuh.
-- Mengembalikan id SKP, atau null bila SKP tidak bisa diedit pemanggil.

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
      promotion_category_id, action_approval_id, vendor_id, distributor_id,
      store_id, objective, mechanism, avg_sales_3months, requested_budget,
      sales_projection, start_date, end_date, is_national, claim_deadline
    ) values (
      v_new.id, auth.uid(), 'draft',
      v_new.name, v_new.department_id, v_new.brand_id, v_new.region_id, v_new.channel_id,
      v_new.promotion_category_id, v_new.action_approval_id, v_new.vendor_id, v_new.distributor_id,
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
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- supabase/tests/099_campaign_depots.sql  -- harus "SEMUA LOLOS"
