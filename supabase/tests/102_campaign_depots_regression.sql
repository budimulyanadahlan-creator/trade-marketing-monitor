-- Tes Isian Depo pada SKP Fase 9 (penutup): depo tidak mengubah apa pun di
-- luar cakupannya. Tidak ada migrasi 102. Jalankan di SQL editor Supabase.
-- Semua perubahan di-rollback; gagal = exception "GAGAL: ...", sukses =
-- notice "SEMUA LOLOS".
--
-- Menguji: "Buat Klaim" SKP Nasional lahir tanpa depo, SKP impor massal
-- (hak layanan) tetap bisa masuk, depo bertahan sepanjang alur approval dan
-- klaim, dan memasang depo tidak mengubah data SKP, AA, budget, realisasi,
-- maupun SKP yang terlihat oleh tiap akun.

begin;

do $$
begin
  if to_regprocedure('public.change_campaign_depots(uuid, uuid[])') is null then
    raise exception 'GAGAL: migrasi 101_campaign_depot_changes.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  v_admin      uuid;
  v_creator    uuid;
  v_dept       uuid;
  v_brand      uuid;
  v_national   uuid := (select id from public.regions where lower(trim(name)) = 'national' limit 1);
  v_owner      public.users;
  v_depot      uuid;
  v_parent     uuid;
  v_child      uuid;
  v_import     uuid;
  v_skp        uuid;
  v_status     public.campaign_status;
  v_n          integer;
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
  select u.* into v_owner from public.users u
   where u.role::text = 'distributor' and u.is_active
     and u.distributor_id is not null and u.region_id is not null
   order by u.id limit 1;
  select id into v_brand from public.brands limit 1;
  if v_admin is null or v_creator is null or v_owner.id is null or v_national is null then
    raise exception 'GAGAL: butuh akun admin, Sales, dan distributor aktif serta region National untuk diuji';
  end if;

  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_owner.distributor_id, v_owner.region_id, 'TES 102 Depo') returning id into v_depot;

  -- ============================================================
  -- 1. Buat Klaim: turunan lahir tanpa depo walau perusahaannya punya depo
  -- ============================================================
  insert into public.campaigns (name, department_id, brand_id, region_id, status, created_by, is_national, skp_number)
    values ('TES 102 induk', v_dept, v_brand, v_national, 'approved', v_creator, true, 'TES-102')
    returning id into v_parent;
  v_child := public.create_national_child_claim(v_parent, v_owner.id);
  if v_child is null then raise exception 'GAGAL: Buat Klaim harus berhasil'; end if;
  select count(*) into v_n from public.campaign_depots where campaign_id in (v_parent, v_child);
  if v_n <> 0 then raise exception 'GAGAL: klaim turunan harus lahir tanpa depo'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  if (select auth.uid()) is distinct from v_admin then
    raise exception 'GAGAL: tidak bisa menyamar sebagai pengguna, RLS tidak teruji';
  end if;
  set local role authenticated;
  if public.change_campaign_depots(v_child, array[v_depot]) is not true then
    raise exception 'GAGAL: admin harus bisa mengisi depo klaim turunan';
  end if;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  raise notice 'LOLOS: klaim turunan lahir tanpa depo dan bisa diisi admin';

  -- ============================================================
  -- 2. Impor SKP massal: baris langsung Disetujui lewat hak layanan
  -- ============================================================
  set local role service_role;
  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, objective,
    requested_budget, actual_spent, status, created_by, submitted_at, reference_number, skp_number
  ) values (
    'TES 102 impor', v_dept, v_brand, v_owner.region_id, v_owner.distributor_id, 'tes',
    1000, 0, 'approved', v_creator, now(), 'TES-102-REF', 'TES-102-IMPOR'
  ) returning id into v_import;
  -- langkah "KAM → Nasional" skrip impor
  update public.campaigns
     set distributor_id = null, region_id = v_national, is_national = true
   where id = v_import;
  reset role;
  select count(*) into v_n from public.campaign_depots where campaign_id = v_import;
  if v_n <> 0 then raise exception 'GAGAL: SKP impor harus tanpa depo'; end if;
  raise notice 'LOLOS: impor SKP massal tidak terpengaruh';

  -- ============================================================
  -- 3. Depo bertahan di sepanjang alur approval dan klaim
  -- ============================================================
  insert into public.campaigns (name, department_id, brand_id, region_id, distributor_id, status, created_by)
    values ('TES 102 alur', v_dept, v_brand, v_owner.region_id, v_owner.distributor_id, 'draft', v_creator)
    returning id into v_skp;
  insert into public.campaign_depots values (v_skp, v_depot);
  foreach v_status in array array[
    'submitted', 'approved_l1', 'approved', 'ongoing', 'claim_submitted',
    'claim_verified', 'ready_to_pay', 'paid', 'completed'
  ]::public.campaign_status[] loop
    if v_status = 'claim_verified' then
      -- Migrasi 108: Terverifikasi hanya bila semua item di-Accept.
      update public.claim_item_verifications set status = 'accepted' where campaign_id = v_skp;
      insert into public.claim_item_verifications (campaign_id, item_type, status)
      select v_skp, 'amount', 'accepted'
       where not exists (select 1 from public.claim_item_verifications
                          where campaign_id = v_skp and item_type = 'amount');
    end if;
    update public.campaigns set status = v_status where id = v_skp;
    if (select status from public.campaigns where id = v_skp) is distinct from v_status then
      raise exception 'GAGAL: SKP berdepo harus bisa berstatus %', v_status;
    end if;
    select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
    if v_n <> 1 then raise exception 'GAGAL: depo hilang saat status menjadi %', v_status; end if;
  end loop;
  raise notice 'LOLOS: depo bertahan sepanjang alur approval dan klaim';

  -- ============================================================
  -- 4. Memasang depo tidak mengubah angka maupun visibilitas
  -- ============================================================
  -- Satu SKP uji per pasangan perusahaan + region akun distributor nyata.
  for v_pair in
    select distinct u.distributor_id, u.region_id from public.users u
     where u.role::text = 'distributor' and u.is_active
       and u.distributor_id is not null and u.region_id is not null
  loop
    insert into public.campaigns (name, department_id, brand_id, region_id, distributor_id, status, created_by, requested_budget)
      values ('TES 102 lihat', v_dept, v_brand, v_pair.region_id, v_pair.distributor_id, 'approved', v_creator, 1000)
      returning id into v_skp;
    v_tests := v_tests || v_skp;
    insert into public.distributor_depots (distributor_id, region_id, name)
      values (v_pair.distributor_id, v_pair.region_id, 'TES 102 Lihat');
  end loop;

  -- Satu akun per role + paling banyak 8 akun distributor.
  select array_agg(distinct x.id) into v_users from (
    (select distinct on (role) id from public.users where is_active order by role, id)
    union all
    (select id from public.users
      where role::text = 'distributor' and is_active and distributor_id is not null
      order by id limit 8)
  ) x;

  -- Putaran 1 = sebelum depo dipasang, putaran 2 = sesudah.
  for v_pass in 1..2 loop
    if v_pass = 2 then
      insert into public.campaign_depots (campaign_id, depot_id)
      select c.id, d.id
        from public.campaigns c
        join public.distributor_depots d
          on d.distributor_id = c.distributor_id and d.region_id = c.region_id and d.name = 'TES 102 Lihat'
       where c.id = any (v_tests);
      get diagnostics v_n = row_count;
      if v_n <> cardinality(v_tests) or v_n = 0 then
        raise exception 'GAGAL: depo uji tidak terpasang di semua SKP uji (% dari %)', v_n, cardinality(v_tests);
      end if;
    end if;

    -- Semua sumber angka Dashboard dan Monitoring Budget.
    select concat_ws('|',
      (select md5(string_agg(to_jsonb(c)::text, '' order by c.id)) from public.campaigns c),
      (select md5(string_agg(to_jsonb(a)::text, '' order by a.id)) from public.action_approvals a),
      (select md5(string_agg(to_jsonb(b)::text, '' order by b.id)) from public.master_budgets b),
      (select md5(string_agg(to_jsonb(r)::text, '' order by r.id)) from public.realizations r)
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
    raise exception 'GAGAL: memasang depo mengubah data SKP, AA, budget, atau realisasi';
  end if;
  raise notice 'LOLOS: angka SKP, AA, budget, dan realisasi tidak berubah';

  for v_user in select id, role::text as role from public.users where id = any (v_users) loop
    if v_before ->> v_user.id::text is distinct from v_after ->> v_user.id::text then
      raise exception 'GAGAL: SKP yang terlihat oleh role % berubah setelah depo dipasang', v_user.role;
    end if;
  end loop;
  raise notice 'LOLOS: SKP yang terlihat tetap sama untuk % akun', cardinality(v_users);
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Isian Depo pada SKP Fase 9 (102)'; end $$;

rollback;
