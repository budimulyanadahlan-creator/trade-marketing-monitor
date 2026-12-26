-- 109 — Aktivitas Klaim Fase 8: dokumen Pusat menahan Teruskan ke Finance.
-- (plans/plan-aktivitas-klaim-dokumen.md)
--
-- Sebelumnya hanya Surat Pengantar Klaim yang diperiksa, lewat namanya. Kini
-- semua dokumen WAJIB yang TERKUNCI untuk Pusat pada SKP itu (punya pengunggah
-- khusus efektif, 083) harus punya file. File siapa pun dihitung, termasuk
-- unggahan lama cabang. Dokumen opsional dan dokumen cabang tidak menahan.
--
-- Isi:
--   1. Fungsi claim_missing_pusat_documents.
--   2. forward_claim_to_finance (107) memakai butir 1.
--
-- Migrasi ini TIDAK menunjuk pengunggah khusus. VAT Document, WHT 23, dan WHT
-- Final 4(2) baru terkunci setelah admin menunjuknya di Master Data. Hak
-- unggah, jendela status, dan aturan Accept (083-085, 089) sudah berlaku untuk
-- jenis dokumen apa pun, jadi tidak diubah.
--
-- URUTAN: jalankan migrasi ini, push aplikasi Fase 8, baru tunjuk pengunggah
-- khusus. Sebelum penunjukan, perilakunya sama seperti sekarang, kecuali klaim
-- yang petugas Pusatnya sudah dicabut: tidak ada dokumen terkunci, jadi admin
-- bisa meneruskannya tanpa Surat Pengantar Klaim.
-- Aman dijalankan ulang. Prasyarat: migrasi 107.

-- ============================================================
-- 1. DOKUMEN PUSAT YANG MASIH KURANG
-- ============================================================

create or replace function public.claim_missing_pusat_documents(
  p_campaign_id       uuid,
  p_claim_activity_id uuid
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select string_agg(t.name, ', ' order by t.sort_order, t.name)
    from public.claim_activity_documents d
    join public.claim_document_types t on t.id = d.document_type_id
   where d.claim_activity_id = p_claim_activity_id
     and d.is_required
     and public.claim_document_is_locked(p_campaign_id, d.document_type_id)
     and not public.claim_document_has_file(p_campaign_id, d.document_type_id);
$$;

comment on function public.claim_missing_pusat_documents(uuid, uuid) is
  'Nama dokumen wajib Aktivitas Klaim yang terkunci untuk Pusat pada SKP ini dan belum punya file, dipisah koma; null bila lengkap. Padanan bagian pusat dari missingRequiredDocuments di lib/claim-flow-route.ts. (109)';

revoke all on function public.claim_missing_pusat_documents(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_missing_pusat_documents(uuid, uuid) to service_role;

-- ============================================================
-- 2. TERUSKAN KE FINANCE
-- ============================================================
-- Identik dengan 107, kecuali syarat dokumen Pusat.

create or replace function public.forward_claim_to_finance(
  p_campaign_id    uuid,
  p_actor_id       uuid,
  p_invoice_number text,
  p_invoice_amount bigint,
  p_invoice_date   date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c         public.campaigns;
  v_actor     public.users;
  v_number    text := nullif(trim(coalesce(p_invoice_number, '')), '');
  v_today     date := (now() at time zone 'Asia/Jakarta')::date;
  v_new_cycle boolean;
  v_stored    record;
  v_note      text;
  v_missing   text;
begin
  -- Kunci baris: dua penerusan bersamaan diantrekan, yang kedua ditolak.
  select * into v_c
    from public.campaigns
   where id = p_campaign_id
     for update;

  if not found then
    raise exception 'SKP tidak ditemukan' using errcode = 'P0001';
  end if;

  select * into v_actor from public.users where id = p_actor_id;

  if not found or not v_actor.is_active then
    raise exception 'Akun tidak aktif' using errcode = 'P0001';
  end if;

  if v_c.status <> 'pusat_review' then
    raise exception 'Hanya klaim berstatus Menunggu Pusat yang dapat diteruskan ke Finance' using errcode = 'P0001';
  end if;

  if v_actor.role::text not in ('admin', 'superadmin')
     and not exists (
       select 1 from public.claim_pusat_officer_ids(p_campaign_id) as ids(id)
        where ids.id = p_actor_id
     ) then
    raise exception 'Hanya petugas Pusat atau admin yang dapat meneruskan klaim ke Finance' using errcode = 'P0001';
  end if;

  if public.claim_activity_missing(v_c.promotion_category_id, v_c.claim_activity_id) then
    raise exception 'Aktivitas Klaim belum ditentukan, hubungi admin' using errcode = 'P0001';
  end if;

  if v_number is null then
    raise exception 'No. Invoice harus diisi' using errcode = 'P0001';
  end if;
  if p_invoice_amount is null or p_invoice_amount <= 0 then
    raise exception 'Nilai Invoice harus lebih dari 0' using errcode = 'P0001';
  end if;
  if p_invoice_date is null then
    raise exception 'Tanggal Invoice harus diisi' using errcode = 'P0001';
  end if;
  if p_invoice_date > v_today then
    raise exception 'Tanggal Invoice tidak boleh lebih dari hari ini' using errcode = 'P0001';
  end if;

  -- Dokumen wajib yang terkunci untuk Pusat harus ada filenya. Dokumen cabang
  -- dan dokumen opsional yang kosong tidak menahan.
  v_missing := public.claim_missing_pusat_documents(p_campaign_id, v_c.claim_activity_id);
  if v_missing is not null then
    raise exception '% belum diunggah — unggah dulu sebelum meneruskan ke Finance', v_missing using errcode = 'P0001';
  end if;

  -- Siklus klaim baru setelah Dibayar: verifikasi diulang dari nol, invoice
  -- baris baru.
  v_new_cycle := v_c.pre_pusat_status = 'paid' and v_c.claim_invoice_realization_id is null;
  if v_new_cycle then
    delete from public.claim_item_verifications where campaign_id = p_campaign_id;
  end if;

  -- Invoice = satu baris realisasi siklus berjalan; realisasi yang sudah
  -- dicatat Finance pada siklus ini digantikan (Fase 8).
  select * into v_stored
    from public.claim_cycle_store_invoice(
      p_campaign_id, v_c.claim_invoice_realization_id, v_c.claim_cycle_started_at,
      v_new_cycle, p_actor_id, v_number, p_invoice_amount, p_invoice_date
    );

  -- Pemegang klaim (claim_submitted_by) tetap cabang yang mengirim: revisi
  -- dokumen cabang kembali kepadanya. pre_pusat_status dipertahankan sebagai
  -- tanda klaim ini masuk lewat tahap Pusat.
  update public.campaigns
     set status = 'claim_submitted',
         claim_amount = p_invoice_amount,
         claim_submitted_at = now(),
         claim_invoice_realization_id = v_stored.o_realization_id
   where id = p_campaign_id;

  -- Item verifikasi: dokumen menurut Aktivitas Klaim + satu item nominal.
  -- Keputusan atas dokumen yang masih diminta dipertahankan.
  perform public.claim_sync_document_items(p_campaign_id, v_c.claim_activity_id);

  insert into public.claim_item_verifications (campaign_id, item_type, document_type_id, status)
  select p_campaign_id, 'amount', null, 'pending'
   where not exists (
     select 1 from public.claim_item_verifications civ
      where civ.campaign_id = p_campaign_id
        and civ.item_type = 'amount'
   );

  -- Invoice berubah → keputusan Finance atas Nilai Invoice lama (Diterima
  -- maupun Revisi Diminta) tidak berlaku lagi: item kembali menunggu. Catatan
  -- lamanya tetap ada di riwayat klaim.
  if v_stored.o_changed then
    update public.claim_item_verifications
       set status = 'pending',
           note = null,
           actor_id = null,
           decided_at = null,
           updated_at = now()
     where campaign_id = p_campaign_id
       and item_type = 'amount'
       and status <> 'pending';
  end if;

  v_note := format('No. Invoice %s · tanggal %s', v_number, to_char(p_invoice_date, 'DD-MM-YYYY'));
  if v_stored.o_replaced_count > 0 then
    v_note := v_note || format(
      ' · menggantikan %s catatan realisasi sebelumnya (total Rp %s)',
      v_stored.o_replaced_count,
      replace(to_char(v_stored.o_replaced_total, 'FM999,999,999,999,999,990'), ',', '.')
    );
  end if;

  insert into public.claim_events (campaign_id, actor_id, action, claim_amount, note)
  values (p_campaign_id, p_actor_id, 'forwarded_to_finance', p_invoice_amount, v_note);
end;
$$;

comment on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) is
  'Meneruskan klaim ke Finance: Menunggu Pusat → Klaim Diajukan. Pelaku = petugas Pusat efektif SKP itu atau admin. Wajib No. / Nilai > 0 / Tanggal Invoice (tidak melewati hari ini, WIB) dan file semua dokumen wajib yang terkunci untuk Pusat (claim_missing_pusat_documents); ditolak bila Aktivitas Klaim wajib tetapi kosong. Invoice disimpan sebagai satu baris realisasi siklus berjalan lewat claim_cycle_store_invoice (catatan realisasi siklus itu digantikan; setelah Dibayar baris baru), claim_amount = Nilai Invoice, item dokumen disamakan dengan daftar Aktivitas Klaim (claim_sync_document_items); bila invoice berbeda dari yang tersimpan, item Nilai Invoice kembali menunggu (keputusan dokumen tetap). Riwayat mencatat forwarded_to_finance. Hanya service_role. Padanan forwardToFinanceError di lib/claim-flow-route.ts. (090, 092, 095, 107, 109)';

revoke all on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) from public, anon, authenticated;
grant execute on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) to service_role;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- supabase/tests/109_pusat_documents_locked.sql -- harus "SEMUA LOLOS"
-- lalu 090, 092, 093, 095, 096, 107, 108 (versi yang sudah disesuaikan)
