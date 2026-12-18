-- 090 — Alur Klaim via Pusat, Fase 3: Pusat mengisi invoice + Teruskan ke Finance.
-- (plans/plan-alur-klaim-via-pusat.md)
--
-- Lapis kedua (database) untuk aturan yang ditegakkan aplikasi di
-- lib/claim-flow-route.ts (forwardToFinanceError):
--
--   Petugas Pusat efektif (atau admin) meneruskan klaim Menunggu Pusat ke
--   Finance dengan No. / Nilai / Tanggal Invoice. Invoice disimpan sebagai
--   baris realisasi, claim_amount diisi Nilai Invoice, SKP menjadi Klaim
--   Diajukan, dan item verifikasi dibuat — semuanya satu transaksi.
--
-- Isi:
--   1. Kolom campaigns.claim_invoice_realization_id: baris realisasi yang
--      memuat invoice siklus klaim berjalan.
--   2. claim_events.action + 'forwarded_to_finance'.
--   3. Trigger campaigns_guard_pusat_review (089) + penanganan kolom baru.
--   4. Fungsi forward_claim_to_finance(SKP, pelaku, no, nilai, tanggal) —
--      hanya service_role.
--
-- Siklus klaim dan baris invoice:
--   - Kiriman baru dari Dibayar = siklus baru: penunjuk invoice dikosongkan
--     saat masuk Menunggu Pusat, sehingga Teruskan menambah baris realisasi
--     baru dan mengulang verifikasi dari nol.
--   - Selain itu penunjuk dipertahankan: bila klaim yang sudah pernah
--     diteruskan kembali ke Pusat (batal klaim lalu kirim ulang, atau Tarik
--     ke Pusat di Fase 5), Teruskan berikutnya MEMPERBARUI baris invoice yang
--     sama — tidak menambah baris kedua — dan keputusan verifikasi tetap.
--
-- Belum ditangani (Fase 8): realisasi yang sudah dicatat Finance pada SKP
-- Berjalan tidak diganti; invoice Pusat menambah baris baru di atasnya.
--
-- Aman dijalankan sebelum push aplikasi Fase 3: tidak ada yang memanggil
-- forward_claim_to_finance sampai aplikasi baru aktif.
-- Prasyarat: migrasi 088 dan 089 sudah dijalankan.

do $$
begin
  if to_regprocedure('public.send_claim_to_pusat(uuid, uuid)') is null then
    raise exception 'Migrasi 089_pusat_review_send.sql belum dijalankan — jalankan 088 lalu 089 dulu, baru 090';
  end if;
end
$$;

-- ============================================================
-- 1. KOLOM
-- ============================================================

-- SENGAJA tanpa foreign key ke realizations: foreign key kedua antara
-- campaigns dan realizations membuat penyematan PostgREST yang sudah ada
-- (campaigns → realizations(...) di daftar SKP, rekap, ekspor; realizations →
-- campaigns(...) di Monitoring Budget) menjadi ambigu dan gagal. Penunjuk yang
-- barisnya sudah dihapus Finance dianggap kosong oleh pembacanya.

alter table public.campaigns
  add column if not exists claim_invoice_realization_id uuid;

comment on column public.campaigns.claim_invoice_realization_id is
  'ID baris realisasi yang memuat invoice (No. / Nilai / Tanggal) siklus klaim berjalan. Tanpa foreign key (lihat migrasi 090); baris yang sudah dihapus = dianggap kosong. Diisi forward_claim_to_finance; dikosongkan trigger saat klaim baru dikirim ke Pusat dari Dibayar (siklus baru). Kosong = klaim tanpa invoice (klaim lama dengan nominal ketikan cabang). (090)';

-- ============================================================
-- 2. RIWAYAT KLAIM
-- ============================================================
-- Sama dengan 089, ditambah 'forwarded_to_finance'. Policy insert tidak
-- diubah: baris ini ditulis forward_claim_to_finance dengan hak layanan.
-- claim_amount = Nilai Invoice; note = No. dan Tanggal Invoice.

alter table public.claim_events
  drop constraint if exists claim_events_action_check;

alter table public.claim_events
  add constraint claim_events_action_check
  check (action in (
    'submitted', 'cancelled', 'claim_verified', 'ready_to_pay',
    'item_accepted', 'item_revision_requested', 'holder_transferred',
    'child_cancelled', 'owner_transferred',
    'sent_to_pusat', 'forwarded_to_finance'
  ));

-- ============================================================
-- 3. TRIGGER: masuk / keluar Menunggu Pusat + penunjuk invoice
-- ============================================================
-- Sama dengan 089, ditambah:
--   - masuk Menunggu Pusat dari Dibayar → penunjuk invoice dikosongkan;
--   - penunjuk invoice tidak dapat diubah langsung oleh pengguna login selain
--     admin.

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
      raise exception 'Klaim hanya dapat dikirim ke Pusat lewat tombol Kirim ke Pusat'
        using errcode = '42501';
    end if;
    if new.is_national then
      raise exception 'SKP Nasional tidak dikirim ke Pusat — klaim dikirim dari klaim turunannya'
        using errcode = '23514';
    end if;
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

  elsif old.status = 'pusat_review' and new.status is distinct from 'pusat_review' then
    -- Keluar dari Menunggu Pusat hanya oleh admin / hak layanan
    -- (forward_claim_to_finance; Kembalikan dan Tarik Kembali menyusul).
    if not v_is_admin then
      raise exception 'Klaim yang menunggu Pusat hanya dapat dipindahkan oleh petugas Pusat atau admin'
        using errcode = '42501';
    end if;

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
-- 4. TERUSKAN KE FINANCE
-- ============================================================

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
  -- sudah dihapus Finance, UPDATE tidak mengenai apa pun dan baris baru dibuat.
  if v_c.claim_invoice_realization_id is not null then
    update public.realizations
       set invoice_number   = v_number,
           amount           = p_invoice_amount,
           realization_date = p_invoice_date
     where id = v_c.claim_invoice_realization_id
       and campaign_id = p_campaign_id
    returning id into v_real_id;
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

  insert into public.claim_events (campaign_id, actor_id, action, claim_amount, note)
  values (
    p_campaign_id, p_actor_id, 'forwarded_to_finance', p_invoice_amount,
    format('No. Invoice %s · tanggal %s', v_number, to_char(p_invoice_date, 'DD-MM-YYYY'))
  );
end;
$$;

comment on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) is
  'Meneruskan klaim ke Finance: Menunggu Pusat → Klaim Diajukan. Pelaku = petugas Pusat efektif SKP itu atau admin. Wajib No. / Nilai > 0 / Tanggal Invoice (tidak melewati hari ini, WIB) dan file Surat Pengantar Klaim bila kategori mewajibkannya. Invoice disimpan sebagai baris realisasi (diperbarui bila siklus ini sudah punya), claim_amount = Nilai Invoice, item verifikasi dibuat, riwayat mencatat forwarded_to_finance. Hanya service_role. Padanan forwardToFinanceError di lib/claim-flow-route.ts. (090)';

revoke all on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) from public;
revoke all on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) from anon, authenticated;
grant execute on function public.forward_claim_to_finance(uuid, uuid, text, bigint, date) to service_role;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- \i supabase/tests/090_pusat_forward.sql      -- harus "SEMUA LOLOS"
-- \i supabase/tests/089_pusat_review_send.sql  -- Kirim ke Pusat tetap lolos
