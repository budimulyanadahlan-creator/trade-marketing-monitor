-- Tes Aktivitas Klaim Fase 6 (migrasi 107). Jalankan di SQL editor Supabase
-- SETELAH migrasi 107. Semua perubahan di-rollback; gagal = exception
-- "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji: Aktivitas Klaim kosong menahan pengiriman, item verifikasi dibuat
-- dari daftar aktivitas, syarat Surat Pengantar Klaim, item klaim di Finance
-- tidak ikut berubah saat Master Data diubah, penerusan ulang dengan daftar
-- baru (keputusan bertahan), siklus baru setelah Dibayar, Submit Klaim
-- langsung, kategori tanpa aktivitas, dan hak akses fungsi.

begin;

do $$
begin
  if to_regprocedure('public.claim_sync_document_items(uuid, uuid)') is null then
    raise exception 'GAGAL: migrasi 107_claim_documents_by_activity.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  c_missing  constant text := 'Aktivitas Klaim belum ditentukan, hubungi admin';
  v_today    date := (now() at time zone 'Asia/Jakarta')::date;
  v_admin    uuid;
  v_creator  uuid;
  v_dept     uuid;
  v_region   uuid;
  v_brand    uuid;
  v_pusat    public.users;
  v_surat    uuid := (select id from public.claim_document_types
                       where lower(trim(name)) = 'surat pengantar klaim' limit 1);
  v_d1       uuid;
  v_d2       uuid;
  v_d3       uuid;
  v_act_a    uuid;
  v_act_b    uuid;
  v_cat      uuid;
  v_cat_none uuid;
  v_skp      uuid;
  v_skp0     uuid;
  v_skp_none uuid;
  v_row      public.claim_item_verifications;
  v_got      text;
  v_msg      text;
  v_n        integer;
begin
  select id into v_admin from public.users
   where role::text in ('admin', 'superadmin') and is_active order by id limit 1;
  select u.id, u.department_id, u.region_id into v_creator, v_dept, v_region
    from public.users u
    join public.departments d on d.id = u.department_id and lower(trim(d.name)) = 'sales'
   where u.role = 'user' and u.is_active and u.region_id is not null
   order by u.id limit 1;
  select u.* into v_pusat from public.users u
   where u.role::text = 'distributor' and u.is_active
     and u.distributor_id is not null and u.distributor_scope = 'pusat'
   order by u.id limit 1;
  select id into v_brand from public.brands limit 1;
  if v_admin is null or v_creator is null or v_pusat.id is null or v_surat is null then
    raise exception 'GAGAL: butuh akun admin, Sales, dan Pusat distributor aktif serta jenis dokumen Surat Pengantar Klaim untuk diuji';
  end if;

  -- Tanpa pengguna login = hak layanan (cara aplikasi memanggil fungsi ini).
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  delete from public.claim_document_type_uploaders where document_type_id = v_surat;
  insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
  values (v_surat, v_pusat.id, v_admin);

  insert into public.claim_document_types (name, sort_order) values ('TES 107 Satu', 991) returning id into v_d1;
  insert into public.claim_document_types (name, sort_order) values ('TES 107 Dua', 992) returning id into v_d2;
  insert into public.claim_document_types (name, sort_order) values ('TES 107 Tiga', 993) returning id into v_d3;
  insert into public.claim_activities (name, sort_order) values ('TES 107 A', 991) returning id into v_act_a;
  insert into public.claim_activities (name, sort_order) values ('TES 107 B', 992) returning id into v_act_b;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 107 Kategori', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 107 Kosong', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat_none;
  insert into public.claim_activity_categories (promotion_category_id, claim_activity_id) values
    (v_cat, v_act_a), (v_cat, v_act_b);
  insert into public.claim_activity_documents (claim_activity_id, document_type_id, is_required) values
    (v_act_a, v_surat, true), (v_act_a, v_d1, true), (v_act_a, v_d2, false),
    (v_act_b, v_surat, true), (v_act_b, v_d2, true), (v_act_b, v_d3, true);
  -- Syarat lama per kategori tidak boleh berpengaruh lagi.
  insert into public.claim_requirements (promotion_category_id, document_type_id) values
    (v_cat, v_d3), (v_cat_none, v_d3);

  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, promotion_category_id, claim_activity_id,
    requested_budget, status, created_by, skp_number
  ) values (
    'TES 107 utama', v_dept, v_brand, v_region, v_pusat.distributor_id, v_cat, v_act_a,
    5000000, 'approved', v_creator, 'TES-107-1'
  ) returning id into v_skp;
  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, promotion_category_id,
    requested_budget, status, created_by, skp_number
  ) values (
    'TES 107 tanpa aktivitas', v_dept, v_brand, v_region, v_pusat.distributor_id, v_cat,
    5000000, 'approved', v_creator, 'TES-107-2'
  ) returning id into v_skp0;
  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, promotion_category_id,
    requested_budget, status, created_by, skp_number
  ) values (
    'TES 107 kategori kosong', v_dept, v_brand, v_region, v_pusat.distributor_id, v_cat_none,
    5000000, 'approved', v_creator, 'TES-107-3'
  ) returning id into v_skp_none;

  -- ============================================================
  -- 1. Aktivitas wajib tetapi kosong
  -- ============================================================
  if not public.claim_activity_missing(v_cat, null)
     or public.claim_activity_missing(v_cat, v_act_a)
     or public.claim_activity_missing(v_cat_none, null)
     or public.claim_activity_missing(null, null) then
    raise exception 'GAGAL: claim_activity_missing hanya true untuk kategori beraktivitas dengan aktivitas kosong';
  end if;

  v_msg := null;
  begin
    perform public.send_claim_to_pusat(v_skp0, v_admin);
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg is distinct from c_missing then
    raise exception 'GAGAL: Kirim ke Pusat tanpa Aktivitas Klaim harus ditolak (%)', v_msg;
  end if;

  -- Aktivitas dikosongkan selagi klaim menunggu Pusat
  update public.campaigns set claim_activity_id = v_act_a where id = v_skp0;
  perform public.send_claim_to_pusat(v_skp0, v_admin);
  update public.campaigns set claim_activity_id = null where id = v_skp0;
  v_msg := null;
  begin
    perform public.forward_claim_to_finance(v_skp0, v_pusat.id, 'INV-107', 1000, v_today);
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg is distinct from c_missing then
    raise exception 'GAGAL: Teruskan tanpa Aktivitas Klaim harus ditolak (%)', v_msg;
  end if;
  raise notice 'LOLOS: Aktivitas Klaim kosong menahan pengiriman';

  -- ============================================================
  -- 2. Teruskan: syarat Surat Pengantar dan daftar item
  -- ============================================================
  insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
  values (v_skp, 'd1.pdf', 'tes/107-d1.pdf', 'application/pdf', 1, v_admin, v_d1);
  perform public.send_claim_to_pusat(v_skp, v_admin);

  v_msg := null;
  begin
    perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-107', 1000, v_today);
  exception when others then v_msg := sqlerrm;
  end;
  if coalesce(v_msg, '') not like 'Surat Pengantar Klaim belum diunggah%' then
    raise exception 'GAGAL: Teruskan tanpa Surat Pengantar Klaim yang diwajibkan aktivitas harus ditolak (%)', v_msg;
  end if;

  insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
  values (v_skp, 'surat.pdf', 'tes/107-surat.pdf', 'application/pdf', 1, v_pusat.id, v_surat);
  perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-107', 1000, v_today);

  select string_agg(t.name || '/' || v.status || '/' || v.is_required, ', ' order by t.sort_order, t.name)
    into v_got
    from public.claim_item_verifications v
    join public.claim_document_types t on t.id = v.document_type_id
   where v.campaign_id = v_skp and v.document_type_id <> v_surat;
  if v_got is distinct from 'TES 107 Satu/pending/true, TES 107 Dua/pending/false' then
    raise exception 'GAGAL: item dokumen harus sama dengan daftar aktivitas beserta sifatnya (%)', v_got;
  end if;
  select count(*) into v_n from public.claim_item_verifications where campaign_id = v_skp;
  if v_n <> 4 then
    raise exception 'GAGAL: harus ada 3 item dokumen + 1 item nominal (ada %)', v_n;
  end if;
  raise notice 'LOLOS: item verifikasi mengikuti daftar aktivitas';

  -- ============================================================
  -- 3. Master Data diubah: klaim di Finance tetap
  -- ============================================================
  delete from public.claim_activity_documents where claim_activity_id = v_act_a and document_type_id = v_d2;
  insert into public.claim_activity_documents (claim_activity_id, document_type_id) values (v_act_a, v_d3);
  select count(*) into v_n from public.claim_item_verifications
   where campaign_id = v_skp and document_type_id in (v_surat, v_d1, v_d2);
  if v_n <> 3 or exists (select 1 from public.claim_item_verifications
                          where campaign_id = v_skp and document_type_id = v_d3) then
    raise exception 'GAGAL: item klaim di Finance tidak boleh berubah saat Master Data diubah';
  end if;
  raise notice 'LOLOS: perubahan Master Data tidak mengubah klaim di Finance';

  -- ============================================================
  -- 4. Kembali ke Pusat, aktivitas berubah, diteruskan lagi
  -- ============================================================
  update public.claim_item_verifications
     set status = 'accepted', actor_id = v_admin, decided_at = now()
   where campaign_id = v_skp and document_type_id in (v_surat, v_d1);
  update public.claim_item_verifications
     set status = 'revision_requested', note = 'perbaiki', actor_id = v_admin, decided_at = now()
   where campaign_id = v_skp and document_type_id = v_d2;

  perform public.pull_claim_back_to_pusat(v_skp, v_pusat.id);
  update public.campaigns set claim_activity_id = v_act_b where id = v_skp;
  perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-107', 1000, v_today);

  if exists (select 1 from public.claim_item_verifications
              where campaign_id = v_skp and document_type_id = v_d1) then
    raise exception 'GAGAL: dokumen yang tidak lagi diminta harus keluar dari verifikasi';
  end if;
  if not exists (select 1 from public.campaign_files
                  where campaign_id = v_skp and document_type_id = v_d1) then
    raise exception 'GAGAL: file dokumen yang tidak lagi diminta harus tetap tersimpan';
  end if;
  select * into v_row from public.claim_item_verifications
   where campaign_id = v_skp and document_type_id = v_surat;
  if v_row.status is distinct from 'accepted' or v_row.actor_id is distinct from v_admin or v_row.decided_at is null then
    raise exception 'GAGAL: keputusan Diterima atas dokumen yang masih diminta harus bertahan';
  end if;
  select * into v_row from public.claim_item_verifications
   where campaign_id = v_skp and document_type_id = v_d2;
  if v_row.status is distinct from 'revision_requested' or v_row.note is distinct from 'perbaiki'
     or v_row.is_required is distinct from true then
    raise exception 'GAGAL: keputusan revisi harus bertahan dan sifat dokumen mengikuti aktivitas baru';
  end if;
  select * into v_row from public.claim_item_verifications
   where campaign_id = v_skp and document_type_id = v_d3;
  if v_row.status is distinct from 'pending' then
    raise exception 'GAGAL: dokumen baru harus masuk sebagai menunggu';
  end if;
  raise notice 'LOLOS: penerusan ulang memakai daftar baru, keputusan bertahan';

  -- ============================================================
  -- 5. Siklus baru setelah Dibayar (lewat Pusat)
  -- ============================================================
  update public.campaigns set status = 'paid', paid_at = now() where id = v_skp;
  update public.campaigns set claim_activity_id = v_act_a where id = v_skp;
  perform public.send_claim_to_pusat(v_skp, v_admin);
  perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-107-2', 2000, v_today);

  -- Aktivitas A sekarang: Surat, Satu, Tiga (diubah di bagian 3)
  select count(*) into v_n from public.claim_item_verifications
   where campaign_id = v_skp and document_type_id in (v_surat, v_d1, v_d3) and status = 'pending';
  if v_n <> 3 then raise exception 'GAGAL: siklus baru harus menunggu semua dokumen daftar baru (ada %)', v_n; end if;
  select count(*) into v_n from public.claim_item_verifications where campaign_id = v_skp;
  if v_n <> 4 then raise exception 'GAGAL: siklus baru tidak boleh membawa item siklus lama (ada %)', v_n; end if;
  raise notice 'LOLOS: siklus baru memakai daftar baru';

  -- ============================================================
  -- 6. Submit Klaim langsung (tanpa petugas Pusat)
  -- ============================================================
  update public.campaigns set status = 'approved' where id = v_skp0;
  delete from public.claim_document_type_uploaders where document_type_id = v_surat;

  v_msg := null;
  begin
    perform public.submit_claim_direct(v_skp0, v_admin, 'INV-107-D', 1000, v_today);
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg is distinct from c_missing then
    raise exception 'GAGAL: Submit Klaim tanpa Aktivitas Klaim harus ditolak (%)', v_msg;
  end if;

  update public.campaigns set claim_activity_id = v_act_b where id = v_skp0;
  perform public.submit_claim_direct(v_skp0, v_admin, 'INV-107-D', 1000, v_today);
  select count(*) into v_n from public.claim_item_verifications
   where campaign_id = v_skp0 and document_type_id in (v_surat, v_d2, v_d3) and status = 'pending';
  if v_n <> 3 or (select count(*) from public.claim_item_verifications where campaign_id = v_skp0) <> 4 then
    raise exception 'GAGAL: Submit Klaim harus membuat item sesuai daftar aktivitas';
  end if;

  -- Kategori tanpa aktivitas tetap bisa diklaim, tanpa syarat dokumen
  perform public.submit_claim_direct(v_skp_none, v_admin, 'INV-107-N', 1000, v_today);
  if (select string_agg(item_type, ',') from public.claim_item_verifications where campaign_id = v_skp_none)
       is distinct from 'amount' then
    raise exception 'GAGAL: kategori tanpa aktivitas hanya boleh punya item nominal';
  end if;
  raise notice 'LOLOS: Submit Klaim langsung dan kategori tanpa aktivitas';

  -- ============================================================
  -- 7. Hak akses
  -- ============================================================
  if has_function_privilege('authenticated', 'public.claim_sync_document_items(uuid, uuid)', 'execute')
     or has_function_privilege('anon', 'public.claim_sync_document_items(uuid, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.claim_activity_missing(uuid, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.send_claim_to_pusat(uuid, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.forward_claim_to_finance(uuid, uuid, text, bigint, date)', 'execute')
     or has_function_privilege('authenticated', 'public.submit_claim_direct(uuid, uuid, text, bigint, date)', 'execute') then
    raise exception 'GAGAL: fungsi klaim hanya boleh dipanggil hak layanan';
  end if;
  raise notice 'LOLOS: hak akses fungsi';

  raise notice 'SEMUA LOLOS';
end
$$;

rollback;
