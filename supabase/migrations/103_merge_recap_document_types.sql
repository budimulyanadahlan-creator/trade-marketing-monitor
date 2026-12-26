-- 103: Aktivitas Klaim dan Syarat Dokumen Klaim Baru — Fase 1
-- (plans/plan-aktivitas-klaim-dokumen.md)
-- Gabung Recap dan nama dokumen baru.
--
-- Isi:
--   1. Fungsi merge_claim_document_types: memindahkan syarat kategori, file,
--      checklist, item verifikasi, dan pengunggah khusus dari beberapa jenis
--      dokumen ke satu jenis, lalu menghapus jenis yang sudah kosong.
--   2. "Recap Sell In Distributor", "Recap Sell Out Distributor", dan
--      "Recap Sell Out Outlet" → "Recap Sell In/Sell Out".
--   3. "Delivery Note" → "Delivery Note / Surat Jalan";
--      "Contract Agreement Store" → "Agreement Store".
--
-- Aturan penggabungan bila satu SKP punya lebih dari satu item:
--   checklist  : terpenuhi bila salah satunya terpenuhi.
--   verifikasi : revisi diminta > menunggu > diterima, jadi "diterima" hanya
--                bila semuanya diterima. Bila lebih dari satu yang diminta
--                revisi, catatannya digabung dengan nama dokumen asalnya.
--
-- Tidak ada file yang dihapus. Riwayat klaim (claim_events.item_label)
-- menyimpan nama dokumen saat kejadian dan tidak disentuh.
--
-- Aman dijalankan sebelum maupun sesudah push aplikasi, dan aman dijalankan
-- ulang. Bila ada langkah yang gagal, seluruh migrasi batal.
-- Prasyarat: migrasi 082 sudah dijalankan.

-- ============================================================
-- 1. FUNGSI PENGGABUNGAN
-- ============================================================

create or replace function public.merge_claim_document_types(
  p_target_id  uuid,
  p_source_ids uuid[]
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_sources uuid[];
  v_all     uuid[];
  v_fk      record;
  v_left    bigint;
begin
  if not exists (select 1 from public.claim_document_types where id = p_target_id) then
    raise exception 'Jenis dokumen tujuan tidak ditemukan';
  end if;

  select coalesce(array_agg(t.id), '{}') into v_sources
    from public.claim_document_types t
   where t.id = any (p_source_ids)
     and t.id <> p_target_id;
  if cardinality(v_sources) = 0 then
    return;
  end if;
  v_all := v_sources || p_target_id;

  -- Tahan penulisan lain sampai selesai: file yang masuk di tengah jalan ke
  -- jenis lama akan kehilangan jenisnya saat jenis itu dihapus.
  lock table public.claim_document_types, public.claim_requirements,
             public.campaign_files, public.distributor_claim_checklists,
             public.claim_item_verifications, public.claim_document_type_uploaders
    in share row exclusive mode;

  -- Syarat kategori: satu baris per kategori.
  delete from public.claim_requirements r
   using (
     select id, row_number() over (
              partition by promotion_category_id
              order by (document_type_id = p_target_id) desc, created_at, id
            ) as rn
       from public.claim_requirements
      where document_type_id = any (v_all)
   ) k
   where r.id = k.id and k.rn > 1;
  update public.claim_requirements
     set document_type_id = p_target_id
   where document_type_id = any (v_sources);

  -- Pengunggah khusus: satu baris per akun.
  delete from public.claim_document_type_uploaders a
   using (
     select id, row_number() over (
              partition by user_id
              order by (document_type_id = p_target_id) desc, created_at, id
            ) as rn
       from public.claim_document_type_uploaders
      where document_type_id = any (v_all)
   ) k
   where a.id = k.id and k.rn > 1;
  update public.claim_document_type_uploaders
     set document_type_id = p_target_id
   where document_type_id = any (v_sources);

  -- File: semua dipindah, tidak ada yang dihapus.
  update public.campaign_files
     set document_type_id = p_target_id
   where document_type_id = any (v_sources);

  -- Checklist: baris terpenuhi yang terbaru dipertahankan.
  delete from public.distributor_claim_checklists c
   using (
     select id, row_number() over (
              partition by campaign_id
              order by is_fulfilled desc, updated_at desc, id
            ) as rn
       from public.distributor_claim_checklists
      where document_type_id = any (v_all)
   ) k
   where c.id = k.id and k.rn > 1;
  update public.distributor_claim_checklists
     set document_type_id = p_target_id
   where document_type_id = any (v_sources);

  -- Verifikasi: gabungkan catatan revisi dulu, selagi barisnya masih ada.
  update public.claim_item_verifications v
     set note = m.notes
    from (
      select civ.campaign_id,
             string_agg(t.name || ': ' || nullif(btrim(civ.note), ''), E'\n'
                        order by t.sort_order, t.name) as notes
        from public.claim_item_verifications civ
        join public.claim_document_types t on t.id = civ.document_type_id
       where civ.document_type_id = any (v_all)
         and civ.status = 'revision_requested'
       group by civ.campaign_id
      having count(*) > 1
    ) m
   where v.campaign_id = m.campaign_id
     and v.document_type_id = any (v_all)
     and v.status = 'revision_requested';

  delete from public.claim_item_verifications v
   using (
     select id, row_number() over (
              partition by campaign_id
              order by case status
                         when 'revision_requested' then 0
                         when 'pending' then 1
                         else 2
                       end,
                       decided_at desc nulls last, id
            ) as rn
       from public.claim_item_verifications
      where document_type_id = any (v_all)
   ) k
   where v.id = k.id and k.rn > 1;
  update public.claim_item_verifications
     set document_type_id = p_target_id
   where document_type_id = any (v_sources);

  -- Pengaman: tidak boleh ada tabel mana pun yang masih memakai jenis lama,
  -- karena menghapusnya ikut menghapus baris atau mengosongkan jenis file.
  for v_fk in
    select c.conrelid::regclass as tbl, a.attname as col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f'
       and c.confrelid = 'public.claim_document_types'::regclass
  loop
    execute format('select count(*) from %s where %I = any ($1)', v_fk.tbl, v_fk.col)
      into v_left using v_sources;
    if v_left > 0 then
      raise exception 'Penggabungan dibatalkan: % baris di % masih memakai jenis dokumen lama', v_left, v_fk.tbl;
    end if;
  end loop;

  delete from public.claim_document_types where id = any (v_sources);
end;
$$;

comment on function public.merge_claim_document_types(uuid, uuid[]) is
  'Menggabungkan beberapa jenis dokumen klaim ke satu jenis tujuan tanpa menghapus file. Hanya untuk migrasi / SQL editor. (103)';

revoke all on function public.merge_claim_document_types(uuid, uuid[]) from public, anon, authenticated;

-- ============================================================
-- 2. RECAP DAN NAMA BARU
-- ============================================================

do $$
declare
  c_recap   constant text := 'Recap Sell In/Sell Out';
  c_old     constant text[] := array[
    'Recap Sell In Distributor', 'Recap Sell Out Distributor', 'Recap Sell Out Outlet'
  ];
  v_target  uuid;
  v_sources uuid[];
  v_before  jsonb;
  v_after   jsonb;
  v_rename  record;
begin
  -- Jumlah file klaim per SKP, dibandingkan lagi di akhir.
  select coalesce(jsonb_object_agg(f.campaign_id, f.n), '{}') into v_before
    from (select campaign_id, count(*) as n from public.campaign_files
           where document_type_id is not null group by campaign_id) f;

  select id into v_target from public.claim_document_types
   where btrim(name) = c_recap order by sort_order, id limit 1;
  if v_target is null then
    select id into v_target from public.claim_document_types
     where btrim(name) = any (c_old) order by sort_order, id limit 1;
  end if;
  if v_target is null then
    raise exception 'Jenis dokumen Recap tidak ditemukan — periksa nama dokumen di Master Data';
  end if;

  select coalesce(array_agg(id), '{}') into v_sources
    from public.claim_document_types
   where id <> v_target
     and btrim(name) = any (c_old || c_recap);

  perform public.merge_claim_document_types(v_target, v_sources);
  update public.claim_document_types set name = c_recap
   where id = v_target and name <> c_recap;

  for v_rename in
    select * from (values
      ('Delivery Note', 'Delivery Note / Surat Jalan'),
      ('Contract Agreement Store', 'Agreement Store')
    ) as x(old_name, new_name)
  loop
    update public.claim_document_types
       set name = v_rename.new_name
     where btrim(name) = v_rename.old_name;
    if (select count(*) from public.claim_document_types where name = v_rename.new_name) <> 1 then
      raise exception 'Harus ada tepat satu jenis dokumen "%" — periksa nama dokumen di Master Data', v_rename.new_name;
    end if;
  end loop;

  select coalesce(jsonb_object_agg(f.campaign_id, f.n), '{}') into v_after
    from (select campaign_id, count(*) as n from public.campaign_files
           where document_type_id is not null group by campaign_id) f;
  if v_after is distinct from v_before then
    raise exception 'Jumlah file klaim per SKP berubah — migrasi dibatalkan';
  end if;

  raise notice 'Selesai: % jenis Recap digabung, jumlah file klaim per SKP tetap', cardinality(v_sources);
end
$$;

-- ============================================================
-- VERIFIKASI (jalankan manual setelah migrasi)
-- ============================================================
-- select sort_order, name from public.claim_document_types order by sort_order;
-- -- diharapkan: 13 baris, satu Recap, dua nama baru
-- supabase/tests/103_merge_recap_document_types.sql  -- harus "SEMUA LOLOS"
