-- Tes Aktivitas Klaim Fase 8 (migrasi 109). Jalankan di SQL editor Supabase
-- SETELAH migrasi 109. Semua perubahan di-rollback; gagal = exception
-- "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji: Teruskan ditolak selama ada dokumen wajib yang terkunci untuk Pusat
-- tanpa file (semua namanya disebut), file lama cabang sah, dokumen opsional
-- dan dokumen cabang tidak menahan, tanpa penunjukan tidak ada yang menahan,
-- hak unggah cabang dan petugas Pusat (RLS), dan hak akses fungsi.

begin;

do $$
begin
  if to_regprocedure('public.claim_missing_pusat_documents(uuid, uuid)') is null then
    raise exception 'GAGAL: migrasi 109_pusat_documents_locked.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  c_tail     constant text := ' belum diunggah — unggah dulu sebelum meneruskan ke Finance';
  v_today    date := (now() at time zone 'Asia/Jakarta')::date;
  v_admin    uuid;
  v_creator  uuid;
  v_dept     uuid;
  v_brand    uuid;
  v_region   uuid;
  v_pusat    public.users;
  v_cabang   public.users;
  v_surat    uuid := (select id from public.claim_document_types
                       where lower(trim(name)) = 'surat pengantar klaim' limit 1);
  v_vat      uuid;
  v_wht      uuid;
  v_opsional uuid;
  v_kwitansi uuid;
  v_act      uuid;
  v_cat      uuid;
  v_skp      uuid;
  v_skp2     uuid;
  v_msg      text;
  v_caught   boolean;
begin
  select id into v_admin from public.users
   where role::text in ('admin', 'superadmin') and is_active order by id limit 1;
  select u.id, u.department_id into v_creator, v_dept
    from public.users u
    join public.departments d on d.id = u.department_id and lower(trim(d.name)) = 'sales'
   where u.role = 'user' and u.is_active and u.region_id is not null
   order by u.id limit 1;
  select u.* into v_pusat from public.users u
   where u.role::text = 'distributor' and u.is_active
     and u.distributor_id is not null and u.distributor_scope = 'pusat'
   order by exists (
       select 1 from public.users h
        where h.role::text = 'distributor' and h.is_active and h.region_id is not null
          and h.distributor_id = u.distributor_id and h.distributor_scope is distinct from 'pusat'
     ) desc, u.id
   limit 1;
  select h.* into v_cabang from public.users h
   where h.role::text = 'distributor' and h.is_active and h.region_id is not null
     and h.distributor_id = v_pusat.distributor_id and h.distributor_scope is distinct from 'pusat'
   order by h.id limit 1;
  select id into v_brand from public.brands limit 1;
  if v_admin is null or v_creator is null or v_pusat.id is null or v_surat is null then
    raise exception 'GAGAL: butuh akun admin, Sales, dan Pusat distributor aktif serta jenis dokumen Surat Pengantar Klaim untuk diuji';
  end if;
  v_region := coalesce(v_cabang.region_id, (select region_id from public.users where id = v_creator));

  -- Tanpa pengguna login = hak layanan (cara aplikasi memanggil fungsi klaim).
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  insert into public.claim_document_types (name, sort_order) values ('TES 109 VAT', 991) returning id into v_vat;
  insert into public.claim_document_types (name, sort_order) values ('TES 109 WHT', 992) returning id into v_wht;
  insert into public.claim_document_types (name, sort_order) values ('TES 109 Opsional', 993) returning id into v_opsional;
  insert into public.claim_document_types (name, sort_order) values ('TES 109 Kwitansi', 994) returning id into v_kwitansi;

  -- Satu akun Pusat memegang semua dokumen Pusat; Kwitansi milik cabang.
  delete from public.claim_document_type_uploaders where user_id is not null;
  insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by) values
    (v_surat, v_pusat.id, v_admin), (v_vat, v_pusat.id, v_admin),
    (v_wht, v_pusat.id, v_admin), (v_opsional, v_pusat.id, v_admin);

  insert into public.claim_activities (name, sort_order) values ('TES 109', 991) returning id into v_act;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 109 Kategori', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat;
  insert into public.claim_activity_categories (promotion_category_id, claim_activity_id) values (v_cat, v_act);
  insert into public.claim_activity_documents (claim_activity_id, document_type_id, is_required) values
    (v_act, v_vat, true), (v_act, v_wht, true), (v_act, v_opsional, false), (v_act, v_kwitansi, true);

  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, promotion_category_id, claim_activity_id,
    requested_budget, status, created_by, skp_number
  ) values (
    'TES 109 utama', v_dept, v_brand, v_region, v_pusat.distributor_id, v_cat, v_act,
    5000000, 'approved', v_creator, 'TES-109-1'
  ) returning id into v_skp;
  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, promotion_category_id, claim_activity_id,
    requested_budget, status, created_by, skp_number
  ) values (
    'TES 109 petugas dicabut', v_dept, v_brand, v_region, v_pusat.distributor_id, v_cat, v_act,
    5000000, 'approved', v_creator, 'TES-109-2'
  ) returning id into v_skp2;

  perform public.send_claim_to_pusat(v_skp, v_admin);
  perform public.send_claim_to_pusat(v_skp2, v_admin);

  -- ============================================================
  -- 1. Teruskan menyebut semua dokumen Pusat yang kurang
  -- ============================================================
  v_msg := null;
  begin
    perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-109', 1000, v_today);
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg is distinct from 'TES 109 VAT, TES 109 WHT' || c_tail then
    raise exception 'GAGAL: Teruskan harus ditolak dan menyebut semua dokumen Pusat wajib yang kurang, tanpa yang opsional dan milik cabang (%)', v_msg;
  end if;

  -- Admin terikat aturan yang sama
  v_msg := null;
  begin
    perform public.forward_claim_to_finance(v_skp, v_admin, 'INV-109', 1000, v_today);
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg is distinct from 'TES 109 VAT, TES 109 WHT' || c_tail then
    raise exception 'GAGAL: admin juga harus ditolak selama dokumen Pusat kurang (%)', v_msg;
  end if;

  -- File VAT yang diunggah pihak selain petugas Pusat tetap sah
  insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
  values (v_skp, 'vat.pdf', 'tes/109-vat.pdf', 'application/pdf', 1, coalesce(v_cabang.id, v_admin), v_vat);
  v_msg := null;
  begin
    perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-109', 1000, v_today);
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg is distinct from 'TES 109 WHT' || c_tail then
    raise exception 'GAGAL: file VAT lama harus memenuhi syarat dan hanya WHT yang masih kurang (%)', v_msg;
  end if;
  raise notice 'LOLOS: dokumen Pusat wajib menahan Teruskan, namanya disebut semua';

  -- ============================================================
  -- 2. Hak unggah selama Menunggu Pusat dan sebelumnya (RLS)
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_pusat.id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_pusat.id::text, true);
  if (select auth.uid()) is distinct from v_pusat.id then
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    raise notice 'DILEWATI: hak unggah — tidak bisa menyamar sebagai pengguna di sesi ini';
    insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
    values (v_skp, 'wht.pdf', 'tes/109-wht.pdf', 'application/pdf', 1, v_pusat.id, v_wht);
  else
    set local role authenticated;
    begin
      insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
      values (v_skp, 'wht.pdf', 'tes/109-wht.pdf', 'application/pdf', 1, v_pusat.id, v_wht);
    exception when insufficient_privilege then
      reset role; raise exception 'GAGAL: petugas Pusat harus bisa mengunggah WHT selama Menunggu Pusat';
    end;
    reset role;

    if v_cabang.id is null then
      raise notice 'DILEWATI: hak unggah cabang — perusahaan akun Pusat uji tidak punya akun cabang aktif';
    else
      -- SKP Disetujui: cabang mengunggah Kwitansi, tetapi tidak VAT / WHT.
      perform set_config('request.jwt.claims', '', true);
      perform set_config('request.jwt.claim.sub', '', true);
      perform public.return_claim_to_cabang(v_skp2, v_admin, 'tes 109');
      perform set_config('request.jwt.claims', json_build_object('sub', v_cabang.id, 'role', 'authenticated')::text, true);
      perform set_config('request.jwt.claim.sub', v_cabang.id::text, true);
      set local role authenticated;
      begin
        insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
        values (v_skp2, 'kwitansi.pdf', 'tes/109-kwitansi.pdf', 'application/pdf', 1, v_cabang.id, v_kwitansi);
      exception when insufficient_privilege then
        reset role; raise exception 'GAGAL: cabang harus tetap bisa mengunggah dokumennya sendiri';
      end;
      v_caught := false;
      begin
        insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
        values (v_skp2, 'vat.pdf', 'tes/109-vat2.pdf', 'application/pdf', 1, v_cabang.id, v_vat);
      exception when insufficient_privilege then v_caught := true;
      end;
      reset role;
      if not v_caught then
        raise exception 'GAGAL: cabang tidak boleh mengunggah dokumen yang terkunci untuk Pusat';
      end if;
      perform set_config('request.jwt.claims', '', true);
      perform set_config('request.jwt.claim.sub', '', true);
      perform public.send_claim_to_pusat(v_skp2, v_admin);
      raise notice 'LOLOS: hak unggah cabang dan petugas Pusat';
    end if;
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
  end if;

  -- ============================================================
  -- 3. Dokumen Pusat lengkap: opsional dan dokumen cabang tidak menahan
  -- ============================================================
  if public.claim_document_has_file(v_skp, v_opsional) or public.claim_document_has_file(v_skp, v_kwitansi) then
    raise exception 'GAGAL: prasyarat — dokumen opsional dan Kwitansi harus masih kosong';
  end if;
  perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-109', 1000, v_today);
  if (select status from public.campaigns where id = v_skp) <> 'claim_submitted' then
    raise exception 'GAGAL: klaim dengan dokumen Pusat lengkap harus sampai ke Finance';
  end if;
  raise notice 'LOLOS: dokumen opsional dan dokumen cabang tidak menahan';

  -- ============================================================
  -- 4. Penunjukan tidak dihitung: tidak ada dokumen terkunci
  -- ============================================================
  delete from public.claim_document_type_uploaders where user_id is not null;
  if public.claim_missing_pusat_documents(v_skp2, v_act) is not null then
    raise exception 'GAGAL: tanpa pengunggah khusus efektif tidak boleh ada dokumen Pusat yang menahan';
  end if;
  perform public.forward_claim_to_finance(v_skp2, v_admin, 'INV-109-2', 1000, v_today);
  if (select status from public.campaigns where id = v_skp2) <> 'claim_submitted' then
    raise exception 'GAGAL: admin harus bisa meneruskan klaim yang petugas Pusatnya sudah dicabut';
  end if;
  if public.claim_missing_pusat_documents(v_skp2, null) is not null then
    raise exception 'GAGAL: SKP tanpa Aktivitas Klaim tidak punya dokumen Pusat yang kurang';
  end if;
  raise notice 'LOLOS: tanpa penunjukan tidak ada yang menahan';

  -- ============================================================
  -- 5. Hak akses
  -- ============================================================
  if has_function_privilege('authenticated', 'public.claim_missing_pusat_documents(uuid, uuid)', 'execute')
     or has_function_privilege('anon', 'public.claim_missing_pusat_documents(uuid, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.forward_claim_to_finance(uuid, uuid, text, bigint, date)', 'execute') then
    raise exception 'GAGAL: fungsi klaim hanya boleh dipanggil hak layanan';
  end if;
  raise notice 'LOLOS: hak akses fungsi';

  raise notice 'SEMUA LOLOS';
end
$$;

rollback;
