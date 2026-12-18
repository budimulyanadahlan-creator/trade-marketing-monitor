-- 093 — Alur Klaim via Pusat, Fase 6: rute revisi ke pemilik item.
-- (plans/plan-alur-klaim-via-pusat.md)
--
-- Lapis kedua (database) untuk aturan yang ditegakkan aplikasi di
-- lib/claim-flow-route.ts (updateClaimInvoiceError):
--
--   Saat Finance meminta revisi atas item Nilai Invoice pada klaim jalur Pusat,
--   petugas Pusat efektif (atau admin) mengubah No. / Nilai / Tanggal Invoice
--   tanpa menarik klaim: status tetap Klaim Diajukan, baris realisasi siklus
--   itu dan claim_amount diperbarui (tanpa baris kedua), item Nilai Invoice
--   kembali menunggu, dan riwayat mencatat invoice_updated (nilai lama → baru).
--   Cabang tidak dapat mengubah invoice maupun nominal klaim ber-invoice.
--
-- Isi:
--   1. claim_events.action + 'invoice_updated'.
--   2. Trigger campaigns_guard_pusat_review (092), ditambah: claim_amount pada
--      klaim ber-invoice yang sedang Klaim Diajukan tidak dapat diubah langsung
--      oleh pengguna login selain admin — angkanya milik baris invoice.
--   3. Fungsi update_claim_invoice(SKP, pelaku, no, nilai, tanggal) — hanya
--      service_role.
--
-- Tidak berubah:
--   - Klaim Diajukan lama (nominal ketikan cabang, tanpa invoice): cabang tetap
--     mengubah nominal saat item nominalnya diminta revisi.
--   - Unggah ulang dokumen revisi oleh cabang / petugas Pusat: aturan per item
--     yang ada.
--   - Rute penerima revisi sepenuhnya di aplikasi (tidak ada yang berubah di
--     database).
--
-- Aman dijalankan sebelum push aplikasi Fase 6: tidak ada yang memanggil
-- update_claim_invoice sampai aplikasi baru aktif, dan aplikasi lama sudah
-- menolak cabang mengubah nominal klaim ber-invoice.
-- Prasyarat: migrasi 088–092 sudah dijalankan.

do $$
begin
  if to_regprocedure('public.pull_claim_back_to_pusat(uuid, uuid)') is null then
    raise exception 'Migrasi 092_pusat_pull_back.sql belum dijalankan — jalankan 088–092 dulu, baru 093';
  end if;
end
$$;

-- ============================================================
-- 1. RIWAYAT: aksi invoice_updated
-- ============================================================

alter table public.claim_events
  drop constraint if exists claim_events_action_check;

alter table public.claim_events
  add constraint claim_events_action_check
  check (action in (
    'submitted', 'cancelled', 'claim_verified', 'ready_to_pay',
    'item_accepted', 'item_revision_requested', 'holder_transferred',
    'child_cancelled', 'owner_transferred',
    'sent_to_pusat', 'forwarded_to_finance',
    'returned_to_cabang', 'withdrawn',
    'invoice_updated'
  ));

-- ============================================================
-- 2. TRIGGER: nominal klaim ber-invoice tidak diubah langsung
-- ============================================================
-- Sama dengan 092, ditambah satu pemeriksaan claim_amount di awal.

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

  -- Fase 6: nominal klaim ber-invoice = Nilai Invoice (baris realisasi). Selama
  -- Klaim Diajukan angkanya hanya berubah lewat update_claim_invoice.
  if new.claim_amount is distinct from old.claim_amount
     and old.status = 'claim_submitted' and new.status = 'claim_submitted'
     and old.claim_invoice_realization_id is not null
     and not v_is_admin then
    raise exception 'Nominal klaim ini adalah Nilai Invoice — hanya petugas Pusat yang dapat mengubahnya lewat Ubah Invoice'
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
-- 3. UBAH INVOICE (petugas Pusat, saat Nilai Invoice diminta revisi)
-- ============================================================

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

  if v_actor.role::text not in ('admin', 'superadmin')
     and not exists (
       select 1 from public.claim_pusat_officer_ids(p_campaign_id) as ids(id)
        where ids.id = p_actor_id
     ) then
    raise exception 'Hanya petugas Pusat atau admin yang dapat mengubah invoice klaim ini' using errcode = 'P0001';
  end if;

  if v_c.status <> 'claim_submitted' then
    raise exception 'Invoice hanya dapat diubah di sini saat klaim berstatus Klaim Diajukan' using errcode = 'P0001';
  end if;
  if v_c.pre_pusat_status is null or v_c.claim_invoice_realization_id is null then
    raise exception 'Klaim ini tidak diteruskan lewat Pusat — invoice tidak dapat diubah dari sini' using errcode = 'P0001';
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
  'Petugas Pusat mengubah invoice klaim yang sudah diteruskan, saat Finance meminta revisi atas Nilai Invoice. Pelaku = petugas Pusat efektif SKP itu atau admin; hanya Klaim Diajukan jalur Pusat ber-invoice dengan item Nilai Invoice berstatus Revisi Diminta. Baris realisasi siklus itu dan claim_amount diperbarui (tanpa baris kedua), item Nilai Invoice kembali menunggu, status klaim tetap. Riwayat mencatat invoice_updated dengan nilai lama → baru di note. Hanya service_role. Padanan updateClaimInvoiceError di lib/claim-flow-route.ts. (093)';

revoke all on function public.update_claim_invoice(uuid, uuid, text, bigint, date) from public;
revoke all on function public.update_claim_invoice(uuid, uuid, text, bigint, date) from anon, authenticated;
grant execute on function public.update_claim_invoice(uuid, uuid, text, bigint, date) to service_role;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- \i supabase/tests/093_pusat_invoice_revision.sql  -- harus "SEMUA LOLOS"
-- \i supabase/tests/092_pusat_pull_back.sql         -- Tarik ke Pusat tetap lolos
-- \i supabase/tests/091_pusat_return_withdraw.sql   -- Kembalikan / Tarik Kembali tetap lolos
-- \i supabase/tests/090_pusat_forward.sql           -- Teruskan tetap lolos
-- \i supabase/tests/089_pusat_review_send.sql       -- Kirim ke Pusat tetap lolos
