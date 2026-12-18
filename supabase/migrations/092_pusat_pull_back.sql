-- 092 — Alur Klaim via Pusat, Fase 5: Pusat menarik kembali setelah diteruskan.
-- (plans/plan-alur-klaim-via-pusat.md)
--
-- Lapis kedua (database) untuk aturan yang ditegakkan aplikasi di
-- lib/claim-flow-route.ts (pullBackToPusatError, isPusatRouteClaim):
--
--   Setelah klaim diteruskan (Klaim Diajukan lewat jalur Pusat), petugas Pusat
--   efektif (atau admin) dapat menariknya kembali ke Menunggu Pusat selama
--   Finance belum menyetujuinya (Terverifikasi). Invoice tetap tersimpan dan
--   dapat diubah saat diteruskan lagi. Cabang tidak dapat menarik atau
--   membatalkan klaim jalur Pusat yang sudah diteruskan.
--
-- "Klaim jalur Pusat" = Klaim Diajukan dengan pre_pusat_status terisi
-- (dipertahankan forward_claim_to_finance sejak 090/091).
--
-- Isi:
--   1. Trigger campaigns_guard_pusat_review (091), ditambah:
--      a. Klaim Diajukan → Menunggu Pusat (Tarik ke Pusat): hanya klaim jalur
--         Pusat; status asal (pre_pusat_status) dipertahankan, bukan ditimpa.
--      b. Klaim Diajukan → Disetujui / Berjalan (batal klaim jalur lama) pada
--         klaim jalur Pusat: ditolak untuk pengguna login selain admin. Bila
--         admin / hak layanan yang memindah, tanda jalur Pusat dikosongkan.
--      c. Disetujui / Berjalan → Klaim Diajukan (Submit Klaim langsung, tanpa
--         tahap Pusat): tanda jalur Pusat dikosongkan, supaya sisa
--         pre_pusat_status lama tidak membuat klaim langsung dikira jalur Pusat.
--   2. Fungsi pull_claim_back_to_pusat(SKP, pelaku) — hanya service_role.
--   3. Fungsi forward_claim_to_finance (090), ditambah: bila invoice yang
--      diteruskan berbeda dari yang tersimpan (No. / Nilai / Tanggal), item
--      verifikasi Nilai Invoice kembali ke "menunggu" — keputusan Finance atas
--      angka lama tidak berlaku untuk angka baru. Keputusan atas dokumen tidak
--      disentuh. Invoice yang sama persis → semua keputusan tetap.
--
-- Tidak berubah:
--   - Klaim Diajukan lama (tanpa pre_pusat_status): batal klaim jalur lama
--     tetap berjalan seperti biasa.
--   - Setelah ditarik, klaim berstatus Menunggu Pusat biasa: Teruskan,
--     Kembalikan ke Cabang, dan Tarik Kembali (091) berlaku apa adanya.
--
-- Aman dijalankan sebelum push aplikasi Fase 5: tidak ada yang memanggil
-- pull_claim_back_to_pusat sampai aplikasi baru aktif. Satu-satunya perubahan
-- yang langsung terasa: cabang tidak bisa lagi "Batalkan Klaim" pada klaim yang
-- sudah diteruskan Pusat (aplikasi lama menampilkan pesan penolakan database).
-- Prasyarat: migrasi 088–091 sudah dijalankan.

do $$
begin
  if to_regprocedure('public.return_claim_to_cabang(uuid, uuid, text)') is null then
    raise exception 'Migrasi 091_pusat_return_withdraw.sql belum dijalankan — jalankan 088–091 dulu, baru 092';
  end if;
end
$$;

-- ============================================================
-- 1. TRIGGER: Tarik ke Pusat + batal klaim pada klaim jalur Pusat
-- ============================================================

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
    raise exception 'Invoice klaim hanya dapat diisi lewat tombol Teruskan ke Finance'
      using errcode = '42501';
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

  elsif new.status = 'claim_submitted' and old.status in ('approved', 'ongoing') then
    -- Submit Klaim langsung ke Finance (tanpa tahap Pusat): bukan jalur Pusat.
    new.pre_pusat_status := null;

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
-- 2. TARIK KE PUSAT (petugas Pusat, setelah diteruskan)
-- ============================================================

create or replace function public.pull_claim_back_to_pusat(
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
  -- Kunci baris: Tarik ke Pusat dan persetujuan Finance bersamaan diantrekan;
  -- yang kedua melihat status yang sudah berubah.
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

  if v_actor.role::text not in ('admin', 'superadmin')
     and not exists (
       select 1 from public.claim_pusat_officer_ids(p_campaign_id) as ids(id)
        where ids.id = p_actor_id
     ) then
    raise exception 'Hanya petugas Pusat atau admin yang dapat menarik klaim ke Pusat' using errcode = 'P0001';
  end if;

  if v_c.status in ('claim_verified', 'ready_to_pay', 'paid', 'completed') then
    raise exception 'Klaim sudah disetujui Finance — tidak dapat ditarik ke Pusat' using errcode = 'P0001';
  end if;
  if v_c.status <> 'claim_submitted' then
    raise exception 'Hanya klaim yang sudah diteruskan ke Finance yang dapat ditarik ke Pusat' using errcode = 'P0001';
  end if;
  if v_c.pre_pusat_status is null then
    raise exception 'Klaim ini tidak diteruskan lewat Pusat — tidak dapat ditarik ke Pusat' using errcode = 'P0001';
  end if;

  -- pre_pusat_status dipertahankan trigger butir 1. Invoice (baris realisasi,
  -- claim_amount, penunjuk) dan item verifikasi tidak disentuh.
  update public.campaigns
     set status = 'pusat_review'
   where id = p_campaign_id;

  insert into public.claim_events (campaign_id, actor_id, action, note)
  values (p_campaign_id, p_actor_id, 'withdrawn', 'Ditarik dari Finance ke tahap Pusat');
end;
$$;

comment on function public.pull_claim_back_to_pusat(uuid, uuid) is
  'Petugas Pusat menarik klaim yang sudah diteruskan: Klaim Diajukan (jalur Pusat) → Menunggu Pusat, selama belum Terverifikasi. Pelaku = petugas Pusat efektif SKP itu atau admin. Invoice dan keputusan verifikasi tetap tersimpan. Riwayat mencatat withdrawn dengan tahap asal di note. Hanya service_role. Padanan pullBackToPusatError di lib/claim-flow-route.ts. (092)';

revoke all on function public.pull_claim_back_to_pusat(uuid, uuid) from public;
revoke all on function public.pull_claim_back_to_pusat(uuid, uuid) from anon, authenticated;
grant execute on function public.pull_claim_back_to_pusat(uuid, uuid) to service_role;

-- ============================================================
-- 3. TERUSKAN KE FINANCE: invoice berubah → Nilai Invoice diperiksa ulang
-- ============================================================
-- Sama dengan 090, ditambah v_changed dan pengaturan ulang item nominal.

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
  v_c        public.campaigns;
  v_actor    public.users;
  v_number   text := nullif(trim(coalesce(p_invoice_number, '')), '');
  v_today    date := (now() at time zone 'Asia/Jakarta')::date;
  v_real_id  uuid;
  v_old      public.realizations;
  -- Invoice yang diteruskan berbeda dari yang tersimpan (atau belum ada).
  v_changed  boolean := true;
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

  -- Surat Pengantar Klaim wajib ada filenya hanya bila kategori promosi SKP
  -- mencantumkannya di syarat dokumen klaim.
  if exists (
    select 1
      from public.claim_requirements r
      join public.claim_document_types t on t.id = r.document_type_id
     where r.promotion_category_id = v_c.promotion_category_id
       and lower(trim(t.name)) = 'surat pengantar klaim'
       and not exists (
         select 1 from public.campaign_files f
          where f.campaign_id = p_campaign_id
            and f.document_type_id = t.id
       )
  ) then
    raise exception 'Surat Pengantar Klaim belum diunggah — unggah dulu sebelum meneruskan ke Finance' using errcode = 'P0001';
  end if;

  -- Siklus klaim baru setelah Dibayar: verifikasi diulang dari nol.
  if v_c.pre_pusat_status = 'paid' and v_c.claim_invoice_realization_id is null then
    delete from public.claim_item_verifications where campaign_id = p_campaign_id;
  end if;

  -- Invoice = baris realisasi. Klaim yang sudah pernah diteruskan pada siklus
  -- ini memperbarui baris yang sama, bukan menambah baris kedua. Bila baris itu
  -- sudah dihapus Finance, baris baru dibuat.
  if v_c.claim_invoice_realization_id is not null then
    select * into v_old
      from public.realizations
     where id = v_c.claim_invoice_realization_id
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

  -- Pemegang klaim (claim_submitted_by) tetap cabang yang mengirim: revisi
  -- dokumen cabang kembali kepadanya. pre_pusat_status dipertahankan sebagai
  -- tanda klaim ini masuk lewat tahap Pusat.
  update public.campaigns
     set status = 'claim_submitted',
         claim_amount = p_invoice_amount,
         claim_submitted_at = now(),
         claim_invoice_realization_id = v_real_id
   where id = p_campaign_id;

  -- Item verifikasi: satu per dokumen wajib kategori + satu item nominal.
  -- Item dokumen yang sudah ada tidak disentuh.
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

  -- Invoice berubah → keputusan Finance atas Nilai Invoice lama (Diterima
  -- maupun Revisi Diminta) tidak berlaku lagi: item kembali menunggu. Catatan
  -- lamanya tetap ada di riwayat klaim.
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
    p_campaign_id, p_actor_id, 'forwarded_to_finance', p_invoice_amount,
    format('No. Invoice %s · tanggal %s', v_number, to_char(p_invoice_date, 'DD-MM-YYYY'))
  );
end;
$$;

comment on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) is
  'Meneruskan klaim ke Finance: Menunggu Pusat → Klaim Diajukan. Pelaku = petugas Pusat efektif SKP itu atau admin. Wajib No. / Nilai > 0 / Tanggal Invoice (tidak melewati hari ini, WIB) dan file Surat Pengantar Klaim bila kategori mewajibkannya. Invoice disimpan sebagai baris realisasi (diperbarui bila siklus ini sudah punya), claim_amount = Nilai Invoice, item verifikasi dibuat; bila invoice berbeda dari yang tersimpan, item Nilai Invoice kembali menunggu (keputusan dokumen tetap). Riwayat mencatat forwarded_to_finance. Hanya service_role. Padanan forwardToFinanceError di lib/claim-flow-route.ts. (090, 092)';

revoke all on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) from public;
revoke all on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) from anon, authenticated;
grant execute on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) to service_role;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- \i supabase/tests/092_pusat_pull_back.sql        -- harus "SEMUA LOLOS"
-- \i supabase/tests/091_pusat_return_withdraw.sql  -- Kembalikan / Tarik Kembali tetap lolos
-- \i supabase/tests/090_pusat_forward.sql          -- Teruskan tetap lolos
-- \i supabase/tests/089_pusat_review_send.sql      -- Kirim ke Pusat tetap lolos
