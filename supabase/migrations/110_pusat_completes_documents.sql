-- 110 — Aktivitas Klaim Fase 9: Pusat melengkapi SKP Number dan Recap.
-- (plans/plan-aktivitas-klaim-dokumen.md)
--
-- Jenis dokumen bertanda "boleh dilengkapi Pusat" tetap tugas cabang, tetapi
-- petugas Pusat efektif SKP itu (claim_pusat_officer_ids, 089) boleh menambah
-- file selama Menunggu Pusat, dan saat Finance meminta revisi atas item itu.
-- Hak tambahan: aturan cabang dan aturan dokumen terkunci tidak berubah.
--
-- Isi:
--   1. Kolom claim_document_types.pusat_can_complete, aktif untuk SKP Number
--      dan Recap Sell In/Sell Out.
--   2. Fungsi claim_document_pusat_completion_open.
--   3. campaign_files_insert_distributor (085) + hak itu.
--   4. distributor_claim_checklists insert/update (084) + hak itu, hanya bila
--      centang mengikuti file.
--   5. claim_document_pusat_review_locked (089): petugas Pusat bisa menghapus
--      file yang ia tambahkan sendiri. File cabang tetap tidak bisa: policy
--      campaign_files_delete hanya untuk pengunggahnya.
--
-- URUTAN: jalankan migrasi ini SEBELUM push aplikasi Fase 9 (aplikasi baru
-- membaca kolom butir 1). Aplikasi lama tetap jalan setelah migrasi ini.
-- Aman dijalankan ulang; pilihan admin atas tandanya tidak ditimpa.
-- Prasyarat: migrasi 084, 085, 089, 103.

-- ============================================================
-- 1. PENANDA
-- ============================================================

do $$
declare
  v_marked integer;
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'claim_document_types'
       and column_name = 'pusat_can_complete'
  ) then
    alter table public.claim_document_types
      add column pusat_can_complete boolean not null default false;

    execute $sql$
      update public.claim_document_types
         set pusat_can_complete = true
       where lower(trim(name)) in ('skp number', 'recap sell in/sell out')
    $sql$;
    get diagnostics v_marked = row_count;
    if v_marked <> 2 then
      raise exception 'Jenis dokumen SKP Number dan Recap Sell In/Sell Out harus ada tepat satu masing-masing (ditemukan % baris) — periksa namanya di Master Data', v_marked;
    end if;
  end if;
end
$$;

comment on column public.claim_document_types.pusat_can_complete is
  'Dokumen cabang yang boleh dilengkapi petugas Pusat selama Menunggu Pusat dan saat diminta revisi. Tidak berpengaruh bila dokumennya terkunci (punya pengunggah khusus efektif). (110)';

-- ============================================================
-- 2. HAK PETUGAS PUSAT
-- ============================================================

create or replace function public.claim_document_pusat_completion_open(
  p_campaign_id      uuid,
  p_document_type_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
           select 1 from public.claim_document_types t
            where t.id = p_document_type_id
              and t.pusat_can_complete
         )
     and exists (
           select 1 from public.claim_pusat_officer_ids(p_campaign_id) as ids(id)
            where ids.id = (select auth.uid())
         )
     and not public.claim_document_is_locked(p_campaign_id, p_document_type_id)
     and exists (
           select 1
             from public.campaigns c
            where c.id = p_campaign_id
              and c.is_national is not true
              and public.distributor_campaign_access(c, public.distributor_viewer_ctx()) is not null
              and (
                c.status = 'pusat_review'
                or (
                  c.status = 'claim_submitted'
                  and exists (
                    select 1 from public.claim_item_verifications civ
                     where civ.campaign_id = c.id
                       and civ.document_type_id = p_document_type_id
                       and civ.status = 'revision_requested'
                  )
                )
              )
         );
$$;

comment on function public.claim_document_pusat_completion_open(uuid, uuid) is
  'true bila akun yang login petugas Pusat efektif SKP ini, jenis dokumennya bertanda boleh dilengkapi Pusat dan tidak terkunci, dan jendelanya terbuka: Menunggu Pusat, atau Klaim Diajukan selama item itu diminta revisi. Padanan mayPusatCompleteDocument + pusatCompletionOpen di lib/claim-flow-route.ts. (110)';

revoke all on function public.claim_document_pusat_completion_open(uuid, uuid) from public;
grant execute on function public.claim_document_pusat_completion_open(uuid, uuid) to authenticated, service_role;

-- ============================================================
-- 3. campaign_files — tambah file
-- ============================================================
-- Identik dengan 085, ditambah cabang terakhir.

drop policy if exists "campaign_files_insert_distributor" on public.campaign_files;
create policy "campaign_files_insert_distributor" on public.campaign_files
  for insert to authenticated
  with check (
    uploaded_by = (select auth.uid())
    and document_type_id is not null
    and (
      (
        public.distributor_campaign_access_by_id(
          campaign_files.campaign_id, (select public.distributor_viewer_ctx())
        ) = 'act'
        and not public.claim_document_is_locked(campaign_files.campaign_id, campaign_files.document_type_id)
        and exists (
          select 1 from public.campaigns c
          where c.id = campaign_files.campaign_id
            and (
              c.status in ('approved', 'ongoing')
              or (
                c.status = 'claim_submitted'
                and c.claim_submitted_by = (select auth.uid())
                and exists (
                  select 1 from public.claim_item_verifications civ
                  where civ.campaign_id = c.id
                    and civ.document_type_id = campaign_files.document_type_id
                    and civ.status = 'revision_requested'
                )
              )
            )
        )
      )
      or public.claim_document_special_upload_open(
        campaign_files.campaign_id, campaign_files.document_type_id
      )
      or public.claim_document_pusat_completion_open(
        campaign_files.campaign_id, campaign_files.document_type_id
      )
    )
  );

-- ============================================================
-- 4. checklist — centang mengikuti file yang ditambahkan / dihapus
-- ============================================================
-- Identik dengan 084; cabang pengunggah khusus diperluas ke petugas Pusat.

drop policy if exists "distributor_claim_checklists_insert" on public.distributor_claim_checklists;
create policy "distributor_claim_checklists_insert" on public.distributor_claim_checklists
  for insert to authenticated
  with check (
    distributor_id = (select auth.uid())
    and (
      (
        public.distributor_campaign_access_by_id(
          distributor_claim_checklists.campaign_id, (select public.distributor_viewer_ctx())
        ) = 'act'
        and (
          not public.claim_document_is_locked(
            distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
          )
          or distributor_claim_checklists.is_fulfilled = public.claim_document_has_file(
            distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
          )
        )
      )
      or (
        (
          public.claim_document_special_upload_reach(
            distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
          )
          or public.claim_document_pusat_completion_open(
            distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
          )
        )
        and distributor_claim_checklists.is_fulfilled = public.claim_document_has_file(
          distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
        )
      )
    )
  );

drop policy if exists "distributor_claim_checklists_update" on public.distributor_claim_checklists;
create policy "distributor_claim_checklists_update" on public.distributor_claim_checklists
  for update to authenticated
  using (
    public.distributor_campaign_access_by_id(
      distributor_claim_checklists.campaign_id, (select public.distributor_viewer_ctx())
    ) = 'act'
    or public.claim_document_special_upload_reach(
      distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
    )
    or public.claim_document_pusat_completion_open(
      distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
    )
  )
  with check (
    distributor_id = (select auth.uid())
    and (
      (
        public.distributor_campaign_access_by_id(
          distributor_claim_checklists.campaign_id, (select public.distributor_viewer_ctx())
        ) = 'act'
        and (
          not public.claim_document_is_locked(
            distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
          )
          or distributor_claim_checklists.is_fulfilled = public.claim_document_has_file(
            distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
          )
        )
      )
      or (
        (
          public.claim_document_special_upload_reach(
            distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
          )
          or public.claim_document_pusat_completion_open(
            distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
          )
        )
        and distributor_claim_checklists.is_fulfilled = public.claim_document_has_file(
          distributor_claim_checklists.campaign_id, distributor_claim_checklists.document_type_id
        )
      )
    )
  );

-- ============================================================
-- 5. HAPUS FILE selama Menunggu Pusat
-- ============================================================
-- Identik dengan 089, ditambah pengecualian petugas Pusat. Policy
-- campaign_files_delete (089) tetap mensyaratkan pengunggahnya sendiri.

create or replace function public.claim_document_pusat_review_locked(
  p_campaign_id      uuid,
  p_document_type_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_document_type_id is not null
     and exists (
       select 1 from public.campaigns c
        where c.id = p_campaign_id
          and c.status = 'pusat_review'
     )
     and not public.is_claim_document_special_uploader(
       p_campaign_id, p_document_type_id, (select auth.uid())
     )
     and not public.claim_document_pusat_completion_open(p_campaign_id, p_document_type_id);
$$;

comment on function public.claim_document_pusat_review_locked(uuid, uuid) is
  'true bila file dokumen klaim ini terkunci bagi akun yang login karena SKP sedang Menunggu Pusat: semua dokumen klaim, kecuali dokumen terkunci milik pengunggah khusus efektifnya dan dokumen yang boleh dilengkapi petugas Pusat (110). Padanan pusatReviewBranchLockError di lib/claim-flow-route.ts. (089, 110)';

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- supabase/tests/110_pusat_completes_documents.sql -- harus "SEMUA LOLOS"
-- lalu 084, 085 (versi yang sudah disesuaikan), 089, 109
