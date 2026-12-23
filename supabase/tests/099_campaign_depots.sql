-- Tes Isian Depo pada SKP Fase 4 (migrasi 099). Jalankan di SQL editor
-- Supabase SETELAH migrasi 099. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji: kecocokan depo dengan SKP, pelepasan otomatis, hapus bersama SKP,
-- simpan SKP + depo satu operasi, hak tulis, dan hak baca mengikuti SKP.

begin;

do $$
begin
  if to_regprocedure('public.save_campaign_form(uuid, jsonb, uuid[])') is null then
    raise exception 'GAGAL: migrasi 099_campaign_depots.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  v_creator   uuid;
  v_region    uuid;
  v_dept      uuid;
  v_outsider  uuid;
  v_brand     uuid;
  v_reg_b     uuid;
  v_dist_a    uuid;
  v_dist_b    uuid;
  v_d1        uuid;
  v_d2        uuid;
  v_d_off     uuid;
  v_d_reg_b   uuid;
  v_d_dist_b  uuid;
  v_skp       uuid;
  v_skp2      uuid;
  v_fields    jsonb;
  v_bad       uuid;
  v_caught    boolean;
  v_n         integer;
  v_m         integer;
  v_status    text;
  v_name      text;
  v_user      record;
  v_dist_user record;
  v_seen_yes  boolean := false;
  v_seen_no   boolean := false;
begin
  select u.id, u.region_id, u.department_id into v_creator, v_region, v_dept
    from public.users u
    join public.departments d on d.id = u.department_id and lower(trim(d.name)) = 'sales'
   where u.role = 'user' and u.is_active and u.region_id is not null
   order by u.id limit 1;
  if v_creator is null then
    raise exception 'GAGAL: tidak ada akun Sales aktif untuk diuji';
  end if;
  select u.id into v_outsider
    from public.users u
    join public.departments d on d.id = u.department_id and lower(trim(d.name)) = 'sales'
   where u.role = 'user' and u.is_active and u.region_id is not null and u.region_id <> v_region
   order by u.id limit 1;
  select id into v_brand from public.brands limit 1;

  insert into public.distributors (name) values ('TES 099 A') returning id into v_dist_a;
  insert into public.distributors (name) values ('TES 099 B') returning id into v_dist_b;
  insert into public.regions (name) values ('TES 099 Region B') returning id into v_reg_b;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_region, 'Depo Satu') returning id into v_d1;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_region, 'Depo Dua') returning id into v_d2;
  insert into public.distributor_depots (distributor_id, region_id, name, is_active)
    values (v_dist_a, v_region, 'Depo Tutup', false) returning id into v_d_off;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_reg_b, 'Depo Region B') returning id into v_d_reg_b;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_b, v_region, 'Depo Distributor B') returning id into v_d_dist_b;

  -- ============================================================
  -- 1. Pembuat menyimpan SKP + depo lewat fungsi form
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_creator, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_creator::text, true);
  if (select auth.uid()) is distinct from v_creator then
    raise exception 'GAGAL: tidak bisa menyamar sebagai pengguna, RLS tidak teruji';
  end if;
  set local role authenticated;

  v_fields := jsonb_build_object(
    'name', 'TES 099 SKP', 'department_id', v_dept, 'brand_id', v_brand, 'region_id', v_region,
    'distributor_id', v_dist_a, 'mechanism', 'tes', 'avg_sales_3months', 0,
    'requested_budget', 50000, 'sales_projection', 0,
    'start_date', '2026-12-01', 'end_date', '2026-12-31', 'status', 'draft'
  );

  v_skp := public.save_campaign_form(null, v_fields, array[v_d1, v_d2, v_d1]);
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 2 then raise exception 'GAGAL: SKP baru harus punya 2 depo, ada %', v_n; end if;
  select status::text into v_status from public.campaigns where id = v_skp and created_by = v_creator;
  if v_status is distinct from 'draft' then raise exception 'GAGAL: SKP baru harus draft milik pembuat'; end if;

  -- depo tidak sah: seluruh penyimpanan batal
  foreach v_bad in array array[v_d_off, v_d_reg_b, v_d_dist_b, gen_random_uuid()] loop
    v_caught := false;
    begin
      perform public.save_campaign_form(null, v_fields || '{"name":"TES 099 GAGAL"}', array[v_d1, v_bad]);
    exception when check_violation or foreign_key_violation then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: depo tidak sah diterima pada SKP baru (%)', v_bad; end if;

    v_caught := false;
    begin
      perform public.save_campaign_form(v_skp, v_fields || '{"name":"TES 099 GAGAL","status":"submitted"}', array[v_bad]);
    exception when check_violation or foreign_key_violation then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: depo tidak sah diterima saat mengajukan (%)', v_bad; end if;
  end loop;
  select count(*) into v_n from public.campaigns where name = 'TES 099 GAGAL';
  if v_n <> 0 then raise exception 'GAGAL: SKP tersimpan setengah jadi'; end if;
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 2 then raise exception 'GAGAL: depo lama hilang saat penyimpanan gagal'; end if;

  -- SKP tanpa distributor
  v_caught := false;
  begin
    perform public.save_campaign_form(null, v_fields || '{"distributor_id":null}', array[v_d1]);
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: SKP tanpa distributor tidak boleh punya depo'; end if;

  -- null = depo tidak disentuh; daftar kosong = dikosongkan
  perform public.save_campaign_form(v_skp, v_fields || '{"name":"TES 099 SKP ubah"}', null);
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 2 then raise exception 'GAGAL: simpan tanpa daftar depo tidak boleh mengubah depo'; end if;
  perform public.save_campaign_form(v_skp, v_fields, '{}');
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 0 then raise exception 'GAGAL: daftar kosong harus mengosongkan depo'; end if;
  perform public.save_campaign_form(v_skp, v_fields, array[v_d1, v_d2]);
  reset role;

  raise notice 'LOLOS: SKP + depo tersimpan satu operasi, depo tidak sah ditolak';

  -- depo yang dinonaktifkan setelah terpasang tetap sah
  update public.distributor_depots set is_active = false where id = v_d2;
  set local role authenticated;
  perform public.save_campaign_form(v_skp, v_fields, array[v_d1, v_d2]);
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 2 then raise exception 'GAGAL: depo nonaktif yang sudah terpasang harus tetap ada'; end if;

  -- ============================================================
  -- 2. Hak tulis
  -- ============================================================
  if v_outsider is not null then
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_outsider::text, true);
    set local role authenticated;
    if public.save_campaign_form(v_skp, v_fields, '{}') is not null then
      raise exception 'GAGAL: akun region lain tidak boleh menyimpan SKP';
    end if;
    delete from public.campaign_depots where campaign_id = v_skp;
    get diagnostics v_n = row_count;
    if v_n <> 0 then raise exception 'GAGAL: akun region lain tidak boleh melepas depo'; end if;
    select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
    if v_n <> 0 then raise exception 'GAGAL: akun region lain tidak boleh melihat depo SKP'; end if;
    raise notice 'LOLOS: akun Sales region lain tertolak';
  else
    raise notice 'DILEWATI: tidak ada akun Sales di region lain';
  end if;

  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_creator, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_creator::text, true);
  set local role authenticated;
  perform public.save_campaign_form(v_skp, v_fields || '{"status":"submitted"}', array[v_d1]);
  select status::text into v_status from public.campaigns where id = v_skp and submitted_at is not null;
  if v_status is distinct from 'submitted' then raise exception 'GAGAL: SKP harus Diajukan'; end if;
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp and depot_id = v_d1;
  if v_n <> 1 then raise exception 'GAGAL: Ajukan harus menyimpan depo'; end if;

  -- setelah diajukan depo terkunci untuk pembuat
  if public.save_campaign_form(v_skp, v_fields, '{}') is not null then
    raise exception 'GAGAL: SKP yang sudah diajukan tidak boleh disimpan ulang';
  end if;
  delete from public.campaign_depots where campaign_id = v_skp;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'GAGAL: depo SKP yang sudah diajukan tidak boleh dilepas'; end if;
  v_caught := false;
  begin
    insert into public.campaign_depots (campaign_id, depot_id) values (v_skp, v_d2);
  exception when insufficient_privilege or check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: depo SKP yang sudah diajukan tidak boleh ditambah'; end if;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  raise notice 'LOLOS: depo terkunci setelah SKP diajukan';

  -- ============================================================
  -- 3. Distributor / region berubah → depo dilepas
  -- ============================================================
  update public.campaigns set objective = 'ubah lain' where id = v_skp;
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 1 then raise exception 'GAGAL: mengubah isian lain tidak boleh melepas depo'; end if;
  update public.campaigns set region_id = v_reg_b where id = v_skp;
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 0 then raise exception 'GAGAL: ganti region harus melepas depo'; end if;
  insert into public.campaign_depots values (v_skp, v_d_reg_b);
  update public.campaigns set distributor_id = null where id = v_skp;
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 0 then raise exception 'GAGAL: mengosongkan distributor harus melepas depo'; end if;

  -- hapus SKP
  update public.campaigns set distributor_id = v_dist_a where id = v_skp;
  insert into public.campaign_depots values (v_skp, v_d_reg_b);
  delete from public.campaigns where id = v_skp;
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 0 then raise exception 'GAGAL: depo harus terhapus bersama SKP'; end if;
  raise notice 'LOLOS: pelepasan otomatis dan hapus bersama SKP';

  -- ============================================================
  -- 4. Hak baca mengikuti SKP, satu akun per role + akun distributor
  -- ============================================================
  -- SKP 1: distributor uji (tidak terlihat akun distributor nyata).
  insert into public.campaigns (name, department_id, brand_id, region_id, distributor_id, status, created_by)
    values ('TES 099 baca 1', v_dept, v_brand, v_region, v_dist_a, 'approved', v_creator) returning id into v_skp;
  insert into public.campaign_depots values (v_skp, v_d1);

  -- SKP 2: milik perusahaan + region sebuah akun distributor nyata.
  select u.id, u.distributor_id, u.region_id into v_dist_user
    from public.users u
   where u.role::text = 'distributor' and u.is_active
     and u.distributor_id is not null and u.region_id is not null
   order by u.id limit 1;
  if v_dist_user.id is null then
    raise exception 'GAGAL: tidak ada akun distributor aktif ber-region untuk diuji';
  end if;
  insert into public.campaigns (name, department_id, brand_id, region_id, distributor_id, status, created_by)
    values ('TES 099 baca 2', v_dept, v_brand, v_dist_user.region_id, v_dist_user.distributor_id, 'approved', v_creator)
    returning id into v_skp2;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_user.distributor_id, v_dist_user.region_id, 'TES 099 Depo Baca') returning id into v_d2;
  insert into public.campaign_depots values (v_skp2, v_d2);

  for v_user in
    (select distinct on (role) id, role::text as role from public.users where is_active order by role, id)
    union
    select v_dist_user.id, 'distributor'
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_user.id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_user.id::text, true);
    set local role authenticated;
    foreach v_bad in array array[v_skp, v_skp2] loop
      select count(*) into v_n from public.campaigns where id = v_bad;
      select count(*), min(d.name) into v_m, v_name
        from public.campaign_depots k join public.distributor_depots d on d.id = k.depot_id
       where k.campaign_id = v_bad;
      if v_n <> v_m then
        raise exception 'GAGAL: role % melihat SKP=% tetapi depo=%', v_user.role, v_n, v_m;
      end if;
      if v_user.id = v_dist_user.id then
        v_seen_yes := v_seen_yes or v_n = 1;
        v_seen_no  := v_seen_no or v_n = 0;
      end if;
    end loop;
    reset role;
    raise notice 'LOLOS: hak baca depo role % sama dengan SKP-nya', v_user.role;
  end loop;
  if not (v_seen_yes and v_seen_no) then
    raise exception 'GAGAL: akun distributor harus melihat depo SKP-nya sendiri saja (terlihat=%, tertolak=%)', v_seen_yes, v_seen_no;
  end if;
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Isian Depo pada SKP Fase 4 (099)'; end $$;

rollback;
