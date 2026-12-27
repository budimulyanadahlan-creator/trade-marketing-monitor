-- Tes Aktivitas Klaim Fase 9 (migrasi 110). Jalankan di SQL editor Supabase
-- SETELAH migrasi 110. Semua perubahan di-rollback; gagal = exception
-- "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji hak unggah, hapus, dan centang (RLS) atas dokumen yang boleh
-- dilengkapi Pusat, di SKP perusahaan sendiri dan SKP anak perusahaan:
--   A. sebelum klaim dikirim: petugas Pusat tidak menambah di SKP anak.
--   B. Menunggu Pusat: petugas Pusat bisa; akun Pusat lain dan cabang tidak;
--      dokumen cabang lain tidak ikut terbuka; file cabang tidak terhapus.
--   C. di Finance: hanya selama item itu diminta revisi, bagi cabang pemegang
--      klaim maupun petugas Pusat.
--   D. tanda dicabut, dokumen terkunci untuk akun lain, hak tulis Master Data.

begin;

do $$
begin
  if to_regprocedure('public.claim_document_pusat_completion_open(uuid, uuid)') is null then
    raise exception 'GAGAL: migrasi 110_pusat_completes_documents.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

-- Pembantu tes: hilang saat rollback.
create function pg_temp.masuk(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    case when p_user is null then '' else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
end
$$;

-- Mencoba menambah file sebagai p_user; true = diizinkan RLS.
create function pg_temp.unggah(p_user uuid, p_skp uuid, p_doc uuid, p_nama text) returns boolean language plpgsql as $$
declare
  v_ok boolean := true;
begin
  perform pg_temp.masuk(p_user);
  set local role authenticated;
  begin
    insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
    values (p_skp, p_nama, 'tes/110-' || p_nama, 'application/pdf', 1, p_user, p_doc);
  exception when insufficient_privilege then v_ok := false;
  end;
  reset role;
  perform pg_temp.masuk(null);
  return v_ok;
end
$$;

-- Mencoba menghapus file bernama p_nama sebagai p_user; true = terhapus.
create function pg_temp.hapus(p_user uuid, p_skp uuid, p_nama text) returns boolean language plpgsql as $$
declare
  v_n integer;
begin
  perform pg_temp.masuk(p_user);
  set local role authenticated;
  delete from public.campaign_files where campaign_id = p_skp and file_name = p_nama;
  get diagnostics v_n = row_count;
  reset role;
  perform pg_temp.masuk(null);
  return v_n > 0;
end
$$;

-- Mencoba menulis centang sebagai p_user, seperti aplikasi (upsert).
create function pg_temp.centang(p_user uuid, p_skp uuid, p_doc uuid, p_isi boolean) returns boolean language plpgsql as $$
declare
  v_ok boolean := true;
begin
  perform pg_temp.masuk(p_user);
  set local role authenticated;
  begin
    insert into public.distributor_claim_checklists (campaign_id, distributor_id, document_type_id, is_fulfilled)
    values (p_skp, p_user, p_doc, p_isi)
    on conflict (campaign_id, document_type_id)
    do update set is_fulfilled = excluded.is_fulfilled, distributor_id = excluded.distributor_id;
  exception when insufficient_privilege then v_ok := false;
  end;
  reset role;
  perform pg_temp.masuk(null);
  return v_ok;
end
$$;

do $$
declare
  v_today   date := (now() at time zone 'Asia/Jakarta')::date;
  v_admin   uuid;
  v_creator uuid;
  v_dept    uuid;
  v_brand   uuid;
  v_region  uuid;
  v_pusat   public.users;
  v_cabang  uuid;
  v_lain    uuid;
  v_anak    uuid;
  v_surat   uuid := (select id from public.claim_document_types
                      where lower(trim(name)) = 'surat pengantar klaim' limit 1);
  v_recap   uuid;
  v_nota    uuid;
  v_act     uuid;
  v_cat     uuid;
  v_skp     uuid;   -- SKP perusahaan sendiri
  v_skp2    uuid;   -- SKP anak perusahaan: petugas Pusat hanya lihat
  v_n       integer;
begin
  select id into v_admin from public.users
   where role::text in ('admin', 'superadmin') and is_active order by id limit 1;
  select u.id, u.department_id into v_creator, v_dept
    from public.users u
    join public.departments d on d.id = u.department_id and lower(trim(d.name)) = 'sales'
   where u.role = 'user' and u.is_active and u.region_id is not null
   order by u.id limit 1;
  -- Perusahaan yang bukan anak perusahaan, supaya bisa diberi anak uji.
  select u.* into v_pusat from public.users u
    join public.distributors d on d.id = u.distributor_id and d.parent_distributor_id is null
   where u.role::text = 'distributor' and u.is_active and u.distributor_scope = 'pusat'
   order by u.id limit 1;
  -- Dua akun distributor lain dipinjam: satu jadi cabang, satu jadi Pusat
  -- yang bukan petugas.
  select id into v_cabang from public.users
   where role::text = 'distributor' and is_active and id <> v_pusat.id order by id limit 1;
  select id into v_lain from public.users
   where role::text = 'distributor' and is_active and id not in (v_pusat.id, v_cabang) order by id limit 1;
  select id into v_brand from public.brands limit 1;
  select region_id into v_region from public.users where id = v_creator;
  if v_admin is null or v_creator is null or v_pusat.id is null or v_cabang is null or v_lain is null or v_surat is null then
    raise exception 'GAGAL: butuh akun admin, Sales, Pusat distributor, dan dua akun distributor lain serta jenis dokumen Surat Pengantar Klaim untuk diuji';
  end if;

  perform pg_temp.masuk(v_pusat.id);
  if (select auth.uid()) is distinct from v_pusat.id then
    raise exception 'GAGAL: tidak bisa menyamar sebagai pengguna di sesi ini — jalankan di SQL editor Supabase';
  end if;
  perform pg_temp.masuk(null);

  update public.users set distributor_id = v_pusat.distributor_id, distributor_scope = 'cabang', region_id = v_region
   where id = v_cabang;
  update public.users set distributor_id = v_pusat.distributor_id, distributor_scope = 'pusat'
   where id = v_lain;
  insert into public.distributors (name, parent_distributor_id)
    values ('TES 110 Anak', v_pusat.distributor_id) returning id into v_anak;

  -- ============================================================
  -- Penanda awal
  -- ============================================================
  -- Notice, bukan kegagalan: admin boleh mengubahnya setelah rilis.
  select count(*) into v_n from public.claim_document_types
   where pusat_can_complete and lower(trim(name)) in ('skp number', 'recap sell in/sell out');
  if v_n <> 2 then
    raise notice 'PERIKSA: tanda "boleh dilengkapi Pusat" aktif di % dari 2 dokumen (SKP Number, Recap Sell In/Sell Out)', v_n;
  end if;

  insert into public.claim_document_types (name, sort_order, pusat_can_complete)
    values ('TES 110 Recap', 991, true) returning id into v_recap;
  insert into public.claim_document_types (name, sort_order) values ('TES 110 Nota', 992) returning id into v_nota;

  delete from public.claim_document_type_uploaders where user_id is not null;
  insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
    values (v_surat, v_pusat.id, v_admin);

  insert into public.claim_activities (name, sort_order) values ('TES 110', 991) returning id into v_act;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 110 Kategori', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat;
  insert into public.claim_activity_categories (promotion_category_id, claim_activity_id) values (v_cat, v_act);
  insert into public.claim_activity_documents (claim_activity_id, document_type_id, is_required) values
    (v_act, v_recap, true), (v_act, v_nota, true);

  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, promotion_category_id, claim_activity_id,
    requested_budget, status, created_by, skp_number
  ) values (
    'TES 110 sendiri', v_dept, v_brand, v_region, v_pusat.distributor_id, v_cat, v_act,
    5000000, 'approved', v_creator, 'TES-110-1'
  ) returning id into v_skp;
  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, promotion_category_id, claim_activity_id,
    requested_budget, status, created_by, skp_number
  ) values (
    'TES 110 anak', v_dept, v_brand, v_region, v_anak, v_cat, v_act,
    5000000, 'approved', v_creator, 'TES-110-2'
  ) returning id into v_skp2;

  -- ============================================================
  -- A. Sebelum klaim dikirim
  -- ============================================================
  if pg_temp.unggah(v_pusat.id, v_skp2, v_recap, 'a1.pdf') then
    raise exception 'GAGAL: petugas Pusat tidak boleh menambah file di SKP anak perusahaan sebelum klaim dikirim';
  end if;
  if not pg_temp.unggah(v_cabang, v_skp, v_recap, 'cabang.pdf') or not pg_temp.centang(v_cabang, v_skp, v_recap, true) then
    raise exception 'GAGAL: cabang harus tetap bisa mengunggah dan mencentang dokumennya sendiri';
  end if;
  raise notice 'LOLOS A: sebelum klaim dikirim';

  perform public.send_claim_to_pusat(v_skp, v_cabang);
  perform public.send_claim_to_pusat(v_skp2, v_admin);

  -- ============================================================
  -- B. Menunggu Pusat
  -- ============================================================
  if not pg_temp.unggah(v_pusat.id, v_skp, v_recap, 'pusat.pdf')
     or not pg_temp.unggah(v_pusat.id, v_skp2, v_recap, 'pusat.pdf') then
    raise exception 'GAGAL: petugas Pusat harus bisa melengkapi dokumen bertanda selama Menunggu Pusat';
  end if;
  if not pg_temp.centang(v_pusat.id, v_skp2, v_recap, true) then
    raise exception 'GAGAL: centang harus mengikuti file yang ditambahkan petugas Pusat';
  end if;
  if pg_temp.unggah(v_pusat.id, v_skp, v_nota, 'b1.pdf') or pg_temp.unggah(v_pusat.id, v_skp2, v_nota, 'b2.pdf')
     or pg_temp.centang(v_pusat.id, v_skp2, v_nota, false) then
    raise exception 'GAGAL: hak petugas Pusat tidak boleh meluas ke dokumen cabang lain';
  end if;
  if pg_temp.unggah(v_lain, v_skp, v_recap, 'b3.pdf') or pg_temp.unggah(v_lain, v_skp2, v_recap, 'b4.pdf') then
    raise exception 'GAGAL: akun Pusat yang bukan petugas tidak boleh melengkapi dokumen';
  end if;
  if pg_temp.unggah(v_cabang, v_skp, v_recap, 'b5.pdf') or pg_temp.hapus(v_cabang, v_skp, 'cabang.pdf') then
    raise exception 'GAGAL: cabang harus tetap terkunci selama Menunggu Pusat';
  end if;
  if pg_temp.hapus(v_pusat.id, v_skp, 'cabang.pdf') then
    raise exception 'GAGAL: petugas Pusat tidak boleh menghapus file cabang';
  end if;
  if not pg_temp.hapus(v_pusat.id, v_skp, 'pusat.pdf') or not pg_temp.hapus(v_pusat.id, v_skp2, 'pusat.pdf') then
    raise exception 'GAGAL: petugas Pusat harus bisa menghapus file unggahannya sendiri';
  end if;
  -- File cabang masih ada: syarat aplikasi untuk membiarkan centangnya.
  if not public.claim_document_has_file(v_skp, v_recap)
     or not (select is_fulfilled from public.distributor_claim_checklists
              where campaign_id = v_skp and document_type_id = v_recap) then
    raise exception 'GAGAL: centang harus bertahan selama file cabang masih ada';
  end if;
  -- File terakhir hilang: centang harus dilepas, tidak bisa tetap terpasang.
  if pg_temp.centang(v_pusat.id, v_skp2, v_recap, true) or not pg_temp.centang(v_pusat.id, v_skp2, v_recap, false) then
    raise exception 'GAGAL: tanpa file, petugas Pusat hanya boleh melepas centang';
  end if;
  raise notice 'LOLOS B: Menunggu Pusat';

  -- ============================================================
  -- C. Di Finance
  -- ============================================================
  insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id) values
    (v_skp,  'surat.pdf', 'tes/110-surat1.pdf', 'application/pdf', 1, v_pusat.id, v_surat),
    (v_skp2, 'surat.pdf', 'tes/110-surat2.pdf', 'application/pdf', 1, v_pusat.id, v_surat);
  perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-110-1', 1000, v_today);
  perform public.forward_claim_to_finance(v_skp2, v_pusat.id, 'INV-110-2', 1000, v_today);

  if pg_temp.unggah(v_pusat.id, v_skp, v_recap, 'c1.pdf') or pg_temp.unggah(v_cabang, v_skp, v_recap, 'c2.pdf') then
    raise exception 'GAGAL: tanpa permintaan revisi, dokumen harus tertutup bagi keduanya';
  end if;

  update public.claim_item_verifications set status = 'revision_requested', note = 'tes 110'
   where campaign_id in (v_skp, v_skp2) and document_type_id in (v_recap, v_nota);

  if not pg_temp.unggah(v_cabang, v_skp, v_recap, 'c3.pdf') then
    raise exception 'GAGAL: cabang pemegang klaim harus tetap bisa memperbaiki item yang direvisi';
  end if;
  if not pg_temp.unggah(v_pusat.id, v_skp, v_recap, 'c4.pdf') or not pg_temp.unggah(v_pusat.id, v_skp2, v_recap, 'c5.pdf') then
    raise exception 'GAGAL: petugas Pusat harus bisa memperbaiki item bertanda yang direvisi';
  end if;
  if pg_temp.unggah(v_pusat.id, v_skp, v_nota, 'c6.pdf') or pg_temp.unggah(v_lain, v_skp, v_recap, 'c7.pdf') then
    raise exception 'GAGAL: revisi tidak boleh membuka dokumen cabang lain atau akun Pusat yang bukan petugas';
  end if;

  -- Setelah unggahan pertama aplikasi mengembalikan item ke menunggu.
  update public.claim_item_verifications set status = 'pending', note = null
   where campaign_id in (v_skp, v_skp2) and document_type_id = v_recap;
  if pg_temp.unggah(v_pusat.id, v_skp, v_recap, 'c8.pdf') or pg_temp.unggah(v_cabang, v_skp, v_recap, 'c9.pdf') then
    raise exception 'GAGAL: item yang kembali menunggu pemeriksaan harus tertutup lagi';
  end if;
  raise notice 'LOLOS C: revisi Finance';

  -- ============================================================
  -- D. Tanda, dokumen terkunci, dan Master Data
  -- ============================================================
  update public.claim_item_verifications set status = 'revision_requested', note = 'tes 110'
   where campaign_id = v_skp and document_type_id = v_recap;

  update public.claim_document_types set pusat_can_complete = false where id = v_recap;
  if pg_temp.unggah(v_pusat.id, v_skp, v_recap, 'd1.pdf') then
    raise exception 'GAGAL: tanpa tanda, petugas Pusat tidak boleh melengkapi dokumen';
  end if;
  update public.claim_document_types set pusat_can_complete = true where id = v_recap;

  insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by) values (v_recap, v_lain, v_admin);
  if pg_temp.unggah(v_pusat.id, v_skp, v_recap, 'd2.pdf') then
    raise exception 'GAGAL: dokumen yang terkunci untuk akun lain tidak boleh terbuka lewat tanda ini';
  end if;

  perform pg_temp.masuk(v_pusat.id);
  set local role authenticated;
  v_n := 0;
  begin
    update public.claim_document_types set pusat_can_complete = true where id = v_nota;
    get diagnostics v_n = row_count;
  exception when insufficient_privilege then v_n := 0;
  end;
  reset role;
  perform pg_temp.masuk(null);
  if v_n <> 0 then
    raise exception 'GAGAL: selain admin tidak boleh mengubah tanda di Master Data';
  end if;
  raise notice 'LOLOS D: tanda, dokumen terkunci, dan Master Data';

  raise notice 'SEMUA LOLOS';
end
$$;

rollback;
