-- 089 — Alur Klaim via Pusat, Fase 2: status Menunggu Pusat + Kirim ke Pusat.
-- (plans/plan-alur-klaim-via-pusat.md)
--
-- Lapis kedua (database) untuk aturan yang ditegakkan aplikasi di
-- lib/claim-flow-route.ts:
--
--   Cabang di perusahaan yang punya petugas Pusat efektif mengirim klaim dari
--   Disetujui / Berjalan / Dibayar ke Menunggu Pusat. Selama Menunggu Pusat,
--   dokumen cabang terkunci; petugas Pusat tetap bisa mengunggah dokumen
--   terkuncinya (Surat Pengantar Klaim).
--
-- "Petugas Pusat efektif" = pengunggah khusus efektif (083) jenis dokumen
-- bernama "Surat Pengantar Klaim" pada SKP itu. Tidak ada ID yang ditanam.
--
-- Isi:
--   1. Kolom campaigns.pre_pusat_status dan campaigns.pusat_return_note.
--   2. claim_events.action + 'sent_to_pusat'.
--   3. Fungsi claim_pusat_officer_ids(SKP).
--   4. Jendela status yang terlihat distributor + 'pusat_review'
--      (distributor_campaign_access, dua versi — selebihnya identik 069/077).
--   5. Trigger campaigns_guard_pusat_review: masuk / keluar Menunggu Pusat.
--   6. Fungsi send_claim_to_pusat(SKP, pelaku) — hanya service_role.
--   7. claim_document_special_upload_open (085) + 'pusat_review'.
--   8. campaign_files_delete (086): file dokumen klaim cabang tidak bisa
--      dihapus selama Menunggu Pusat.
--
-- Kenapa fungsi, bukan policy UPDATE baru untuk distributor: policy permisif
-- di-OR-kan. Policy yang membuka baris Disetujui / Dibayar untuk UPDATE
-- distributor akan berpasangan dengan WITH CHECK policy "batal klaim"
-- (status = 'ongoing') dan diam-diam mengizinkan cabang memindah SKP
-- Disetujui / Dibayar ke Berjalan. Tanpa policy baru, distributor tidak bisa
-- menyentuh baris Disetujui / Dibayar / Menunggu Pusat sama sekali.
--
-- Tidak berubah:
--   - Upload dokumen cabang: campaign_files_insert_distributor (085) hanya
--     membuka Disetujui / Berjalan (dan revisi saat Klaim Diajukan), jadi
--     Menunggu Pusat sudah tertolak.
--   - Submit Klaim lama (Berjalan → Klaim Diajukan) dan batal klaim.
--
-- Aman dijalankan sebelum push aplikasi Fase 2: aplikasi lama tidak pernah
-- menulis status pusat_review.
-- Prasyarat: migrasi 088 SUDAH dijalankan sebagai eksekusi terpisah; migrasi
-- 067–087 sudah dijalankan.

do $$
begin
  if not exists (
    select 1 from pg_enum e
      join pg_type t on t.oid = e.enumtypid
     where t.typname = 'campaign_status' and e.enumlabel = 'pusat_review'
  ) then
    raise exception 'Migrasi 088_pusat_review_enum.sql belum dijalankan — jalankan 088 dulu sebagai eksekusi terpisah, baru 089';
  end if;
end
$$;

-- ============================================================
-- 1. KOLOM
-- ============================================================

alter table public.campaigns
  add column if not exists pre_pusat_status public.campaign_status,
  add column if not exists pusat_return_note text;

comment on column public.campaigns.pre_pusat_status is
  'Status SKP sebelum dikirim ke Pusat (Disetujui / Berjalan / Dibayar). Diisi trigger saat masuk Menunggu Pusat; dipakai untuk memulihkan status saat dikembalikan atau ditarik. (089)';
comment on column public.campaigns.pusat_return_note is
  'Catatan pengembalian terakhir dari petugas Pusat. Dikosongkan trigger saat klaim dikirim ulang ke Pusat. (089)';

-- ============================================================
-- 2. RIWAYAT KLAIM
-- ============================================================
-- Sama dengan 081, ditambah 'sent_to_pusat'. Policy insert tidak diubah:
-- baris ini ditulis send_claim_to_pusat dengan hak layanan.

alter table public.claim_events
  drop constraint if exists claim_events_action_check;

alter table public.claim_events
  add constraint claim_events_action_check
  check (action in (
    'submitted', 'cancelled', 'claim_verified', 'ready_to_pay',
    'item_accepted', 'item_revision_requested', 'holder_transferred',
    'child_cancelled', 'owner_transferred',
    'sent_to_pusat'
  ));

-- ============================================================
-- 3. PETUGAS PUSAT EFEKTIF
-- ============================================================

create or replace function public.claim_pusat_officer_ids(p_campaign_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select distinct ids.id
    from public.claim_document_types t
   cross join lateral public.claim_document_special_uploader_ids(p_campaign_id, t.id) as ids(id)
   where lower(trim(t.name)) = 'surat pengantar klaim';
$$;

comment on function public.claim_pusat_officer_ids(uuid) is
  'ID akun petugas Pusat efektif sebuah SKP: pengunggah khusus efektif (083) jenis dokumen "Surat Pengantar Klaim". Kosong = tahap Pusat tidak berlaku (jalur langsung ke Finance). Padanan pusatOfficerIds di lib/claim-flow-route.ts. (089)';

revoke all on function public.claim_pusat_officer_ids(uuid) from public;
grant execute on function public.claim_pusat_officer_ids(uuid) to authenticated, service_role;

-- ============================================================
-- 4. JENDELA STATUS DISTRIBUTOR + 'pusat_review'
-- ============================================================
-- Identik dengan 069, hanya daftar statusnya yang bertambah.

create or replace function public.distributor_campaign_access(
  p_distributor_id uuid,
  p_region_id      uuid,
  p_department_id  uuid,
  p_status         public.campaign_status,
  v                public.distributor_viewer
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    -- bukan distributor aktif / akun tanpa perusahaan
    when v.user_id is null or v.distributor_id is null then null
    -- SKP tanpa perusahaan distributor tidak terlihat siapa pun (Fase 6)
    when p_distributor_id is null then null
    -- jendela status yang terlihat distributor
    when p_status not in ('approved', 'ongoing', 'pusat_review', 'claim_submitted', 'claim_verified', 'ready_to_pay', 'paid', 'completed') then null
    -- hanya SKP Sales / Trade Marketing
    when not exists (
      select 1 from public.departments d
       where d.id = p_department_id
         and lower(trim(d.name)) in ('sales', 'trade marketing')
    ) then null
    -- perusahaan sama
    when p_distributor_id = v.distributor_id then
      case
        when v.scope = 'pusat' then 'act'
        when p_region_id is not null and p_region_id = v.region_id then 'act'
        else null
      end
    -- pusat perusahaan induk: hanya lihat
    when v.scope = 'pusat' and exists (
      select 1 from public.distributors c
       where c.id = p_distributor_id
         and c.parent_distributor_id = v.distributor_id
    ) then 'view'
    else null
  end;
$$;

comment on function public.distributor_campaign_access(uuid, uuid, uuid, public.campaign_status, public.distributor_viewer) is
  'Akses distributor terhadap SKP: ''act'' (lihat & bertindak), ''view'' (hanya lihat, pusat induk), atau null (tidak terlihat). SKP tanpa distributor_id selalu null (069). Jendela status termasuk Menunggu Pusat (089).';

-- Identik dengan 077, hanya daftar status klaim turunan yang bertambah.
create or replace function public.distributor_campaign_access(
  c public.campaigns,
  v public.distributor_viewer
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when c.is_national then
      case
        -- bukan distributor aktif / akun tanpa perusahaan
        when v.user_id is null or v.distributor_id is null then null
        -- jendela status yang terlihat distributor
        when c.status not in ('approved', 'ongoing', 'claim_submitted', 'claim_verified', 'ready_to_pay', 'paid', 'completed') then null
        -- hanya SKP Sales / Trade Marketing
        when not exists (
          select 1 from public.departments d
           where d.id = c.department_id
             and lower(trim(d.name)) in ('sales', 'trade marketing')
        ) then null
        -- semua perusahaan, semua region: hanya lihat, tidak pernah bertindak
        else 'view'
      end
    when c.parent_campaign_id is not null then
      case
        when v.user_id is null or v.distributor_id is null then null
        -- jendela status turunan: sama dengan SKP biasa + Dibatalkan (076)
        when c.status not in ('approved', 'ongoing', 'pusat_review', 'claim_submitted', 'claim_verified', 'ready_to_pay', 'paid', 'completed', 'cancelled') then null
        -- pemilik: bertindak; dibatalkan → jejaknya tetap terlihat, tanpa aksi
        when c.claim_owner_id = v.user_id then
          case when c.status = 'cancelled' then 'view' else 'act' end
        -- pusat perusahaan turunan / pusat perusahaan induknya: hanya lihat (077)
        when v.scope = 'pusat' and c.distributor_id is not null and (
          c.distributor_id = v.distributor_id
          or exists (
            select 1 from public.distributors d
             where d.id = c.distributor_id
               and d.parent_distributor_id = v.distributor_id
          )
        ) then 'view'
        -- akun lain: aturan region cabang tidak dipakai untuk turunan
        else null
      end
    else public.distributor_campaign_access(c.distributor_id, c.region_id, c.department_id, c.status, v)
  end;
$$;

comment on function public.distributor_campaign_access(public.campaigns, public.distributor_viewer) is
  'Akses distributor terhadap baris SKP: induk nasional → ''view'' untuk semua akun berperusahaan; klaim turunan → ''act'' untuk pemiliknya (''view'' bila dibatalkan) dan ''view'' untuk pusat perusahaan turunan / pusat perusahaan induknya; baris lain mengikuti aturan perusahaan/region (069). Jendela status termasuk Menunggu Pusat. (074, 075, 076, 077, 089)';

-- ============================================================
-- 5. TRIGGER: masuk / keluar Menunggu Pusat
-- ============================================================
-- auth.uid() kosong = hak layanan (send_claim_to_pusat) / SQL editor.
-- Pengguna login selain admin tidak pernah memindah status ini secara
-- langsung — termasuk Finance dan manager, yang policy campaigns_update-nya
-- tidak membatasi status.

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

  elsif old.status = 'pusat_review' and new.status is distinct from 'pusat_review' then
    -- Fase 2: keluar dari Menunggu Pusat hanya oleh admin / hak layanan.
    -- Teruskan, Kembalikan, dan Tarik Kembali menyusul di fase berikutnya,
    -- masing-masing lewat fungsi berhak layanan.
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

drop trigger if exists campaigns_guard_pusat_review on public.campaigns;
create trigger campaigns_guard_pusat_review
  before update on public.campaigns
  for each row execute function public.campaigns_guard_pusat_review();

-- ============================================================
-- 6. KIRIM KE PUSAT
-- ============================================================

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

  -- pre_pusat_status dan pusat_return_note diisi trigger butir 5.
  update public.campaigns
     set status = 'pusat_review',
         claim_submitted_by = p_actor_id
   where id = p_campaign_id;

  insert into public.claim_events (campaign_id, actor_id, action)
  values (p_campaign_id, p_actor_id, 'sent_to_pusat');
end;
$$;

comment on function public.send_claim_to_pusat(uuid, uuid) is
  'Mengirim klaim ke Pusat: Disetujui / Berjalan / Dibayar → Menunggu Pusat. Pelaku = distributor yang boleh bertindak atas SKP itu, atau admin; perusahaan SKP harus punya petugas Pusat efektif. Pelaku menjadi pemegang klaim; riwayat mencatat sent_to_pusat. Hanya service_role. Padanan sendToPusatError di lib/claim-flow-route.ts. (089)';

revoke all on function public.send_claim_to_pusat(uuid, uuid) from public;
revoke all on function public.send_claim_to_pusat(uuid, uuid) from anon, authenticated;
grant execute on function public.send_claim_to_pusat(uuid, uuid) to service_role;

-- ============================================================
-- 7. DOKUMEN TERKUNCI: jendela status + Menunggu Pusat
-- ============================================================
-- Identik dengan 085, ditambah 'pusat_review': petugas Pusat mengunggah
-- Surat Pengantar Klaim selama klaim menunggunya.

create or replace function public.claim_document_special_upload_open(
  p_campaign_id      uuid,
  p_document_type_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.claim_document_special_upload_reach(p_campaign_id, p_document_type_id)
     and exists (
       select 1
         from public.campaigns c
        where c.id = p_campaign_id
          and (
            c.status in ('approved', 'ongoing', 'pusat_review')
            or (
              c.status = 'claim_submitted'
              and not exists (
                select 1 from public.claim_item_verifications civ
                 where civ.campaign_id = c.id
                   and civ.document_type_id = p_document_type_id
                   and civ.status = 'accepted'
              )
            )
          )
     );
$$;

comment on function public.claim_document_special_upload_open(uuid, uuid) is
  'true bila akun yang login pengunggah khusus efektif yang menjangkau SKP ini (084) DAN jendela statusnya terbuka: Disetujui/Berjalan/Menunggu Pusat, atau Klaim Diajukan selama item verifikasi dokumen itu belum Accept. Padanan specialDocumentWindowError di lib/claim-document-uploaders.ts. (085, 089)';

-- ============================================================
-- 8. HAPUS FILE: dokumen cabang terkunci selama Menunggu Pusat
-- ============================================================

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
     );
$$;

comment on function public.claim_document_pusat_review_locked(uuid, uuid) is
  'true bila file dokumen klaim ini terkunci bagi akun yang login karena SKP sedang Menunggu Pusat: semua dokumen klaim, kecuali dokumen terkunci milik pengunggah khusus efektifnya. Padanan pusatReviewBranchLockError di lib/claim-flow-route.ts. (089)';

revoke all on function public.claim_document_pusat_review_locked(uuid, uuid) from public;
grant execute on function public.claim_document_pusat_review_locked(uuid, uuid) to authenticated, service_role;

-- Sama dengan 086, kecuali cabang "pengunggahnya sendiri": tidak berlaku
-- untuk dokumen klaim selama Menunggu Pusat. Admin tidak berubah.
drop policy if exists "campaign_files_delete" on public.campaign_files;

create policy "campaign_files_delete" on public.campaign_files
  for delete to authenticated
  using (
    (
      uploaded_by = auth.uid()
      and not public.claim_document_pusat_review_locked(
        campaign_files.campaign_id, campaign_files.document_type_id
      )
    )
    or exists (
      select 1 from public.users u
      where u.id = auth.uid()
        and u.role in ('admin', 'superadmin')
        and u.is_active = true
    )
    or (
      document_type_id is null
      and exists (
        select 1 from public.campaigns c
        where c.id = campaign_files.campaign_id
          and c.status in ('draft', 'rejected')
          and (c.created_by = auth.uid() or public.is_sales_region_peer(c.region_id))
      )
    )
  );

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- \i supabase/tests/089_pusat_review_send.sql                    -- harus "SEMUA LOLOS"
-- \i supabase/tests/085_claim_document_special_upload_window.sql -- jendela item terkunci tetap lolos
-- \i supabase/tests/086_sales_region_peer_edit_draft.sql         -- hapus lampiran draft tetap lolos
-- \i supabase/tests/077_national_child_pusat_view.sql            -- akses turunan tetap lolos
-- \i supabase/tests/067_distributor_campaign_access.sql          -- aturan lama tetap lolos
--
-- select count(*) from public.campaigns where status = 'pusat_review';
-- -- diharapkan 0 sampai ada cabang yang menekan Kirim ke Pusat.
