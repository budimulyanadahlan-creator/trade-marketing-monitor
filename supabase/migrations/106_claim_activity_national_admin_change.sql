-- 106: Aktivitas Klaim dan Syarat Dokumen Klaim Baru — Fase 4
-- (plans/plan-aktivitas-klaim-dokumen.md)
-- SKP Nasional dan "Ubah Aktivitas" oleh admin.
--
-- Isi:
--   1. Tabel campaign_claim_activity_changes: SKP, pelaku, waktu, nama
--      aktivitas sebelum dan sesudah. Disimpan sebagai teks nama, bukan id,
--      supaya catatan tetap terbaca walau aktivitas berganti nama.
--   2. RLS: baca mengikuti hak baca SKP. Tidak ada jalur tulis langsung;
--      catatan hanya lahir dari fungsi di butir 4.
--   3. Trigger campaigns_claim_activity_guard (105) ditambah tiga aturan:
--        - klaim turunan lahir dengan aktivitas SKP induknya, lewat jalur mana
--          pun (Buat Klaim, hak layanan, SQL editor);
--        - aktivitas klaim turunan tidak bisa berbeda dari induknya;
--        - pengguna login tidak bisa mengubah aktivitas sejak klaim berstatus
--          Klaim Diajukan (sudah sampai Finance).
--      Aturan lain sama dengan 105.
--   4. Fungsi change_campaign_claim_activity: admin/superadmin mengganti
--      aktivitas SKP dan mencatatnya dalam satu operasi. Pada SKP induk
--      Nasional, klaim turunan yang belum sampai Finance ikut diganti (dan
--      dicatat); yang sudah di Finance dibiarkan dan jumlahnya dilaporkan.
--      Menyimpan pilihan yang sama pada induk menyamakan turunan yang
--      tertinggal (misalnya yang baru kembali dari Finance).
--   5. Klaim turunan lama yang belum sampai Finance disamakan dengan induknya.
--
-- "Sudah sampai Finance" = claim_submitted, claim_verified, ready_to_pay,
-- paid, completed. Padanan di aplikasi: lib/claim-activities.ts.
--
-- Belum ada alur klaim yang membaca aktivitas: checklist dan verifikasi tetap
-- memakai claim_requirements sampai Fase 6.
--
-- Bergantung pada migrasi 105. WAJIB dijalankan SEBELUM push aplikasi Fase 4:
-- tombol "Ubah Aktivitas" memanggil change_campaign_claim_activity dan halaman
-- detail SKP membaca campaign_claim_activity_changes. Aman untuk aplikasi lama
-- dan aman dijalankan ulang.

-- ============================================================
-- 1. TABEL
-- ============================================================

create table if not exists public.campaign_claim_activity_changes (
  id           uuid primary key default gen_random_uuid(),
  campaign_id  uuid not null references public.campaigns(id) on delete cascade,
  actor_id     uuid references public.users(id) on delete set null,
  before_name  text,
  after_name   text not null,
  created_at   timestamptz not null default now()
);

create index if not exists campaign_claim_activity_changes_campaign_id_idx
  on public.campaign_claim_activity_changes (campaign_id, created_at desc);

comment on table public.campaign_claim_activity_changes is
  'Catatan "Ubah Aktivitas" oleh admin: nama aktivitas klaim sebelum (kosong = belum ditentukan) dan sesudah. Hanya ditulis change_campaign_claim_activity. (106)';

-- ============================================================
-- 2. RLS
-- ============================================================

alter table public.campaign_claim_activity_changes enable row level security;

-- Subquery ke campaigns ikut tersaring RLS campaigns: yang tidak bisa melihat
-- SKP tidak bisa melihat catatannya.
drop policy if exists "campaign_claim_activity_changes_select" on public.campaign_claim_activity_changes;
create policy "campaign_claim_activity_changes_select"
  on public.campaign_claim_activity_changes for select to authenticated
  using (exists (
    select 1 from public.campaigns c
     where c.id = campaign_claim_activity_changes.campaign_id
  ));

revoke all on public.campaign_claim_activity_changes from anon, authenticated;
grant select on public.campaign_claim_activity_changes to authenticated;
grant all on public.campaign_claim_activity_changes to service_role;

-- ============================================================
-- 3. TRIGGER
-- ============================================================
-- Sama dengan 105, ditambah aturan klaim turunan dan kunci sejak Finance.

create or replace function public.campaigns_claim_activity_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid              uuid := auth.uid();
  v_activity_changed boolean;
  v_submitting       boolean;
  v_options          uuid[];
  v_parent_activity  uuid;
begin
  if tg_op = 'INSERT' then
    -- Klaim turunan mewarisi aktivitas induk, apa pun yang dikirim pemanggil.
    if new.parent_campaign_id is not null then
      select p.claim_activity_id into v_parent_activity
        from public.campaigns p where p.id = new.parent_campaign_id;
      new.claim_activity_id := v_parent_activity;
      if v_parent_activity is not null then
        return new;
      end if;
      -- Induk belum beraktivitas: aturan biasa di bawah (terisi sendiri bila
      -- kategorinya hanya punya satu aktivitas).
    end if;

    v_activity_changed := new.claim_activity_id is not null;
    v_submitting       := new.status = 'submitted';
  else
    v_activity_changed := new.claim_activity_id is distinct from old.claim_activity_id;
    v_submitting       := new.status = 'submitted' and old.status is distinct from 'submitted';

    if not v_activity_changed and not v_submitting
       and new.promotion_category_id is not distinct from old.promotion_category_id then
      return new;
    end if;

    if v_activity_changed then
      -- auth.uid() kosong = hak layanan / SQL editor (skrip penandaan Fase 5).
      if old.status not in ('draft', 'rejected')
         and v_uid is not null
         and not exists (
           select 1 from public.users u
            where u.id = v_uid
              and u.role in ('admin', 'superadmin')
              and u.is_active = true
         ) then
        raise exception 'Aktivitas Klaim hanya dapat diubah selama SKP masih Draft atau Ditolak'
          using errcode = '42501';
      end if;

      if v_uid is not null
         and old.status in ('claim_submitted', 'claim_verified', 'ready_to_pay', 'paid', 'completed') then
        raise exception 'Aktivitas Klaim tidak dapat diubah karena klaim sudah sampai Finance'
          using errcode = '23514';
      end if;

      if new.parent_campaign_id is not null then
        select p.claim_activity_id into v_parent_activity
          from public.campaigns p where p.id = new.parent_campaign_id;
        if new.claim_activity_id is distinct from v_parent_activity then
          raise exception 'Aktivitas Klaim pada klaim turunan mengikuti SKP induknya. Ubah di SKP induk.'
            using errcode = '23514';
        end if;
        return new;
      end if;
    end if;
  end if;

  select coalesce(array_agg(a.id), '{}') into v_options
    from public.claim_activity_categories l
    join public.claim_activities a on a.id = l.claim_activity_id
   where l.promotion_category_id = new.promotion_category_id
     and a.is_active;

  if new.claim_activity_id is not null and new.claim_activity_id <> all (v_options) then
    if v_activity_changed then
      raise exception 'Aktivitas Klaim tidak termasuk pilihan kategori promosi SKP ini'
        using errcode = '23514';
    end if;
    -- Kategori berganti (atau pilihan lama tidak lagi ditawarkan saat diajukan).
    new.claim_activity_id := null;
  end if;

  if new.claim_activity_id is null then
    if cardinality(v_options) = 1 then
      new.claim_activity_id := v_options[1];
    elsif cardinality(v_options) > 1 and v_submitting then
      raise exception 'Aktivitas Klaim harus dipilih'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

-- ============================================================
-- 4. UBAH AKTIVITAS + CATATAN
-- ============================================================
-- Mengembalikan:
--   changed          : aktivitas SKP ini berubah (dan tercatat);
--   children_changed : klaim turunan yang ikut berubah (masing-masing tercatat);
--   children_skipped : klaim turunan yang sudah sampai Finance dan aktivitasnya
--                      berbeda dari pilihan baru (dibiarkan).

create or replace function public.change_campaign_claim_activity(
  p_campaign_id       uuid,
  p_claim_activity_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_finance  constant public.campaign_status[] :=
    array['claim_submitted', 'claim_verified', 'ready_to_pay', 'paid', 'completed']::public.campaign_status[];
  v_row      public.campaigns;
  v_after    text;
  v_child    record;
  v_changed  boolean := false;
  v_children integer := 0;
  v_skipped  integer := 0;
begin
  if not exists (
    select 1 from public.users u
     where u.id = auth.uid()
       and u.role in ('admin', 'superadmin')
       and u.is_active = true
  ) then
    raise exception 'Hanya admin yang dapat mengubah Aktivitas Klaim SKP ini'
      using errcode = 'insufficient_privilege';
  end if;
  if p_claim_activity_id is null then
    raise exception 'Aktivitas Klaim harus dipilih' using errcode = 'check_violation';
  end if;

  -- Dikunci: dua penyimpanan bersamaan berurutan, sehingga "sebelum" pada
  -- catatan kedua = "sesudah" pada catatan pertama. Buat Klaim juga antre di
  -- baris induk ini, jadi tidak ada turunan yang lahir di tengah jalan dengan
  -- aktivitas lama.
  select * into v_row from public.campaigns where id = p_campaign_id for update;
  if not found then
    raise exception 'SKP tidak ditemukan' using errcode = 'no_data_found';
  end if;
  if v_row.parent_campaign_id is not null then
    raise exception 'Aktivitas Klaim pada klaim turunan mengikuti SKP induknya. Ubah di SKP induk.'
      using errcode = 'check_violation';
  end if;
  if v_row.status = any (v_finance) then
    raise exception 'Aktivitas Klaim tidak dapat diubah karena klaim sudah sampai Finance'
      using errcode = 'check_violation';
  end if;

  -- Diperiksa di sini juga: trigger tidak berjalan bila pilihannya sama.
  select a.name into v_after
    from public.claim_activity_categories l
    join public.claim_activities a on a.id = l.claim_activity_id
   where l.promotion_category_id = v_row.promotion_category_id
     and a.id = p_claim_activity_id
     and a.is_active;
  if not found then
    raise exception 'Aktivitas Klaim tidak termasuk pilihan kategori promosi SKP ini'
      using errcode = 'check_violation';
  end if;

  if v_row.claim_activity_id is distinct from p_claim_activity_id then
    update public.campaigns set claim_activity_id = p_claim_activity_id where id = p_campaign_id;
    insert into public.campaign_claim_activity_changes (campaign_id, actor_id, before_name, after_name)
      values (
        p_campaign_id, auth.uid(),
        (select a.name from public.claim_activities a where a.id = v_row.claim_activity_id),
        v_after
      );
    v_changed := true;
  end if;

  if v_row.is_national then
    -- FOR UPDATE: turunan yang sedang diajukan ke Finance oleh transaksi lain
    -- ditunggu, lalu syarat statusnya diperiksa ulang.
    for v_child in
      select k.id, k.claim_activity_id
        from public.campaigns k
       where k.parent_campaign_id = p_campaign_id
         and k.status <> all (v_finance)
         and k.claim_activity_id is distinct from p_claim_activity_id
         for update
    loop
      update public.campaigns set claim_activity_id = p_claim_activity_id where id = v_child.id;
      insert into public.campaign_claim_activity_changes (campaign_id, actor_id, before_name, after_name)
        values (
          v_child.id, auth.uid(),
          (select a.name from public.claim_activities a where a.id = v_child.claim_activity_id),
          v_after
        );
      v_children := v_children + 1;
    end loop;

    select count(*) into v_skipped
      from public.campaigns k
     where k.parent_campaign_id = p_campaign_id
       and k.status = any (v_finance)
       and k.claim_activity_id is distinct from p_claim_activity_id;
  end if;

  return jsonb_build_object(
    'changed', v_changed,
    'children_changed', v_children,
    'children_skipped', v_skipped
  );
end;
$$;

comment on function public.change_campaign_claim_activity(uuid, uuid) is
  '"Ubah Aktivitas" oleh admin: ganti aktivitas klaim SKP + catatan; pada induk Nasional diteruskan ke klaim turunan yang belum sampai Finance. Ditolak pada klaim turunan dan sejak Klaim Diajukan. (106)';

revoke all on function public.change_campaign_claim_activity(uuid, uuid) from public, anon;
grant execute on function public.change_campaign_claim_activity(uuid, uuid) to authenticated;

-- ============================================================
-- 5. SAMAKAN KLAIM TURUNAN LAMA DENGAN INDUKNYA
-- ============================================================
-- Hanya yang belum sampai Finance dan induknya sudah beraktivitas. Status,
-- budget, dan notifikasi tidak tersentuh; hanya updated_at yang ikut berubah.

do $$
declare
  v_n integer;
begin
  update public.campaigns k
     set claim_activity_id = p.claim_activity_id
    from public.campaigns p
   where k.parent_campaign_id = p.id
     and p.claim_activity_id is not null
     and k.claim_activity_id is distinct from p.claim_activity_id
     and k.status not in ('claim_submitted', 'claim_verified', 'ready_to_pay', 'paid', 'completed');
  get diagnostics v_n = row_count;
  raise notice 'Selesai: % klaim turunan disamakan dengan aktivitas induknya', v_n;
end
$$;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- Harus 0: klaim turunan yang belum sampai Finance tetapi berbeda dari induknya.
--   select count(*) from public.campaigns k
--     join public.campaigns p on p.id = k.parent_campaign_id
--    where p.claim_activity_id is not null
--      and k.claim_activity_id is distinct from p.claim_activity_id
--      and k.status not in ('claim_submitted', 'claim_verified', 'ready_to_pay', 'paid', 'completed');
-- supabase/tests/106_claim_activity_national_admin_change.sql  -- harus "SEMUA LOLOS"
-- supabase/tests/105_campaign_claim_activity.sql               -- aturan lama tetap lolos
