-- 091 — Alur Klaim via Pusat, Fase 4: Kembalikan ke Cabang + cabang menarik kembali.
-- (plans/plan-alur-klaim-via-pusat.md)
--
-- Lapis kedua (database) untuk aturan yang ditegakkan aplikasi di
-- lib/claim-flow-route.ts (returnToCabangError, withdrawFromPusatError):
--
--   Petugas Pusat efektif (atau admin) mengembalikan klaim Menunggu Pusat ke
--   cabang dengan catatan wajib. Akun yang mengirim klaim (atau admin) menarik
--   klaimnya kembali selama masih Menunggu Pusat. Keduanya memulihkan status
--   semula (Disetujui / Berjalan / Dibayar) dari pre_pusat_status.
--
-- Isi:
--   1. claim_events.action + 'returned_to_cabang', 'withdrawn'.
--   2. Trigger campaigns_guard_pusat_review (090): keluar dari Menunggu Pusat
--      ke status selain Klaim Diajukan mengosongkan pre_pusat_status.
--   3. Fungsi return_claim_to_cabang(SKP, pelaku, catatan) — hanya service_role.
--   4. Fungsi withdraw_claim_from_pusat(SKP, pelaku) — hanya service_role.
--
-- pre_pusat_status setelah keluar dari Menunggu Pusat:
--   - diteruskan (Klaim Diajukan) → dipertahankan, tanda klaim masuk lewat
--     tahap Pusat (dipakai Fase 5);
--   - dikembalikan / ditarik → dikosongkan: SKP kembali seperti sebelum dikirim.
--
-- pusat_return_note diisi saat dikembalikan dan tetap ada sampai klaim dikirim
-- ulang ke Pusat (trigger mengosongkannya saat masuk Menunggu Pusat). Tarik
-- Kembali tidak menyentuhnya — saat itu memang sudah kosong.
--
-- Dokumen cabang otomatis bisa diubah lagi setelah status pulih: semua kunci
-- dokumen (089) bergantung pada status Menunggu Pusat.
--
-- Aman dijalankan sebelum push aplikasi Fase 4: tidak ada yang memanggil dua
-- fungsi baru sampai aplikasi baru aktif.
-- Prasyarat: migrasi 088, 089, dan 090 sudah dijalankan.

do $$
begin
  if to_regprocedure('public.forward_claim_to_finance(uuid, uuid, text, bigint, date)') is null then
    raise exception 'Migrasi 090_pusat_forward.sql belum dijalankan — jalankan 088, 089, 090 dulu, baru 091';
  end if;
end
$$;

-- ============================================================
-- 1. RIWAYAT KLAIM
-- ============================================================
-- Sama dengan 090, ditambah 'returned_to_cabang' (note = catatan Pusat) dan
-- 'withdrawn' (note = tahap asal penarikan). Policy insert tidak diubah: baris
-- ini ditulis fungsi di bawah dengan hak layanan.

alter table public.claim_events
  drop constraint if exists claim_events_action_check;

alter table public.claim_events
  add constraint claim_events_action_check
  check (action in (
    'submitted', 'cancelled', 'claim_verified', 'ready_to_pay',
    'item_accepted', 'item_revision_requested', 'holder_transferred',
    'child_cancelled', 'owner_transferred',
    'sent_to_pusat', 'forwarded_to_finance',
    'returned_to_cabang', 'withdrawn'
  ));

-- ============================================================
-- 2. TRIGGER: keluar dari Menunggu Pusat mengosongkan status asal
-- ============================================================
-- Sama dengan 090, ditambah satu hal di cabang "keluar dari Menunggu Pusat":
-- tujuan selain Klaim Diajukan → pre_pusat_status dikosongkan.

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
-- 3. KEMBALIKAN KE CABANG
-- ============================================================

create or replace function public.return_claim_to_cabang(
  p_campaign_id uuid,
  p_actor_id    uuid,
  p_note        text
)
returns public.campaign_status
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c     public.campaigns;
  v_actor public.users;
  v_note  text := nullif(trim(coalesce(p_note, '')), '');
begin
  -- Kunci baris: Kembalikan / Teruskan / Tarik bersamaan diantrekan, yang
  -- kedua ditolak karena statusnya sudah berubah.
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
    raise exception 'Hanya klaim berstatus Menunggu Pusat yang dapat dikembalikan ke cabang' using errcode = 'P0001';
  end if;

  if v_actor.role::text not in ('admin', 'superadmin')
     and not exists (
       select 1 from public.claim_pusat_officer_ids(p_campaign_id) as ids(id)
        where ids.id = p_actor_id
     ) then
    raise exception 'Hanya petugas Pusat atau admin yang dapat mengembalikan klaim ke cabang' using errcode = 'P0001';
  end if;

  if v_note is null then
    raise exception 'Catatan untuk cabang harus diisi' using errcode = 'P0001';
  end if;
  if char_length(v_note) > 1000 then
    raise exception 'Catatan untuk cabang paling banyak 1.000 karakter' using errcode = 'P0001';
  end if;

  if v_c.pre_pusat_status is null then
    raise exception 'Status semula klaim ini tidak tercatat — hubungi admin Marmot' using errcode = 'P0001';
  end if;

  -- pre_pusat_status dikosongkan trigger butir 2.
  update public.campaigns
     set status = v_c.pre_pusat_status,
         pusat_return_note = v_note
   where id = p_campaign_id;

  insert into public.claim_events (campaign_id, actor_id, action, note)
  values (p_campaign_id, p_actor_id, 'returned_to_cabang', v_note);

  return v_c.pre_pusat_status;
end;
$$;

comment on function public.return_claim_to_cabang(uuid, uuid, text) is
  'Mengembalikan klaim ke cabang: Menunggu Pusat → status semula (Disetujui / Berjalan / Dibayar). Pelaku = petugas Pusat efektif SKP itu atau admin. Catatan wajib (maks. 1.000 karakter), disimpan di pusat_return_note sampai klaim dikirim ulang. Riwayat mencatat returned_to_cabang beserta catatannya. Mengembalikan status yang dipulihkan. Hanya service_role. Padanan returnToCabangError di lib/claim-flow-route.ts. (091)';

revoke all on function public.return_claim_to_cabang(uuid, uuid, text) from public;
revoke all on function public.return_claim_to_cabang(uuid, uuid, text) from anon, authenticated;
grant execute on function public.return_claim_to_cabang(uuid, uuid, text) to service_role;

-- ============================================================
-- 4. TARIK KEMBALI (cabang, selama Menunggu Pusat)
-- ============================================================

create or replace function public.withdraw_claim_from_pusat(
  p_campaign_id uuid,
  p_actor_id    uuid
)
returns public.campaign_status
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c     public.campaigns;
  v_actor public.users;
begin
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
    raise exception 'Klaim hanya dapat ditarik kembali selama menunggu Pusat' using errcode = 'P0001';
  end if;

  if v_actor.role::text not in ('admin', 'superadmin') then
    if v_actor.role::text <> 'distributor' then
      raise exception 'Hanya akun yang mengirim klaim ini atau admin yang dapat menariknya kembali' using errcode = 'P0001';
    end if;
    if public.distributor_campaign_access(
         v_c,
         row(v_actor.id, v_actor.distributor_id, v_actor.distributor_scope, v_actor.region_id)::public.distributor_viewer
       ) is distinct from 'act' then
      raise exception 'Anda tidak berhak menarik klaim SKP ini' using errcode = 'P0001';
    end if;
    -- Hanya pengirimnya (pemegang klaim). Rekan seregion dan petugas Pusat
    -- tidak menarik klaim orang lain — petugas Pusat memakai Kembalikan.
    if v_c.claim_submitted_by is distinct from p_actor_id then
      raise exception 'Hanya akun yang mengirim klaim ini atau admin yang dapat menariknya kembali' using errcode = 'P0001';
    end if;
  end if;

  if v_c.pre_pusat_status is null then
    raise exception 'Status semula klaim ini tidak tercatat — hubungi admin Marmot' using errcode = 'P0001';
  end if;

  -- pre_pusat_status dikosongkan trigger butir 2.
  update public.campaigns
     set status = v_c.pre_pusat_status
   where id = p_campaign_id;

  insert into public.claim_events (campaign_id, actor_id, action, note)
  values (p_campaign_id, p_actor_id, 'withdrawn', 'Ditarik dari tahap Pusat');

  return v_c.pre_pusat_status;
end;
$$;

comment on function public.withdraw_claim_from_pusat(uuid, uuid) is
  'Cabang menarik kembali klaim: Menunggu Pusat → status semula (Disetujui / Berjalan / Dibayar). Pelaku = akun distributor yang mengirim klaim itu (pemegang klaim) dan masih boleh bertindak atas SKP-nya, atau admin. Riwayat mencatat withdrawn dengan tahap asal di note. Mengembalikan status yang dipulihkan. Hanya service_role. Padanan withdrawFromPusatError di lib/claim-flow-route.ts. (091)';

revoke all on function public.withdraw_claim_from_pusat(uuid, uuid) from public;
revoke all on function public.withdraw_claim_from_pusat(uuid, uuid) from anon, authenticated;
grant execute on function public.withdraw_claim_from_pusat(uuid, uuid) to service_role;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- \i supabase/tests/091_pusat_return_withdraw.sql  -- harus "SEMUA LOLOS"
-- \i supabase/tests/090_pusat_forward.sql          -- Teruskan tetap lolos
-- \i supabase/tests/089_pusat_review_send.sql      -- Kirim ke Pusat tetap lolos
