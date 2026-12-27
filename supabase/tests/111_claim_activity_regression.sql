-- Tes Aktivitas Klaim Fase 10 (penutup). Tidak ada migrasi 111. Jalankan di SQL
-- editor Supabase setelah migrasi 104-110. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Berbeda dari tes 104-110 yang memakai aktivitas buatan, tes ini memakai
-- delapan Aktivitas Klaim yang sebenarnya:
--   1. item yang diperiksa Finance sama dengan tabel PRD, lewat Pusat maupun
--      Submit Klaim langsung, dan klaimnya bisa sampai Dibayar;
--   2. klaim turunan Nasional memakai daftar induknya;
--   3. aktivitas bertahan sepanjang alur approval;
--   4. "Ubah Aktivitas" tidak mengubah kategori, budget, AA, realisasi, riwayat
--      approval, maupun SKP yang terlihat oleh tiap akun.
--
-- Bagian 1 dan 2 akan gagal bila admin sudah mengubah daftar dokumen aktivitas
-- di Master Data: sesuaikan pg_temp.tes111_prd dulu.

begin;

do $$
begin
  if to_regprocedure('public.claim_document_pusat_completion_open(uuid, uuid)') is null then
    raise exception 'GAGAL: migrasi 110_pusat_completes_documents.sql belum dijalankan — jalankan migrasi 104-110 dulu, baru tes ini';
  end if;
end
$$;

-- Satu huruf per aktivitas, urut sort_order: V wajib, o opsional, - tidak
-- diminta. Urutannya: Add. Discount, Rafaksi, Incentive Distributor, Incentive
-- Team, Listing, Gondola / Display, Competition, Sample/FOC.
create function pg_temp.tes111_prd() returns table (document text, pusat boolean, marks text) language sql as $$
  values
  ('SKP Number',                  false, 'VVVVVVVV'),
  ('Checklist Form (ASM Sign)',   false, 'VVVVVVVV'),
  ('Surat Pengantar Klaim',       true,  'VVVVVVVV'),
  ('VAT Document',                true,  'VoV-VVVV'),
  ('WHT 23',                      true,  '----V---'),
  ('WHT Final 4(2)',              true,  '-----V--'),
  ('Recap Sell In/Sell Out',      false, 'VVVV--VV'),
  ('Delivery Note / Surat Jalan', false, 'V------V'),
  ('Kwitansi Outlet',             false, '-V--VVV-'),
  ('Transfer Slip',               false, '---VVV--'),
  ('ID Card & Phone No',          false, '---V----'),
  ('Agreement Store',             false, '-V--VV--'),
  ('Foto Timestamp',              false, '-V--VV-V');
$$;

-- Daftar menurut PRD untuk aktivitas ke-n: "nama (wajib), nama (opsional), ...".
create function pg_temp.tes111_harapan(p_n integer) returns text language sql as $$
  select string_agg(document || case substr(marks, p_n, 1) when 'V' then ' (wajib)' else ' (opsional)' end,
                    ', ' order by document)
    from pg_temp.tes111_prd() where substr(marks, p_n, 1) <> '-';
$$;

-- Daftar yang diperiksa Finance pada sebuah klaim, dalam bentuk yang sama.
create function pg_temp.tes111_item(p_skp uuid) returns text language sql as $$
  select string_agg(btrim(t.name) || case when v.is_required then ' (wajib)' else ' (opsional)' end,
                    ', ' order by btrim(t.name))
    from public.claim_item_verifications v
    join public.claim_document_types t on t.id = v.document_type_id
   where v.campaign_id = p_skp;
$$;

do $$
declare
  c_names constant text[] := array[
    'Add. Discount / Trade Promo', 'Rafaksi', 'Incentive Distributor', 'Incentive Team',
    'Listing', 'Gondola / Display', 'Competition', 'Sample/FOC'
  ];
  c_tail       constant text := ' belum diunggah — unggah dulu sebelum meneruskan ke Finance';
  v_today      date := (now() at time zone 'Asia/Jakarta')::date;
  v_national   uuid := (select id from public.regions where lower(trim(name)) = 'national' limit 1);
  v_admin      uuid;
  v_creator    uuid;
  v_dept       uuid;
  v_brand      uuid;
  v_pusat      public.users;
  v_cabang     public.users;
  v_acts       uuid[];
  v_cat        uuid;
  v_tpf        uuid;
  v_skp        uuid;
  v_parent     uuid;
  v_child      uuid;
  v_child2     uuid;
  v_route      text;
  v_status     public.campaign_status;
  v_msg        text;
  v_text       text;
  v_n          integer;
  v_res        jsonb;
  v_pair       record;
  v_user       record;
  v_users      uuid[];
  v_uid        uuid;
  v_tests      uuid[] := '{}';
  v_visible    text;
  v_before     jsonb := '{}';
  v_after      jsonb := '{}';
  v_sum_before text;
  v_sum_after  text;
  v_pass       integer;
begin
  select id into v_admin from public.users
   where role::text in ('admin', 'superadmin') and is_active order by id limit 1;
  select u.id, u.department_id into v_creator, v_dept
    from public.users u
    join public.departments d on d.id = u.department_id and lower(trim(d.name)) = 'sales'
   where u.role = 'user' and u.is_active and u.region_id is not null
   order by u.id limit 1;
  -- Akun Pusat yang perusahaannya juga punya akun cabang.
  select u.* into v_pusat from public.users u
   where u.role::text = 'distributor' and u.is_active
     and u.distributor_id is not null and u.distributor_scope = 'pusat'
     and exists (
       select 1 from public.users h
        where h.role::text = 'distributor' and h.is_active and h.region_id is not null
          and h.distributor_id = u.distributor_id and h.distributor_scope is distinct from 'pusat')
   order by u.id limit 1;
  select h.* into v_cabang from public.users h
   where h.role::text = 'distributor' and h.is_active and h.region_id is not null
     and h.distributor_id = v_pusat.distributor_id and h.distributor_scope is distinct from 'pusat'
   order by h.id limit 1;
  select id into v_brand from public.brands limit 1;
  select id into v_tpf from public.promotion_categories where btrim(name) = 'Trade Promo Fund';
  select array_agg(a.id order by x.ord) into v_acts
    from unnest(c_names) with ordinality as x(name, ord)
    join public.claim_activities a on a.name = x.name and a.is_active;
  if v_admin is null or v_creator is null or v_pusat.id is null or v_cabang.id is null
     or v_national is null or v_tpf is null then
    raise exception 'GAGAL: butuh akun admin, Sales, Pusat dan cabang distributor aktif, region National, serta kategori Trade Promo Fund untuk diuji';
  end if;
  if coalesce(cardinality(v_acts), 0) <> 8 then
    raise exception 'GAGAL: delapan Aktivitas Klaim PRD harus ada dan aktif (ada %)', coalesce(cardinality(v_acts), 0);
  end if;

  -- Pengaturan yang boleh diubah admin: notice, bukan kegagalan.
  select string_agg(p.document, ', ') into v_text from pg_temp.tes111_prd() p
   where p.pusat and not exists (
     select 1 from public.claim_document_type_uploaders up
       join public.claim_document_types t on t.id = up.document_type_id
      where btrim(t.name) = p.document and up.user_id is not null);
  if v_text is not null then
    raise notice 'PERIKSA: dokumen Pusat tanpa pengunggah khusus di Master Data: %', v_text;
  end if;

  -- Tanpa pengguna login = hak layanan (cara aplikasi memanggil fungsi klaim).
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  -- ============================================================
  -- 1. Delapan aktivitas, dua jalur: daftar di Finance = PRD
  -- ============================================================
  foreach v_route in array array['pusat', 'langsung'] loop
    delete from public.claim_document_type_uploaders where user_id is not null;
    if v_route = 'pusat' then
      insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
      select t.id, v_pusat.id, v_admin
        from public.claim_document_types t join pg_temp.tes111_prd() p on p.document = btrim(t.name) and p.pusat;
    end if;

    for n in 1..8 loop
      select l.promotion_category_id into v_cat from public.claim_activity_categories l
       where l.claim_activity_id = v_acts[n] order by l.promotion_category_id limit 1;
      if v_cat is null then
        raise exception 'GAGAL: aktivitas % tidak dipakai kategori mana pun', c_names[n];
      end if;

      insert into public.campaigns (
        name, department_id, brand_id, region_id, distributor_id, promotion_category_id, claim_activity_id,
        requested_budget, status, created_by, skp_number
      ) values (
        'TES 111 ' || v_route || ' ' || c_names[n], v_dept, v_brand, v_cabang.region_id, v_pusat.distributor_id,
        v_cat, v_acts[n], 5000000, 'approved', v_creator, 'TES-111-' || v_route || '-' || n
      ) returning id into v_skp;

      if v_route = 'pusat' then
        perform public.send_claim_to_pusat(v_skp, v_cabang.id);

        -- Belum ada file: ditolak dengan nama semua dokumen Pusat yang wajib.
        select string_agg(t.name, ', ' order by t.sort_order, t.name) || c_tail into v_text
          from pg_temp.tes111_prd() p join public.claim_document_types t on btrim(t.name) = p.document
         where p.pusat and substr(p.marks, n, 1) = 'V';
        v_msg := null;
        begin
          perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-111', 1000, v_today);
        exception when others then v_msg := sqlerrm;
        end;
        if v_msg is distinct from v_text then
          raise exception 'GAGAL: Teruskan % tanpa dokumen Pusat — seharusnya "%", ternyata "%"', c_names[n], v_text, v_msg;
        end if;

        insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
        select v_skp, 'pusat.pdf', 'tes/111-' || n || '-' || t.id || '.pdf', 'application/pdf', 1, v_pusat.id, t.id
          from pg_temp.tes111_prd() p join public.claim_document_types t on btrim(t.name) = p.document
         where p.pusat and substr(p.marks, n, 1) = 'V';
        perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-111', 1000, v_today);
      else
        -- Tanpa petugas Pusat: tidak ada dokumen yang menahan.
        perform public.submit_claim_direct(v_skp, v_cabang.id, 'INV-111', 1000, v_today);
      end if;

      v_text := pg_temp.tes111_item(v_skp);
      if v_text is distinct from pg_temp.tes111_harapan(n) then
        raise exception 'GAGAL: daftar % (jalur %) berbeda dari PRD — seharusnya "%", ternyata "%"',
          c_names[n], v_route, pg_temp.tes111_harapan(n), v_text;
      end if;

      -- Item wajib dan nominal di-Accept; opsional dibiarkan kosong.
      update public.claim_item_verifications set status = 'accepted'
       where campaign_id = v_skp and is_required;
      update public.campaigns set status = 'claim_verified' where id = v_skp;
      update public.campaigns set status = 'ready_to_pay' where id = v_skp;
      update public.campaigns set status = 'paid', paid_at = now() where id = v_skp;
      if (select status from public.campaigns where id = v_skp) <> 'paid' then
        raise exception 'GAGAL: klaim % (jalur %) harus bisa sampai Dibayar', c_names[n], v_route;
      end if;
    end loop;
    raise notice 'LOLOS: delapan aktivitas sesuai PRD sampai Dibayar, jalur %', v_route;
  end loop;

  -- ============================================================
  -- 2. Klaim turunan Nasional (tanpa petugas Pusat, sisa bagian 1)
  -- ============================================================
  insert into public.campaigns (
    name, department_id, brand_id, region_id, promotion_category_id, claim_activity_id,
    status, created_by, is_national, skp_number
  ) values (
    'TES 111 induk', v_dept, v_brand, v_national, v_tpf, v_acts[2],
    'approved', v_creator, true, 'TES-111-N'
  ) returning id into v_parent;
  v_child := public.create_national_child_claim(v_parent, v_cabang.id);
  perform public.submit_claim_direct(v_child, v_cabang.id, 'INV-111-N1', 1000, v_today);
  if pg_temp.tes111_item(v_child) is distinct from pg_temp.tes111_harapan(2) then
    raise exception 'GAGAL: klaim turunan harus memakai daftar Rafaksi milik induknya (%)', pg_temp.tes111_item(v_child);
  end if;
  v_child2 := public.create_national_child_claim(v_parent, v_cabang.id);

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  if (select auth.uid()) is distinct from v_admin then
    raise exception 'GAGAL: tidak bisa menyamar sebagai pengguna di sesi ini — jalankan di SQL editor Supabase';
  end if;
  set local role authenticated;
  v_res := public.change_campaign_claim_activity(v_parent, v_acts[7]);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if v_res is distinct from '{"changed": true, "children_changed": 1, "children_skipped": 1}'::jsonb then
    raise exception 'GAGAL: Ubah Aktivitas di induk harus mengubah satu turunan dan melewati satu yang di Finance (%)', v_res;
  end if;

  perform public.submit_claim_direct(v_child2, v_cabang.id, 'INV-111-N2', 1000, v_today);
  if pg_temp.tes111_item(v_child2) is distinct from pg_temp.tes111_harapan(7) then
    raise exception 'GAGAL: turunan yang belum sampai Finance harus memakai daftar Competition (%)', pg_temp.tes111_item(v_child2);
  end if;
  if pg_temp.tes111_item(v_child) is distinct from pg_temp.tes111_harapan(2) then
    raise exception 'GAGAL: turunan yang sudah di Finance harus tetap memakai daftar Rafaksi (%)', pg_temp.tes111_item(v_child);
  end if;
  raise notice 'LOLOS: klaim turunan Nasional';

  -- ============================================================
  -- 3. Alur approval tidak mengubah aktivitas, kategori, atau budget
  -- ============================================================
  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, promotion_category_id, claim_activity_id,
    requested_budget, status, created_by
  ) values (
    'TES 111 approval', v_dept, v_brand, v_cabang.region_id, v_pusat.distributor_id, v_tpf, v_acts[2],
    5000000, 'draft', v_creator
  ) returning id into v_skp;
  foreach v_status in array array[
    'submitted', 'rejected', 'draft', 'submitted', 'approved_l1', 'approved', 'ongoing'
  ]::public.campaign_status[] loop
    update public.campaigns set status = v_status where id = v_skp;
    if not exists (
      select 1 from public.campaigns
       where id = v_skp and status = v_status and claim_activity_id = v_acts[2]
         and promotion_category_id = v_tpf and requested_budget = 5000000
    ) then
      raise exception 'GAGAL: SKP Rafaksi harus bisa berstatus % tanpa berubah isinya', v_status;
    end if;
  end loop;
  raise notice 'LOLOS: alur approval';

  -- ============================================================
  -- 4. "Ubah Aktivitas" tidak mengubah angka maupun visibilitas
  -- ============================================================
  -- Satu SKP uji per pasangan perusahaan + region akun distributor nyata.
  for v_pair in
    select distinct u.distributor_id, u.region_id from public.users u
     where u.role::text = 'distributor' and u.is_active
       and u.distributor_id is not null and u.region_id is not null
  loop
    insert into public.campaigns (
      name, department_id, brand_id, region_id, distributor_id, promotion_category_id, claim_activity_id,
      requested_budget, status, created_by
    ) values (
      'TES 111 lihat', v_dept, v_brand, v_pair.region_id, v_pair.distributor_id, v_tpf, v_acts[2],
      1000, 'approved', v_creator
    ) returning id into v_skp;
    v_tests := v_tests || v_skp;
  end loop;

  -- Satu akun per role + paling banyak 8 akun distributor.
  select array_agg(distinct x.id) into v_users from (
    (select distinct on (role) id from public.users where is_active order by role, id)
    union all
    (select id from public.users
      where role::text = 'distributor' and is_active and distributor_id is not null
      order by id limit 8)
  ) x;

  -- Putaran 1 = sebelum aktivitas diubah, putaran 2 = sesudah.
  for v_pass in 1..2 loop
    if v_pass = 2 then
      perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
      perform set_config('request.jwt.claim.sub', v_admin::text, true);
      set local role authenticated;
      foreach v_skp in array v_tests loop
        perform public.change_campaign_claim_activity(v_skp, v_acts[1]);
      end loop;
      reset role;
      perform set_config('request.jwt.claims', '', true);
      perform set_config('request.jwt.claim.sub', '', true);
      select count(*) into v_n from public.campaigns where id = any (v_tests) and claim_activity_id = v_acts[1];
      if v_n <> cardinality(v_tests) or v_n = 0 then
        raise exception 'GAGAL: aktivitas tidak berubah di semua SKP uji (% dari %)', v_n, cardinality(v_tests);
      end if;
    end if;

    -- Semua sumber angka Dashboard, Rekap, dan Monitoring Budget.
    select concat_ws('|',
      (select md5(string_agg((to_jsonb(c) - 'claim_activity_id' - 'updated_at')::text, '' order by c.id)) from public.campaigns c),
      (select md5(string_agg(to_jsonb(a)::text, '' order by a.id)) from public.action_approvals a),
      (select md5(string_agg(to_jsonb(b)::text, '' order by b.id)) from public.master_budgets b),
      (select md5(string_agg(to_jsonb(l)::text, '' order by l.id)) from public.budget_allocations l),
      (select md5(string_agg(to_jsonb(r)::text, '' order by r.id)) from public.realizations r),
      (select md5(string_agg(to_jsonb(h)::text, '' order by h.id)) from public.approval_history h)
    ) into v_visible;
    if v_pass = 1 then v_sum_before := v_visible; else v_sum_after := v_visible; end if;

    foreach v_uid in array v_users loop
      perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
      perform set_config('request.jwt.claim.sub', v_uid::text, true);
      set local role authenticated;
      select count(*) || ':' || coalesce(md5(string_agg(c.id::text, '' order by c.id)), '-')
        into v_visible from public.campaigns c;
      reset role;
      if v_pass = 1 then
        v_before := v_before || jsonb_build_object(v_uid::text, v_visible);
      else
        v_after := v_after || jsonb_build_object(v_uid::text, v_visible);
      end if;
    end loop;
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
  end loop;

  if v_sum_before is distinct from v_sum_after then
    raise exception 'GAGAL: Ubah Aktivitas mengubah data SKP lain, AA, budget, realisasi, atau riwayat approval';
  end if;
  raise notice 'LOLOS: kategori, budget, AA, realisasi, dan riwayat approval tidak berubah';

  for v_user in select id, role::text as role from public.users where id = any (v_users) loop
    if v_before ->> v_user.id::text is distinct from v_after ->> v_user.id::text then
      raise exception 'GAGAL: SKP yang terlihat oleh role % berubah setelah aktivitas diubah', v_user.role;
    end if;
  end loop;
  raise notice 'LOLOS: SKP yang terlihat tetap sama untuk % akun', cardinality(v_users);
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Aktivitas Klaim Fase 10 (111)'; end $$;

rollback;
