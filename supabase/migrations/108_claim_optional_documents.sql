-- 108 — Aktivitas Klaim Fase 7: dokumen opsional di pemeriksaan Finance.
-- (plans/plan-aktivitas-klaim-dokumen.md)
--
-- Item verifikasi opsional (is_required = false, migrasi 107) yang kosong tidak
-- menahan Approve Klaim. Bila ada filenya, atau pernah diminta revisi Finance,
-- item itu menahan sampai di-Accept.
--
-- Isi:
--   1. claim_item_verifications.revision_requested_before + trigger pengisinya.
--   2. Fungsi claim_approval_blocked.
--   3. Trigger campaigns_guard_claim_approval: Klaim Diajukan → Terverifikasi
--      ditolak selama ada item yang menahan. Sebelumnya hanya diperiksa di
--      aplikasi.
--
-- Sifat wajib/opsional klaim yang sudah di Finance sudah tersimpan di item
-- (107), jadi perubahan Master Data tidak memengaruhinya.
--
-- URUTAN: jalankan SEBELUM push aplikasi Fase 7 (aplikasi baru membaca kolom
-- butir 1). Aplikasi lama tetap jalan: syaratnya lebih ketat dari trigger ini.
-- Aman dijalankan ulang. Prasyarat: migrasi 107.

-- ============================================================
-- 1. PERNAH DIMINTA REVISI
-- ============================================================
-- Unggahan perbaikan mengembalikan item ke 'pending'. Tanpa penanda ini, item
-- opsional yang filenya lalu dihapus lagi akan berhenti menahan Approve.

alter table public.claim_item_verifications
  add column if not exists revision_requested_before boolean not null default false;

comment on column public.claim_item_verifications.revision_requested_before is
  'true sejak Finance pertama kali meminta revisi atas item ini pada siklus klaim berjalan; diisi trigger. Item opsional bertanda ini menahan Approve Klaim sampai di-Accept, dengan atau tanpa file. (108)';

create or replace function public.claim_item_mark_revision_requested()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    new.revision_requested_before :=
      new.status = 'revision_requested' or old.revision_requested_before;
  else
    new.revision_requested_before := new.status = 'revision_requested';
  end if;
  return new;
end;
$$;

drop trigger if exists claim_item_mark_revision_requested on public.claim_item_verifications;
create trigger claim_item_mark_revision_requested
  before insert or update on public.claim_item_verifications
  for each row execute function public.claim_item_mark_revision_requested();

-- Item yang saat ini sedang diminta revisi (trigger mengisi penandanya).
update public.claim_item_verifications
   set status = status
 where status = 'revision_requested'
   and not revision_requested_before;

-- ============================================================
-- 2. ADA ITEM YANG MENAHAN APPROVE KLAIM
-- ============================================================

create or replace function public.claim_approval_blocked(p_campaign_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (
           select 1 from public.claim_item_verifications v
            where v.campaign_id = p_campaign_id
         )
      or exists (
           select 1 from public.claim_item_verifications v
            where v.campaign_id = p_campaign_id
              and v.status <> 'accepted'
              and (
                v.is_required
                or v.status = 'revision_requested'
                or v.revision_requested_before
                or public.claim_document_has_file(v.campaign_id, v.document_type_id)
              )
         );
$$;

comment on function public.claim_approval_blocked(uuid) is
  'true bila klaim belum boleh di-Approve: belum punya item verifikasi, atau ada item yang belum di-Accept — kecuali dokumen opsional tanpa file yang belum pernah diminta revisi. Padanan claimApprovalReady di lib/claim-approval.ts. (108)';

revoke all on function public.claim_approval_blocked(uuid) from public, anon, authenticated;
grant execute on function public.claim_approval_blocked(uuid) to service_role;

-- ============================================================
-- 3. PENJAGA APPROVE KLAIM
-- ============================================================
-- Hanya Klaim Diajukan → Terverifikasi. Jalan pintas admin ke Dibayar untuk
-- klaim lama tidak berubah.

create or replace function public.campaigns_guard_claim_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.claim_approval_blocked(new.id) then
    raise exception 'Approve Klaim hanya dapat dilakukan setelah semua item (dokumen & nominal) berstatus Accepted'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.campaigns_guard_claim_approval() from public, anon, authenticated;

drop trigger if exists campaigns_guard_claim_approval on public.campaigns;
create trigger campaigns_guard_claim_approval
  before update on public.campaigns
  for each row
  when (old.status = 'claim_submitted' and new.status = 'claim_verified')
  execute function public.campaigns_guard_claim_approval();

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- supabase/tests/108_claim_optional_documents.sql -- harus "SEMUA LOLOS"
-- lalu 081, 085, 092, 102 (versi yang sudah disesuaikan) dan 107
