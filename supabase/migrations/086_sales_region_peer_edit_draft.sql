-- 086 — Rekan Sales satu region boleh mengedit SKP draft / ditolak
--
-- Keluhan ASM East Java-Bali (2026-12-17): SKP yang dibuat ASS di region yang
-- sama ditolak, tapi ASM tidak menemukan tombol Edit. Sejak 3edb911 tombol itu
-- hanya untuk pembuat SKP, karena simpan, unggah, dan ajukan mensyaratkan
-- created_by = auth.uid(). Keputusan user: akun Sales (role 'user',
-- departemen Sales, punya region) boleh mengedit, mengunggah lampiran, dan
-- mengajukan ulang SKP draft/ditolak di region-nya, siapa pun pembuatnya.
-- Aturan aplikasi yang sama: lib/campaign-edit-access.ts.
--
-- Yang berubah:
--   1. Fungsi public.is_sales_region_peer(region) — akun yang login adalah
--      akun Sales aktif di region itu (cabang yang sama dengan campaigns_select
--      di migrasi 020).
--   2. campaigns_update (004)       + rekan region, hanya selama draft/ditolak.
--   3. campaign_files_select (003)  + rekan region (lampiran SKP yang memang
--                                     sudah boleh mereka lihat SKP-nya).
--   4. campaign_files_insert (084)  + rekan region, lampiran SKP biasa saja,
--                                     hanya selama draft/ditolak.
--   5. campaign_files_delete (003)  + pembuat / rekan region boleh menghapus
--                                     lampiran SKP biasa milik akun lain
--                                     selama draft/ditolak.
-- created_by tidak berubah: SKP tetap tercatat milik pembuat aslinya.

-- ============================================================
-- 1. FUNGSI
-- ============================================================

create or replace function public.is_sales_region_peer(p_region_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_region_id is not null and exists (
    select 1
      from public.users u
      join public.departments d on d.id = u.department_id
     where u.id = auth.uid()
       and u.is_active = true
       and u.role = 'user'
       and u.region_id is not null
       and lower(trim(d.name)) = 'sales'
       and u.region_id = p_region_id
  );
$$;

revoke all on function public.is_sales_region_peer(uuid) from public;
grant execute on function public.is_sales_region_peer(uuid) to authenticated;

-- ============================================================
-- 2. campaigns_update
-- ============================================================

drop policy if exists "campaigns_update" on public.campaigns;

create policy "campaigns_update" on public.campaigns
  for update to authenticated
  using (
    (
      (created_by = auth.uid() or public.is_sales_region_peer(region_id))
      and status in ('draft', 'rejected')
    )
    or exists (
      select 1 from public.users u
      where u.id = auth.uid()
        and u.role in ('manager', 'finance', 'admin', 'superadmin')
        and u.is_active = true
    )
  )
  with check (
    created_by = auth.uid()
    -- Rekan region: SKP harus tetap di region-nya dan hanya bisa disimpan
    -- sebagai draft atau diajukan.
    or (
      public.is_sales_region_peer(region_id)
      and status in ('draft', 'rejected', 'submitted')
    )
    or exists (
      select 1 from public.users u
      where u.id = auth.uid()
        and u.role in ('manager', 'finance', 'admin', 'superadmin')
        and u.is_active = true
    )
  );

-- ============================================================
-- 3. campaign_files_select
-- ============================================================

drop policy if exists "campaign_files_select" on public.campaign_files;

create policy "campaign_files_select" on public.campaign_files
  for select to authenticated
  using (
    exists (
      select 1 from public.campaigns c
      where c.id = campaign_files.campaign_id
        and (
          c.created_by = auth.uid()
          or public.is_sales_region_peer(c.region_id)
          or exists (
            select 1 from public.users u
            where u.id = auth.uid()
              and u.role in ('finance', 'admin', 'superadmin')
              and u.is_active = true
          )
          or exists (
            select 1 from public.users u
            where u.id = auth.uid()
              and u.role = 'manager'
              and u.is_active = true
              and u.department_id = c.department_id
          )
        )
    )
  );

-- ============================================================
-- 4. campaign_files_insert
-- ============================================================

drop policy if exists "campaign_files_insert" on public.campaign_files;

create policy "campaign_files_insert" on public.campaign_files
  for insert to authenticated
  with check (
    uploaded_by = (select auth.uid())
    and document_type_id is null
    and exists (
      select 1 from public.campaigns c
      where c.id = campaign_files.campaign_id
        and (
          c.created_by = (select auth.uid())
          or (
            public.is_sales_region_peer(c.region_id)
            and c.status in ('draft', 'rejected')
          )
        )
    )
  );

-- ============================================================
-- 5. campaign_files_delete
-- ============================================================

drop policy if exists "campaign_files_delete" on public.campaign_files;

create policy "campaign_files_delete" on public.campaign_files
  for delete to authenticated
  using (
    uploaded_by = auth.uid()
    or exists (
      select 1 from public.users u
      where u.id = auth.uid()
        and u.role in ('admin', 'superadmin')
        and u.is_active = true
    )
    or (
      document_type_id is null
      and exists (
        select 1 from public.campaigns c
        where c.id = campaign_files.campaign_id
          and c.status in ('draft', 'rejected')
          and (c.created_by = auth.uid() or public.is_sales_region_peer(c.region_id))
      )
    )
  );

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- \i supabase/tests/086_sales_region_peer_edit_draft.sql  -- harus "SEMUA LOLOS"
