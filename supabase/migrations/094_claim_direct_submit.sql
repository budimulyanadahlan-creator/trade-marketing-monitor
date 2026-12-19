-- 094 — Alur Klaim via Pusat, Fase 7: jalur tanpa Pusat.
-- (plans/plan-alur-klaim-via-pusat.md)
--
-- Lapis kedua (database) untuk aturan yang ditegakkan aplikasi di
-- lib/claim-flow-route.ts (submitClaimDirectError, updateClaimInvoiceError):
--
--   Di perusahaan tanpa petugas Pusat efektif, cabang mengajukan klaim langsung
--   ke Finance dari Disetujui / Berjalan / Dibayar dengan No. / Nilai / Tanggal
--   Invoice. Invoice disimpan sebagai baris realisasi, claim_amount = Nilai
--   Invoice, item verifikasi dibuat, riwayat mencatat submitted. Bila Finance
--   meminta revisi atas Nilai Invoice, pemegang klaim memperbaiki invoicenya
--   sendiri tanpa membatalkan klaim.
--
-- Isi:
--   1. Trigger campaigns_guard_pusat_review (093), ditambah:
--      a. pengajuan langsung (Disetujui / Berjalan / Dibayar → Klaim Diajukan)
--         hanya lewat fungsi submit_claim_direct — pengguna login selain admin
--         tidak lagi dapat memindah status itu sendiri (Submit Klaim lama tanpa
--         invoice, dan jalan pintas melewati tahap Pusat);
--      b. Dibayar → Disetujui / Berjalan (Finance mencatat realisasi baru)
--         mengosongkan penunjuk invoice: klaim berikutnya adalah siklus baru
--         dan tidak menimpa baris invoice siklus yang sudah dibayar.
--   2. Fungsi submit_claim_direct(SKP, pelaku, no, nilai, tanggal) — hanya
--      service_role.
--   3. Fungsi update_claim_invoice (093) diperluas: pada klaim tanpa tahap
--      Pusat (atau yang petugas Pusatnya sudah tidak ada), pemegang klaim yang
--      memperbaiki invoice. Klaim jalur Pusat tetap hanya petugas Pusat.
--
-- Tidak berubah:
--   - Batalkan Pengajuan oleh pemegang klaim pada klaim tanpa tahap Pusat
--     (Klaim Diajukan → Berjalan). Baris invoice dan penunjuknya tetap, jadi
--     pengajuan ulang memperbarui baris yang sama.
--   - Klaim Diajukan lama (nominal ketikan cabang, tanpa invoice): cabang tetap
--     mengubah nominal saat item nominalnya diminta revisi.
--   - Policy RLS campaigns_update_distributor_claim dibiarkan; trigger butir 1a
--     yang menolak, supaya penolakannya berpesan jelas (bukan 0 baris diam-diam).
--
-- PERHATIAN urutan rilis: setelah migrasi ini jalan, tombol Submit Klaim versi
-- aplikasi LAMA (tanpa invoice) ditolak database sampai aplikasi Fase 7 aktif.
-- Jalankan migrasi ini berdekatan dengan push aplikasinya.
-- Prasyarat: migrasi 088–093 sudah dijalankan.

do $$
begin
  if to_regprocedure('public.update_claim_invoice(uuid, uuid, text, bigint, date)') is null then
    raise exception 'Migrasi 093_pusat_invoice_revision.sql belum dijalankan — jalankan 088–093 dulu, baru 094';
  end if;
end
$$;

-- ============================================================
-- 1. TRIGGER: pengajuan langsung hanya lewat fungsi; siklus baru setelah Dibayar
-- ============================================================
-- Sama dengan 093, ditambah butir 1a dan 1b di kepala migrasi.

create or replace function public.campaigns_guard_pusat_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_is_admin boolean;
begin
  v_is_admin := v_uid is null or exists (
    select 1 from public.users u
     where u.id = v_uid
       and u.role in ('admin', 'superadmin')
       and u.is_active = true
  );

  if new.claim_invoice_realization_id is distinct from old.claim_invoice_realization_id
     and not v_is_admin then
    raise exception 'Invoice klaim hanya dapat diisi lewat tombol Teruskan ke Finance atau Submit Klaim'
      using errcode = '42501';
  end if;

  -- Fase 6: nominal klaim ber-invoice = Nilai Invoice (baris realisasi). Selama
  -- Klaim Diajukan angkanya hanya berubah lewat update_claim_invoice.
  if new.claim_amount is distinct from old.claim_amount
     and old.status = 'claim_submitted' and new.status = 'claim_submitted'
     and old.claim_invoice_realization_id is not null
     and not v_is_admin then
    raise exception 'Nominal klaim ini adalah Nilai Invoice — hanya dapat diubah lewat Ubah Invoice'
      using errcode = '42501';
  end if;

  -- Fase 7: Dibayar → Disetujui / Berjalan = siklus klaim baru dimulai (Finance
  -- mencatat realisasi lagi). Invoice siklus yang sudah dibayar dilepas supaya
  -- pengajuan berikutnya membuat baris baru, bukan menimpanya. Ditaruh setelah
  -- pemeriksaan di atas: pengosongan ini dilakukan sistem, bukan pengguna.
  if old.status = 'paid' and new.status in ('approved', 'ongoing') then
    new.claim_invoice_realization_id := null;
  end if;

  if new.status = 'pusat_review' and old.status is distinct from 'pusat_review' then
    if not v_is_admin then
      raise exception 'Klaim hanya dapat dipindahkan ke Pusat lewat tombol Kirim ke Pusat atau Tarik ke Pusat'
        using errcode = '42501';
    end if;
    if new.is_national then
      raise exception 'SKP Nasional tidak dikirim ke Pusat — klaim dikirim dari klaim turunannya'
        using errcode = '23514';
    end if;

    if old.status = 'claim_submitted' then
      -- Tarik ke Pusat (Fase 5): hanya klaim yang diteruskan lewat Pusat.
      if old.pre_pusat_status is null then
        raise exception 'Klaim ini tidak diteruskan lewat Pusat — tidak dapat ditarik ke Pusat'
          using errcode = '23514';
      end if;
      -- Status asal sebelum Kirim ke Pusat dipertahankan (bukan Klaim
      -- Diajukan), supaya Kembalikan ke Cabang tetap memulihkan status semula.
      new.pre_pusat_status  := old.pre_pusat_status;
      new.pusat_return_note := null;
    else
      if old.status not in ('approved', 'ongoing', 'paid') then
        raise exception 'Klaim hanya dapat dikirim ke Pusat saat SKP berstatus Disetujui, Berjalan, atau Dibayar'
          using errcode = '23514';
      end if;
      if not exists (select 1 from public.claim_pusat_officer_ids(new.id)) then
        raise exception 'Perusahaan distributor SKP ini tidak punya petugas Pusat — klaim diajukan langsung ke Finance'
          using errcode = '23514';
      end if;

      new.pre_pusat_status  := old.status;
      new.pusat_return_note := null;
      -- Dibayar → kiriman berikutnya adalah siklus klaim baru dengan invoice baru.
      if old.status = 'paid' then
        new.claim_invoice_realization_id := null;
      end if;
    end if;

  elsif old.status = 'pusat_review' and new.status is distinct from 'pusat_review' then
    -- Keluar dari Menunggu Pusat hanya oleh admin / hak layanan
    -- (forward_claim_to_finance, return_claim_to_cabang, withdraw_claim_from_pusat).
    if not v_is_admin then
      raise exception 'Klaim yang menunggu Pusat hanya dapat dipindahkan oleh petugas Pusat atau admin'
        using errcode = '42501';
    end if;
    -- Diteruskan → status asal dipertahankan sebagai tanda jalur Pusat.
    -- Dikembalikan / ditarik / dipindah admin → SKP kembali seperti sebelum dikirim.
    if new.status <> 'claim_submitted' then
      new.pre_pusat_status := null;
    end if;

  elsif old.status = 'claim_submitted' and new.status in ('approved', 'ongoing') then
    -- Batal klaim jalur lama. Pada klaim jalur Pusat, cabang tidak boleh:
    -- hanya petugas Pusat yang menariknya (pull_claim_back_to_pusat).
    if old.pre_pusat_status is not null and not v_is_admin then
      raise exception 'Klaim ini diteruskan lewat Pusat — hanya petugas Pusat yang dapat menariknya kembali dari Finance'
        using errcode = '42501';
    end if;
    new.pre_pusat_status := null;

  elsif new.status = 'claim_submitted' and old.status in ('approved', 'ongoing', 'paid') then
    -- Fase 7: pengajuan langsung ke Finance hanya lewat submit_claim_direct
    -- (hak layanan), yang mewajibkan invoice dan menolak perusahaan yang punya
    -- petugas Pusat. Admin tetap bisa sebagai jalan terakhir.
    if not v_is_admin then
      raise exception 'Klaim hanya dapat diajukan lewat tombol Submit Klaim — muat ulang halaman lalu ajukan lagi'
        using errcode = '42501';
    end if;
    -- Bukan jalur Pusat.
    new.pre_pusat_status  := null;
    new.pusat_return_note := null;

  elsif (new.pre_pusat_status is distinct from old.pre_pusat_status
         or new.pusat_return_note is distinct from old.pusat_return_note)
        and not v_is_admin then
    raise exception 'Status asal dan catatan Pusat tidak dapat diubah langsung'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

-- ============================================================
-- 2. SUBMIT KLAIM TANPA TAHAP PUSAT
-- ============================================================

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
  v_pointer   uuid;
  v_real_id   uuid;
  v_old       public.realizations;
  -- Invoice yang diajukan berbeda dari yang tersimpan (atau belum ada).
  v_changed   boolean := true;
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
  v_pointer := v_c.claim_invoice_realization_id;
  if v_c.status = 'paid' then
    v_pointer := null;
    delete from public.claim_item_verifications where campaign_id = p_campaign_id;
  end if;

  -- Invoice = baris realisasi. Pengajuan ulang pada siklus yang sama (setelah
  -- Batalkan Pengajuan) memperbarui baris yang sama, bukan menambah baris kedua.
  -- Bila baris itu sudah dihapus Finance, baris baru dibuat.
  if v_pointer is not null then
    select * into v_old
      from public.realizations
     where id = v_pointer
       and campaign_id = p_campaign_id;

    if found then
      v_changed := v_old.invoice_number is distinct from v_number
                or v_old.amount is distinct from p_invoice_amount
                or v_old.realization_date is distinct from p_invoice_date;

      update public.realizations
         set invoice_number   = v_number,
             amount           = p_invoice_amount,
             realization_date = p_invoice_date
       where id = v_old.id
      returning id into v_real_id;
    end if;
  end if;

  if v_real_id is null then
    insert into public.realizations (campaign_id, invoice_number, amount, realization_date, created_by)
    values (p_campaign_id, v_number, p_invoice_amount, p_invoice_date, p_actor_id)
    returning id into v_real_id;
  end if;

  -- Pengaju menjadi pemegang klaim. pre_pusat_status dan pusat_return_note
  -- dikosongkan trigger butir 1: klaim ini tidak lewat tahap Pusat.
  update public.campaigns
     set status = 'claim_submitted',
         claim_amount = p_invoice_amount,
         claim_submitted_at = now(),
         claim_submitted_by = p_actor_id,
         claim_invoice_realization_id = v_real_id
   where id = p_campaign_id;

  -- Item verifikasi: satu per dokumen wajib kategori + satu item nominal.
  -- Item yang sudah ada tidak disentuh.
  insert into public.claim_item_verifications (campaign_id, item_type, document_type_id, status)
  select p_campaign_id, 'document', r.document_type_id, 'pending'
    from public.claim_requirements r
   where r.promotion_category_id = v_c.promotion_category_id
     and not exists (
       select 1 from public.claim_item_verifications civ
        where civ.campaign_id = p_campaign_id
          and civ.document_type_id = r.document_type_id
     );

  insert into public.claim_item_verifications (campaign_id, item_type, document_type_id, status)
  select p_campaign_id, 'amount', null, 'pending'
   where not exists (
     select 1 from public.claim_item_verifications civ
      where civ.campaign_id = p_campaign_id
        and civ.item_type = 'amount'
   );

  -- Invoice berubah → keputusan Finance atas Nilai Invoice lama tidak berlaku.
  if v_changed then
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

  insert into public.claim_events (campaign_id, actor_id, action, claim_amount, note)
  values (
    p_campaign_id, p_actor_id, 'submitted', p_invoice_amount,
    format('No. Invoice %s · tanggal %s', v_number, to_char(p_invoice_date, 'DD-MM-YYYY'))
  );
end;
$$;

comment on function public.submit_claim_direct(uuid, uuid, text, bigint, date) is
  'Submit Klaim tanpa tahap Pusat: Disetujui / Berjalan / Dibayar → Klaim Diajukan. Pelaku = distributor yang boleh bertindak atas SKP itu atau admin; ditolak bila perusahaan SKP punya petugas Pusat efektif. Wajib No. / Nilai > 0 / Tanggal Invoice (tidak melewati hari ini, WIB). Invoice disimpan sebagai baris realisasi (diperbarui bila siklus ini sudah punya; dari Dibayar selalu baris baru dan verifikasi diulang), claim_amount = Nilai Invoice, pengaju menjadi pemegang klaim, item verifikasi dibuat. Riwayat mencatat submitted. Hanya service_role. Padanan submitClaimDirectError di lib/claim-flow-route.ts. (094)';

revoke all on function public.submit_claim_direct(uuid, uuid, text, bigint, date) from public;
revoke all on function public.submit_claim_direct(uuid, uuid, text, bigint, date) from anon, authenticated;
grant execute on function public.submit_claim_direct(uuid, uuid, text, bigint, date) to service_role;

-- ============================================================
-- 3. UBAH INVOICE: pemegang klaim pada klaim tanpa tahap Pusat
-- ============================================================
-- Sama dengan 093, kecuali penentuan pelaku: klaim yang diteruskan lewat Pusat
-- dan masih punya petugas Pusat → petugas Pusat; selain itu → pemegang klaim.

create or replace function public.update_claim_invoice(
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
  v_c       public.campaigns;
  v_actor   public.users;
  v_number  text := nullif(trim(coalesce(p_invoice_number, '')), '');
  v_today   date := (now() at time zone 'Asia/Jakarta')::date;
  v_old     public.realizations;
  v_real_id uuid;
  v_item    uuid;
  v_parts   text[] := '{}';
  v_note    text;
begin
  -- Kunci baris: Ubah Invoice, Tarik ke Pusat, dan persetujuan Finance yang
  -- bersamaan diantrekan; yang berikutnya melihat keadaan terbaru.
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

  if v_actor.role::text not in ('admin', 'superadmin') then
    if v_c.pre_pusat_status is not null
       and exists (select 1 from public.claim_pusat_officer_ids(p_campaign_id)) then
      -- Klaim jalur Pusat: invoice milik petugas Pusat.
      if not exists (
        select 1 from public.claim_pusat_officer_ids(p_campaign_id) as ids(id)
         where ids.id = p_actor_id
      ) then
        raise exception 'Hanya petugas Pusat atau admin yang dapat mengubah invoice klaim ini' using errcode = 'P0001';
      end if;
    else
      -- Tanpa tahap Pusat (atau petugasnya sudah tidak ada): invoice milik
      -- pemegang klaim, selama ia masih boleh bertindak atas SKP itu.
      if v_actor.role::text <> 'distributor'
         or v_c.claim_submitted_by is distinct from p_actor_id
         or public.distributor_campaign_access(
              v_c,
              row(v_actor.id, v_actor.distributor_id, v_actor.distributor_scope, v_actor.region_id)::public.distributor_viewer
            ) is distinct from 'act' then
        raise exception 'Hanya pemegang klaim atau admin yang dapat mengubah invoice klaim ini' using errcode = 'P0001';
      end if;
    end if;
  end if;

  if v_c.status <> 'claim_submitted' then
    raise exception 'Invoice hanya dapat diubah di sini saat klaim berstatus Klaim Diajukan' using errcode = 'P0001';
  end if;
  if v_c.claim_invoice_realization_id is null then
    raise exception 'Klaim ini tidak membawa invoice — tidak ada invoice yang dapat diubah' using errcode = 'P0001';
  end if;

  select civ.id into v_item
    from public.claim_item_verifications civ
   where civ.campaign_id = p_campaign_id
     and civ.item_type = 'amount'
     and civ.status = 'revision_requested'
   limit 1;

  if v_item is null then
    raise exception 'Invoice hanya dapat diubah saat Finance meminta revisi atas Nilai Invoice' using errcode = 'P0001';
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

  select * into v_old
    from public.realizations
   where id = v_c.claim_invoice_realization_id
     and campaign_id = p_campaign_id;

  if found then
    if v_old.amount is distinct from p_invoice_amount then
      v_parts := v_parts || format(
        'Nilai Invoice Rp %s → Rp %s',
        replace(to_char(v_old.amount, 'FM999,999,999,999,999,990'), ',', '.'),
        replace(to_char(p_invoice_amount, 'FM999,999,999,999,999,990'), ',', '.')
      );
    end if;
    if v_old.invoice_number is distinct from v_number then
      v_parts := v_parts || format('No. Invoice %s → %s', coalesce(v_old.invoice_number, '—'), v_number);
    end if;
    if v_old.realization_date is distinct from p_invoice_date then
      v_parts := v_parts || format(
        'Tanggal %s → %s',
        to_char(v_old.realization_date, 'DD-MM-YYYY'),
        to_char(p_invoice_date, 'DD-MM-YYYY')
      );
    end if;

    if array_length(v_parts, 1) is null then
      raise exception 'Invoice belum diubah — ubah No., Nilai, atau Tanggal Invoice' using errcode = 'P0001';
    end if;

    -- Baris realisasi siklus ini diperbarui, bukan ditambah.
    update public.realizations
       set invoice_number   = v_number,
           amount           = p_invoice_amount,
           realization_date = p_invoice_date
     where id = v_old.id
    returning id into v_real_id;

    v_note := array_to_string(v_parts, ' · ');
  else
    -- Baris invoice sudah dihapus: dibuat lagi, tetap satu baris per siklus.
    insert into public.realizations (campaign_id, invoice_number, amount, realization_date, created_by)
    values (p_campaign_id, v_number, p_invoice_amount, p_invoice_date, p_actor_id)
    returning id into v_real_id;

    v_note := format(
      'Invoice dicatat ulang: No. Invoice %s · Nilai Invoice Rp %s · tanggal %s',
      v_number,
      replace(to_char(p_invoice_amount, 'FM999,999,999,999,999,990'), ',', '.'),
      to_char(p_invoice_date, 'DD-MM-YYYY')
    );
  end if;

  -- Status, pemegang klaim, dan tanda jalur Pusat tidak disentuh: klaim tetap
  -- di Finance.
  update public.campaigns
     set claim_amount = p_invoice_amount,
         claim_invoice_realization_id = v_real_id
   where id = p_campaign_id;

  -- Angka baru belum diputuskan Finance. Catatan revisinya tetap ada di
  -- riwayat klaim (item_revision_requested).
  update public.claim_item_verifications
     set status = 'pending',
         note = null,
         actor_id = null,
         decided_at = null,
         updated_at = now()
   where id = v_item;

  insert into public.claim_events (campaign_id, actor_id, action, claim_amount, note)
  values (p_campaign_id, p_actor_id, 'invoice_updated', p_invoice_amount, v_note);
end;
$$;

comment on function public.update_claim_invoice(uuid, uuid, text, bigint, date) is
  'Mengubah invoice klaim yang sedang di Finance, saat Finance meminta revisi atas Nilai Invoice. Pelaku = admin, atau pemilik invoicenya: petugas Pusat efektif bila klaim diteruskan lewat Pusat dan petugasnya masih ada; selain itu pemegang klaim (claim_submitted_by) yang masih boleh bertindak atas SKP itu. Hanya Klaim Diajukan ber-invoice dengan item Nilai Invoice berstatus Revisi Diminta. Baris realisasi siklus itu dan claim_amount diperbarui (tanpa baris kedua), item Nilai Invoice kembali menunggu, status klaim tetap. Riwayat mencatat invoice_updated dengan nilai lama → baru di note. Hanya service_role. Padanan updateClaimInvoiceError di lib/claim-flow-route.ts. (093, 094)';

revoke all on function public.update_claim_invoice(uuid, uuid, text, bigint, date) from public;
revoke all on function public.update_claim_invoice(uuid, uuid, text, bigint, date) from anon, authenticated;
grant execute on function public.update_claim_invoice(uuid, uuid, text, bigint, date) to service_role;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- \i supabase/tests/094_claim_direct_submit.sql    -- harus "SEMUA LOLOS"
-- \i supabase/tests/093_pusat_invoice_revision.sql -- Ubah Invoice jalur Pusat tetap lolos
-- \i supabase/tests/092_pusat_pull_back.sql        -- Tarik ke Pusat tetap lolos
-- \i supabase/tests/091_pusat_return_withdraw.sql  -- Kembalikan / Tarik Kembali tetap lolos
-- \i supabase/tests/090_pusat_forward.sql          -- Teruskan tetap lolos
-- \i supabase/tests/089_pusat_review_send.sql      -- Kirim ke Pusat tetap lolos
