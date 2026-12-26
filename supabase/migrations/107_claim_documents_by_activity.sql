-- 107 — Aktivitas Klaim Fase 6: daftar dokumen mengikuti aktivitas.
-- (plans/plan-aktivitas-klaim-dokumen.md)
--
-- Item verifikasi dokumen klaim kini dibuat dari claim_activity_documents
-- (dokumen Aktivitas Klaim SKP), bukan lagi dari claim_requirements (syarat per
-- kategori promosi). Klaim yang sudah di Finance tidak berubah: daftarnya
-- adalah item verifikasi yang tersimpan, dan item itu hanya disamakan dengan
-- daftar aktivitas saat klaim diteruskan / diajukan (lagi).
--
-- Isi:
--   1. claim_item_verifications.is_required (sifat dokumen saat diteruskan).
--   2. Pembekuan: klaim yang sudah di Finance dilengkapi item yang kurang dari
--      syarat lama, sekali saja, sebelum sumber daftar dipindah.
--   3. Fungsi claim_activity_missing.
--   4. Fungsi claim_sync_document_items.
--   5. send_claim_to_pusat (089), forward_claim_to_finance (095), dan
--      submit_claim_direct (095) memakai butir 3 dan 4.
--
-- Tabel claim_requirements tidak dihapus; hanya tidak dipakai lagi.
--
-- URUTAN: jalankan SEBELUM push aplikasi Fase 6 (aplikasi baru membaca kolom
-- is_required), lalu push segera — di antaranya checklist lama masih mengikuti
-- kategori sedangkan item verifikasi sudah mengikuti aktivitas.
-- Aman dijalankan ulang.

-- ============================================================
-- 1. SIFAT DOKUMEN PADA ITEM VERIFIKASI
-- ============================================================

alter table public.claim_item_verifications
  add column if not exists is_required boolean not null default true;

comment on column public.claim_item_verifications.is_required is
  'false = dokumen opsional menurut Aktivitas Klaim saat klaim terakhir diteruskan / diajukan. Item nominal selalu true. (107)';

-- ============================================================
-- 2. PEMBEKUAN KLAIM YANG SUDAH DI FINANCE
-- ============================================================
-- Hanya pada penjalanan pertama (fungsi butir 4 belum ada): bila diulang, klaim
-- yang diteruskan dengan daftar baru tidak boleh ditambahi syarat lama.

do $$
declare
  v_documents integer;
  v_amounts   integer;
begin
  if to_regprocedure('public.claim_sync_document_items(uuid, uuid)') is not null then
    raise notice 'Pembekuan dilewati: migrasi 107 sudah pernah dijalankan';
    return;
  end if;

  insert into public.claim_item_verifications (campaign_id, item_type, document_type_id, status)
  select c.id, 'document', r.document_type_id, 'pending'
    from public.campaigns c
    join public.claim_requirements r on r.promotion_category_id = c.promotion_category_id
   where c.status in ('claim_submitted', 'claim_verified', 'ready_to_pay', 'paid', 'completed')
     and c.is_national is not true
  on conflict (campaign_id, document_type_id) do nothing;
  get diagnostics v_documents = row_count;

  insert into public.claim_item_verifications (campaign_id, item_type, document_type_id, status)
  select c.id, 'amount', null, 'pending'
    from public.campaigns c
   where c.status in ('claim_submitted', 'claim_verified', 'ready_to_pay', 'paid', 'completed')
     and c.is_national is not true
     and not exists (
       select 1 from public.claim_item_verifications civ
        where civ.campaign_id = c.id and civ.item_type = 'amount'
     );
  get diagnostics v_amounts = row_count;

  raise notice 'Pembekuan: % item dokumen dan % item nominal dilengkapi', v_documents, v_amounts;
end
$$;

-- ============================================================
-- 3. AKTIVITAS WAJIB TETAPI KOSONG
-- ============================================================

create or replace function public.claim_activity_missing(
  p_promotion_category_id uuid,
  p_claim_activity_id     uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_claim_activity_id is null
     and exists (
       select 1
         from public.claim_activity_categories l
         join public.claim_activities a on a.id = l.claim_activity_id
        where l.promotion_category_id = p_promotion_category_id
          and a.is_active
     );
$$;

comment on function public.claim_activity_missing(uuid, uuid) is
  'true bila kategori promosi punya Aktivitas Klaim aktif tetapi SKP belum memilikinya; klaimnya tidak dapat dikirim. Kategori tanpa aktivitas = false. Padanan claimActivityMissing di lib/claim-document-list.ts. (107)';

revoke all on function public.claim_activity_missing(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_activity_missing(uuid, uuid) to service_role;

-- ============================================================
-- 4. SAMAKAN ITEM DOKUMEN DENGAN DAFTAR AKTIVITAS
-- ============================================================

create or replace function public.claim_sync_document_items(
  p_campaign_id       uuid,
  p_claim_activity_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Dokumen yang tidak lagi diminta keluar dari verifikasi. Filenya tetap ada
  -- (tampil di "Dokumen lain").
  delete from public.claim_item_verifications civ
   where civ.campaign_id = p_campaign_id
     and civ.item_type = 'document'
     and not exists (
       select 1 from public.claim_activity_documents d
        where d.claim_activity_id = p_claim_activity_id
          and d.document_type_id = civ.document_type_id
     );

  -- Item yang sudah ada: hanya sifatnya diperbarui, keputusan tetap.
  insert into public.claim_item_verifications (campaign_id, item_type, document_type_id, status, is_required)
  select p_campaign_id, 'document', d.document_type_id, 'pending', d.is_required
    from public.claim_activity_documents d
   where d.claim_activity_id = p_claim_activity_id
  on conflict (campaign_id, document_type_id)
    do update set is_required = excluded.is_required;
end;
$$;

comment on function public.claim_sync_document_items(uuid, uuid) is
  'Menyamakan item verifikasi dokumen sebuah klaim dengan daftar dokumen Aktivitas Klaim: yang tidak diminta keluar, yang kurang ditambah (pending), keputusan yang masih diminta dipertahankan. Aktivitas kosong = tanpa item dokumen. Hanya dipanggil saat klaim diteruskan / diajukan ke Finance. (107)';

revoke all on function public.claim_sync_document_items(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_sync_document_items(uuid, uuid) to service_role;

-- ============================================================
-- 5a. KIRIM KE PUSAT
-- ============================================================
-- Identik dengan 089, ditambah penolakan Aktivitas Klaim kosong.

create or replace function public.send_claim_to_pusat(
  p_campaign_id uuid,
  p_actor_id    uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c     public.campaigns;
  v_actor public.users;
begin
  -- Kunci baris: dua pengiriman bersamaan diantrekan, yang kedua ditolak.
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

  if v_c.is_national then
    raise exception 'SKP Nasional tidak dikirim ke Pusat — klaim dikirim dari klaim turunannya' using errcode = 'P0001';
  end if;

  if v_actor.role::text not in ('admin', 'superadmin') then
    if v_actor.role::text <> 'distributor' then
      raise exception 'Hanya distributor atau admin yang dapat mengirim klaim ke Pusat' using errcode = 'P0001';
    end if;
    if public.distributor_campaign_access(
         v_c,
         row(v_actor.id, v_actor.distributor_id, v_actor.distributor_scope, v_actor.region_id)::public.distributor_viewer
       ) is distinct from 'act' then
      raise exception 'Anda tidak berhak mengirim klaim SKP ini' using errcode = 'P0001';
    end if;
  end if;

  if not exists (select 1 from public.claim_pusat_officer_ids(p_campaign_id)) then
    raise exception 'Perusahaan distributor SKP ini tidak punya petugas Pusat — klaim diajukan langsung ke Finance' using errcode = 'P0001';
  end if;

  if v_c.status = 'pusat_review' then
    raise exception 'Klaim ini sudah dikirim dan sedang menunggu Pusat' using errcode = 'P0001';
  end if;
  if v_c.status not in ('approved', 'ongoing', 'paid') then
    raise exception 'Klaim hanya dapat dikirim ke Pusat saat SKP berstatus Disetujui, Berjalan, atau Dibayar' using errcode = 'P0001';
  end if;

  if public.claim_activity_missing(v_c.promotion_category_id, v_c.claim_activity_id) then
    raise exception 'Aktivitas Klaim belum ditentukan, hubungi admin' using errcode = 'P0001';
  end if;

  -- pre_pusat_status dan pusat_return_note diisi trigger campaigns_guard_pusat_review.
  update public.campaigns
     set status = 'pusat_review',
         claim_submitted_by = p_actor_id
   where id = p_campaign_id;

  insert into public.claim_events (campaign_id, actor_id, action)
  values (p_campaign_id, p_actor_id, 'sent_to_pusat');
end;
$$;

comment on function public.send_claim_to_pusat(uuid, uuid) is
  'Mengirim klaim ke Pusat: Disetujui / Berjalan / Dibayar → Menunggu Pusat. Pelaku = distributor yang boleh bertindak atas SKP itu, atau admin; perusahaan SKP harus punya petugas Pusat efektif. Ditolak bila Aktivitas Klaim wajib tetapi kosong. Pelaku menjadi pemegang klaim; riwayat mencatat sent_to_pusat. Hanya service_role. Padanan sendToPusatError di lib/claim-flow-route.ts. (089, 107)';

revoke all on function public.send_claim_to_pusat(uuid, uuid) from public, anon, authenticated;
grant execute on function public.send_claim_to_pusat(uuid, uuid) to service_role;

-- ============================================================
-- 5b. TERUSKAN KE FINANCE
-- ============================================================
-- Identik dengan 095, kecuali: penolakan Aktivitas Klaim kosong, syarat Surat
-- Pengantar Klaim, dan pembuatan item dokumen (butir 4).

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

  -- Surat Pengantar Klaim wajib ada filenya hanya bila Aktivitas Klaim SKP
  -- mewajibkannya.
  if exists (
    select 1
      from public.claim_activity_documents r
      join public.claim_document_types t on t.id = r.document_type_id
     where r.claim_activity_id = v_c.claim_activity_id
       and r.is_required
       and lower(trim(t.name)) = 'surat pengantar klaim'
       and not exists (
         select 1 from public.campaign_files f
          where f.campaign_id = p_campaign_id
            and f.document_type_id = t.id
       )
  ) then
    raise exception 'Surat Pengantar Klaim belum diunggah — unggah dulu sebelum meneruskan ke Finance' using errcode = 'P0001';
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
  'Meneruskan klaim ke Finance: Menunggu Pusat → Klaim Diajukan. Pelaku = petugas Pusat efektif SKP itu atau admin. Wajib No. / Nilai > 0 / Tanggal Invoice (tidak melewati hari ini, WIB) dan file Surat Pengantar Klaim bila Aktivitas Klaim mewajibkannya; ditolak bila Aktivitas Klaim wajib tetapi kosong. Invoice disimpan sebagai satu baris realisasi siklus berjalan lewat claim_cycle_store_invoice (catatan realisasi siklus itu digantikan; setelah Dibayar baris baru), claim_amount = Nilai Invoice, item dokumen disamakan dengan daftar Aktivitas Klaim (claim_sync_document_items); bila invoice berbeda dari yang tersimpan, item Nilai Invoice kembali menunggu (keputusan dokumen tetap). Riwayat mencatat forwarded_to_finance. Hanya service_role. Padanan forwardToFinanceError di lib/claim-flow-route.ts. (090, 092, 095, 107)';

revoke all on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) from public, anon, authenticated;
grant execute on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) to service_role;

-- ============================================================
-- 5c. SUBMIT KLAIM TANPA TAHAP PUSAT
-- ============================================================
-- Identik dengan 095, kecuali: penolakan Aktivitas Klaim kosong dan pembuatan
-- item dokumen (butir 4).

create or replace function public.submit_claim_direct(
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
begin
  -- Kunci baris: dua pengajuan bersamaan diantrekan, yang kedua ditolak.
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

  if v_c.is_national then
    raise exception 'SKP Nasional tidak menerima pengajuan klaim — klaim diajukan dari klaim turunannya' using errcode = 'P0001';
  end if;

  if v_actor.role::text not in ('admin', 'superadmin') then
    if v_actor.role::text <> 'distributor' then
      raise exception 'Hanya distributor atau admin yang dapat mengajukan klaim' using errcode = 'P0001';
    end if;
    if public.distributor_campaign_access(
         v_c,
         row(v_actor.id, v_actor.distributor_id, v_actor.distributor_scope, v_actor.region_id)::public.distributor_viewer
       ) is distinct from 'act' then
      raise exception 'Anda tidak berhak mengajukan klaim SKP ini' using errcode = 'P0001';
    end if;
  end if;

  if exists (select 1 from public.claim_pusat_officer_ids(p_campaign_id)) then
    raise exception 'Perusahaan distributor SKP ini punya petugas Pusat — klaim dikirim lewat Kirim ke Pusat' using errcode = 'P0001';
  end if;

  if v_c.status not in ('approved', 'ongoing', 'paid') then
    raise exception 'Klaim hanya dapat diajukan saat SKP berstatus Disetujui, Berjalan, atau Dibayar' using errcode = 'P0001';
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

  -- Dibayar → siklus klaim baru: invoice baru (baris lama tetap sebagai
  -- riwayat siklus sebelumnya) dan verifikasi diulang dari nol.
  v_new_cycle := v_c.status = 'paid';
  if v_new_cycle then
    delete from public.claim_item_verifications where campaign_id = p_campaign_id;
  end if;

  -- Invoice = satu baris realisasi siklus berjalan. Pengajuan ulang setelah
  -- Batalkan Pengajuan memperbarui baris yang sama; realisasi yang sudah
  -- dicatat Finance pada siklus ini digantikan (Fase 8).
  select * into v_stored
    from public.claim_cycle_store_invoice(
      p_campaign_id,
      case when v_new_cycle then null else v_c.claim_invoice_realization_id end,
      v_c.claim_cycle_started_at,
      v_new_cycle, p_actor_id, v_number, p_invoice_amount, p_invoice_date
    );

  -- Pengaju menjadi pemegang klaim. pre_pusat_status dan pusat_return_note
  -- dikosongkan trigger: klaim ini tidak lewat tahap Pusat.
  update public.campaigns
     set status = 'claim_submitted',
         claim_amount = p_invoice_amount,
         claim_submitted_at = now(),
         claim_submitted_by = p_actor_id,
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

  -- Invoice berubah → keputusan Finance atas Nilai Invoice lama tidak berlaku.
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
  values (p_campaign_id, p_actor_id, 'submitted', p_invoice_amount, v_note);
end;
$$;

comment on function public.submit_claim_direct(uuid, uuid, text, bigint, date) is
  'Submit Klaim tanpa tahap Pusat: Disetujui / Berjalan / Dibayar → Klaim Diajukan. Pelaku = distributor yang boleh bertindak atas SKP itu atau admin; ditolak bila perusahaan SKP punya petugas Pusat efektif atau Aktivitas Klaim wajib tetapi kosong. Wajib No. / Nilai > 0 / Tanggal Invoice (tidak melewati hari ini, WIB). Invoice disimpan sebagai satu baris realisasi siklus berjalan lewat claim_cycle_store_invoice (catatan realisasi siklus itu digantikan; dari Dibayar selalu baris baru dan verifikasi diulang), claim_amount = Nilai Invoice, pengaju menjadi pemegang klaim, item dokumen disamakan dengan daftar Aktivitas Klaim (claim_sync_document_items). Riwayat mencatat submitted. Hanya service_role. Padanan submitClaimDirectError di lib/claim-flow-route.ts. (094, 095, 107)';

revoke all on function public.submit_claim_direct(uuid, uuid, text, bigint, date) from public, anon, authenticated;
grant execute on function public.submit_claim_direct(uuid, uuid, text, bigint, date) to service_role;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- supabase/tests/107_claim_documents_by_activity.sql -- harus "SEMUA LOLOS"
-- lalu 090, 092, 093, 094, 095, 096 (versi yang sudah disesuaikan)
--
-- Klaim di Finance tanpa item nominal; harus 0 baris:
--   select c.skp_number from public.campaigns c
--    where c.status in ('claim_submitted', 'claim_verified', 'ready_to_pay', 'paid', 'completed')
--      and c.is_national is not true
--      and not exists (select 1 from public.claim_item_verifications v
--                       where v.campaign_id = c.id and v.item_type = 'amount');
