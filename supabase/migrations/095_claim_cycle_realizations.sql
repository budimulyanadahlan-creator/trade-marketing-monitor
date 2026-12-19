-- 095 — Alur Klaim via Pusat, Fase 8: realisasi di SKP distributor.
-- (plans/plan-alur-klaim-via-pusat.md)
--
-- Lapis kedua (database) untuk aturan yang ditegakkan aplikasi di
-- lib/claim-flow-route.ts (claimInvoiceDraft) dan app/actions/realizations.ts
-- (addRealizationAction):
--
--   Di SKP yang punya distributor, realisasi berasal dari invoice klaim —
--   Finance tidak lagi menambah realisasi sendiri. Realisasi yang sudah dicatat
--   Finance pada siklus klaim berjalan menjadi isian awal invoice, dan saat
--   invoice disimpan catatan itu DIGANTI, bukan ditambah: satu baris realisasi
--   per siklus klaim.
--
-- Siklus klaim:
--   Siklus berganti setiap kali SKP ditandai Dibayar. Kolom baru
--   campaigns.claim_cycle_started_at mencatat saat itu; baris realisasi yang
--   dibuat sesudahnya adalah milik siklus berjalan. Kosong = SKP belum pernah
--   dibayar, semua barisnya siklus berjalan. Sengaja tidak memakai paid_at:
--   tanggal bayar diketik Finance dan bisa dimundurkan.
--   Kiriman pertama setelah Dibayar selalu membuat baris baru dan tidak
--   mengganti apa pun.
--
-- Isi:
--   1. Kolom campaigns.claim_cycle_started_at + isian awal data lama.
--   2. Trigger campaigns_guard_pusat_review (094) + pencatatan awal siklus.
--   3. Trigger realizations_guard_distributor_skp: pengguna login selain admin
--      tidak dapat menambah realisasi di SKP distributor.
--   4. Fungsi claim_cycle_store_invoice — menyimpan invoice sebagai satu baris
--      realisasi siklus berjalan.
--   5. forward_claim_to_finance (092) dan submit_claim_direct (094) memakai
--      fungsi butir 4.
--
-- Tidak berubah: update_claim_invoice (Ubah Invoice saat revisi), hapus
-- realisasi oleh Finance, dan realisasi di SKP tanpa distributor.
--
-- Aman dijalankan sebelum push aplikasi Fase 8. Satu akibat langsung: tombol
-- Tambah Realisasi versi aplikasi lama ditolak database untuk Finance di SKP
-- distributor — jalankan berdekatan dengan push aplikasinya.
-- Prasyarat: migrasi 088–094 sudah dijalankan.

do $$
begin
  if to_regprocedure('public.submit_claim_direct(uuid, uuid, text, bigint, date)') is null then
    raise exception 'Migrasi 094_claim_direct_submit.sql belum dijalankan — jalankan 088–094 dulu, baru 095';
  end if;
end
$$;

-- ============================================================
-- 1. KOLOM AWAL SIKLUS KLAIM
-- ============================================================

alter table public.campaigns
  add column if not exists claim_cycle_started_at timestamptz;

comment on column public.campaigns.claim_cycle_started_at is
  'Awal siklus klaim berjalan: saat SKP terakhir ditandai Dibayar (diisi trigger campaigns_guard_pusat_review). Baris realisasi yang dibuat sesudahnya milik siklus berjalan dan digantikan invoice klaim saat disimpan. Kosong = belum pernah dibayar, semua baris realisasi siklus berjalan. (095)';

-- Data lama. SKP yang kini Dibayar / Selesai: semua realisasinya milik siklus
-- yang sudah lunas. SKP lain yang pernah dibayar: perkiraan terbaik = tanggal
-- bayarnya (saat migrasi ini ditulis tidak ada SKP distributor seperti itu).
update public.campaigns
   set claim_cycle_started_at = now()
 where status in ('paid', 'completed')
   and claim_cycle_started_at is null;

update public.campaigns
   set claim_cycle_started_at = paid_at
 where paid_at is not null
   and status not in ('paid', 'completed')
   and claim_cycle_started_at is null;

-- ============================================================
-- 2. TRIGGER: awal siklus dicatat saat Dibayar
-- ============================================================
-- Sama dengan 094, ditambah:
--   - claim_cycle_started_at tidak dapat diubah langsung oleh pengguna login
--     selain admin;
--   - menjadi Dibayar → claim_cycle_started_at = saat itu;
--   - meninggalkan Dibayar tanpa awal siklus (SKP yang dimasukkan langsung
--     berstatus Dibayar) → diisi saat itu.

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

  if new.claim_cycle_started_at is distinct from old.claim_cycle_started_at
     and not v_is_admin then
    raise exception 'Awal siklus klaim tidak dapat diubah langsung'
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

  -- Fase 8: siklus klaim berganti saat SKP ditandai Dibayar. Ditaruh setelah
  -- pemeriksaan di atas: pencatatan ini dilakukan sistem, bukan pengguna.
  if new.status = 'paid' and old.status is distinct from 'paid' then
    new.claim_cycle_started_at := now();
  elsif old.status = 'paid' and new.status is distinct from 'paid'
        and new.claim_cycle_started_at is null then
    new.claim_cycle_started_at := now();
  end if;

  -- Fase 7: Dibayar → Disetujui / Berjalan = siklus klaim baru dimulai (Finance
  -- mencatat realisasi lagi). Invoice siklus yang sudah dibayar dilepas supaya
  -- pengajuan berikutnya membuat baris baru, bukan menimpanya.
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
-- 3. TRIGGER: realisasi SKP distributor hanya dari invoice klaim
-- ============================================================
-- Policy realizations_all_admin_finance (041) tetap; trigger ini yang menolak,
-- supaya penolakannya berpesan jelas. Fungsi alur klaim berjalan dengan hak
-- layanan (tanpa pengguna login) dan tidak terkena. Admin tetap bisa sebagai
-- jalan terakhir. Hapus realisasi tidak diatur di sini.

create or replace function public.realizations_guard_distributor_skp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return new;
  end if;

  if exists (
    select 1 from public.users u
     where u.id = v_uid
       and u.role in ('admin', 'superadmin')
       and u.is_active = true
  ) then
    return new;
  end if;

  if exists (
    select 1 from public.campaigns c
     where c.id = new.campaign_id
       and c.distributor_id is not null
  ) then
    raise exception 'Realisasi SKP distributor berasal dari invoice klaim — tidak dicatat lewat Tambah Realisasi'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists realizations_guard_distributor_skp on public.realizations;
create trigger realizations_guard_distributor_skp
  before insert on public.realizations
  for each row execute function public.realizations_guard_distributor_skp();

-- ============================================================
-- 4. SIMPAN INVOICE = SATU BARIS REALISASI PER SIKLUS
-- ============================================================
-- Padanan claimInvoiceDraft di lib/claim-flow-route.ts.
--
--   p_pointer   = claim_invoice_realization_id (baris invoice siklus berjalan)
--   p_new_cycle = kiriman pertama setelah Dibayar: selalu baris baru, tidak
--                 ada yang diganti
--
-- Baris invoice: baris yang ditunjuk bila masih ada; kalau tidak, baris
-- realisasi terbaru siklus berjalan (catatan Finance) diambil alih; kalau
-- tidak ada juga, baris baru. Baris lain siklus berjalan dihapus.

create or replace function public.claim_cycle_store_invoice(
  p_campaign_id      uuid,
  p_pointer          uuid,
  p_cycle_started_at timestamptz,
  p_new_cycle        boolean,
  p_actor_id         uuid,
  p_invoice_number   text,
  p_invoice_amount   bigint,
  p_invoice_date     date,
  out o_realization_id uuid,
  -- Invoice berbeda dari yang tersimpan di baris yang ditunjuk (atau belum ada).
  out o_changed        boolean,
  -- Catatan realisasi siklus berjalan yang digantikan invoice ini.
  out o_replaced_count integer,
  out o_replaced_total numeric
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.realizations;
begin
  o_changed := true;
  o_replaced_count := 0;
  o_replaced_total := 0;

  if p_pointer is not null then
    select * into v_old
      from public.realizations
     where id = p_pointer
       and campaign_id = p_campaign_id;

    if found then
      o_realization_id := v_old.id;
      o_changed := v_old.invoice_number is distinct from p_invoice_number
                or v_old.amount is distinct from p_invoice_amount
                or v_old.realization_date is distinct from p_invoice_date;
    end if;
  end if;

  if not coalesce(p_new_cycle, false) then
    select count(*), coalesce(sum(z.amount), 0)
      into o_replaced_count, o_replaced_total
      from public.realizations z
     where z.campaign_id = p_campaign_id
       and z.id is distinct from o_realization_id
       and (p_cycle_started_at is null or z.created_at > p_cycle_started_at);
  end if;

  if o_realization_id is not null then
    update public.realizations
       set invoice_number   = p_invoice_number,
           amount           = p_invoice_amount,
           realization_date = p_invoice_date
     where id = o_realization_id;

  elsif o_replaced_count > 0 then
    -- Catatan Finance terbaru diambil alih menjadi baris invoice.
    select z.id into o_realization_id
      from public.realizations z
     where z.campaign_id = p_campaign_id
       and (p_cycle_started_at is null or z.created_at > p_cycle_started_at)
     order by z.created_at desc, z.realization_date desc, z.id desc
     limit 1;

    update public.realizations
       set invoice_number   = p_invoice_number,
           amount           = p_invoice_amount,
           realization_date = p_invoice_date,
           created_by       = p_actor_id
     where id = o_realization_id;

  else
    insert into public.realizations (campaign_id, invoice_number, amount, realization_date, created_by)
    values (p_campaign_id, p_invoice_number, p_invoice_amount, p_invoice_date, p_actor_id)
    returning id into o_realization_id;
  end if;

  if o_replaced_count > 0 then
    delete from public.realizations z
     where z.campaign_id = p_campaign_id
       and z.id <> o_realization_id
       and (p_cycle_started_at is null or z.created_at > p_cycle_started_at);
  end if;
end;
$$;

comment on function public.claim_cycle_store_invoice(uuid, uuid, timestamptz, boolean, uuid, text, bigint, date) is
  'Menyimpan invoice klaim sebagai satu baris realisasi siklus berjalan: memperbarui baris yang ditunjuk, atau mengambil alih catatan realisasi terbaru siklus itu, atau membuat baris baru; catatan realisasi lain siklus berjalan (dibuat setelah awal siklus) dihapus. Kiriman pertama setelah Dibayar (p_new_cycle) selalu baris baru tanpa penggantian. Dipakai forward_claim_to_finance dan submit_claim_direct. Hanya service_role. Padanan claimInvoiceDraft di lib/claim-flow-route.ts. (095)';

revoke all on function public.claim_cycle_store_invoice(uuid, uuid, timestamptz, boolean, uuid, text, bigint, date) from public;
revoke all on function public.claim_cycle_store_invoice(uuid, uuid, timestamptz, boolean, uuid, text, bigint, date) from anon, authenticated;
grant execute on function public.claim_cycle_store_invoice(uuid, uuid, timestamptz, boolean, uuid, text, bigint, date) to service_role;

-- ============================================================
-- 5a. TERUSKAN KE FINANCE
-- ============================================================
-- Sama dengan 092, kecuali penyimpanan invoice (butir 4) dan catatan riwayat
-- yang menyebut realisasi yang digantikan.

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
  'Meneruskan klaim ke Finance: Menunggu Pusat → Klaim Diajukan. Pelaku = petugas Pusat efektif SKP itu atau admin. Wajib No. / Nilai > 0 / Tanggal Invoice (tidak melewati hari ini, WIB) dan file Surat Pengantar Klaim bila kategori mewajibkannya. Invoice disimpan sebagai satu baris realisasi siklus berjalan lewat claim_cycle_store_invoice (catatan realisasi siklus itu digantikan; setelah Dibayar baris baru), claim_amount = Nilai Invoice, item verifikasi dibuat; bila invoice berbeda dari yang tersimpan, item Nilai Invoice kembali menunggu (keputusan dokumen tetap). Riwayat mencatat forwarded_to_finance. Hanya service_role. Padanan forwardToFinanceError di lib/claim-flow-route.ts. (090, 092, 095)';

revoke all on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) from public;
revoke all on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) from anon, authenticated;
grant execute on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) to service_role;

-- ============================================================
-- 5b. SUBMIT KLAIM TANPA TAHAP PUSAT
-- ============================================================
-- Sama dengan 094, kecuali penyimpanan invoice (butir 4) dan catatan riwayat.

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
  'Submit Klaim tanpa tahap Pusat: Disetujui / Berjalan / Dibayar → Klaim Diajukan. Pelaku = distributor yang boleh bertindak atas SKP itu atau admin; ditolak bila perusahaan SKP punya petugas Pusat efektif. Wajib No. / Nilai > 0 / Tanggal Invoice (tidak melewati hari ini, WIB). Invoice disimpan sebagai satu baris realisasi siklus berjalan lewat claim_cycle_store_invoice (catatan realisasi siklus itu digantikan; dari Dibayar selalu baris baru dan verifikasi diulang), claim_amount = Nilai Invoice, pengaju menjadi pemegang klaim, item verifikasi dibuat. Riwayat mencatat submitted. Hanya service_role. Padanan submitClaimDirectError di lib/claim-flow-route.ts. (094, 095)';

revoke all on function public.submit_claim_direct(uuid, uuid, text, bigint, date) from public;
revoke all on function public.submit_claim_direct(uuid, uuid, text, bigint, date) from anon, authenticated;
grant execute on function public.submit_claim_direct(uuid, uuid, text, bigint, date) to service_role;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- \i supabase/tests/095_claim_cycle_realizations.sql -- harus "SEMUA LOLOS"
-- \i supabase/tests/094_claim_direct_submit.sql      -- Submit Klaim tetap lolos
-- \i supabase/tests/093_pusat_invoice_revision.sql   -- Ubah Invoice tetap lolos
-- \i supabase/tests/092_pusat_pull_back.sql          -- Tarik ke Pusat tetap lolos
-- \i supabase/tests/090_pusat_forward.sql            -- Teruskan tetap lolos
