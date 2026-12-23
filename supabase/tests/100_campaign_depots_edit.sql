-- Tes Isian Depo pada SKP Fase 5: mengedit depo SKP yang sudah ada. Tidak ada
-- migrasi 100 — aturannya sudah ada di migrasi 099. Jalankan di SQL editor
-- Supabase. Semua perubahan di-rollback; gagal = exception "GAGAL: ...",
-- sukses = notice "SEMUA LOLOS".
--
-- Menguji: rekan Sales se-region mengubah depo SKP Ditolak, depo nonaktif yang
-- terpasang, ganti distributor/region lewat form, kunci setelah diajukan, dan
-- "Jadikan Nasional" pada SKP berdepo.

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
  v_creator  uuid;
  v_editor   uuid;
  v_admin    uuid;
  v_region   uuid;
  v_dept     uuid;
  v_brand    uuid;
  v_national uuid;
  v_reg_b    uuid;
  v_dist_a   uuid;
  v_dist_b   uuid;
  v_d1       uuid;
  v_d2       uuid;
  v_d_off    uuid;
  v_d_off2   uuid;
  v_d_b      uuid;
  v_skp      uuid;
  v_fields   jsonb;
  v_ids      uuid[];
  v_caught   boolean;
  v_n        integer;
  v_ok       boolean;
begin
  -- Pembuat dan rekan Sales di region yang sama.
  select a.id, b.id, a.region_id, a.department_id
    into v_creator, v_editor, v_region, v_dept
    from public.users a
    join public.departments d on d.id = a.department_id and lower(trim(d.name)) = 'sales'
    join public.users b on b.region_id = a.region_id and b.department_id = a.department_id and b.id <> a.id
   where a.role = 'user' and a.is_active and b.role = 'user' and b.is_active
   order by a.id, b.id limit 1;
  if v_creator is null then
    raise exception 'GAGAL: butuh dua akun Sales aktif di region yang sama untuk diuji';
  end if;
  select id into v_admin from public.users
   where role::text in ('admin', 'superadmin') and is_active order by id limit 1;
  select id into v_national from public.regions where lower(trim(name)) = 'national' limit 1;
  if v_admin is null or v_national is null then
    raise exception 'GAGAL: butuh akun admin aktif dan region National untuk diuji';
  end if;
  select id into v_brand from public.brands limit 1;

  insert into public.distributors (name) values ('TES 100 A') returning id into v_dist_a;
  insert into public.distributors (name) values ('TES 100 B') returning id into v_dist_b;
  insert into public.regions (name) values ('TES 100 Region B') returning id into v_reg_b;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_region, 'Depo Satu') returning id into v_d1;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_region, 'Depo Dua') returning id into v_d2;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_region, 'Depo Tutup') returning id into v_d_off;
  insert into public.distributor_depots (distributor_id, region_id, name, is_active)
    values (v_dist_a, v_region, 'Depo Tutup Lain', false) returning id into v_d_off2;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_b, v_region, 'Depo B') returning id into v_d_b;

  -- SKP Ditolak berdepo; salah satu deponya dinonaktifkan setelah terpasang.
  insert into public.campaigns (name, department_id, brand_id, region_id, distributor_id, status, created_by)
    values ('TES 100 SKP', v_dept, v_brand, v_region, v_dist_a, 'rejected', v_creator)
    returning id into v_skp;
  insert into public.campaign_depots values (v_skp, v_d1), (v_skp, v_d_off);
  update public.distributor_depots set is_active = false where id = v_d_off;

  v_fields := jsonb_build_object(
    'name', 'TES 100 SKP', 'department_id', v_dept, 'brand_id', v_brand, 'region_id', v_region,
    'distributor_id', v_dist_a, 'mechanism', 'tes', 'avg_sales_3months', 0,
    'requested_budget', 50000, 'sales_projection', 0,
    'start_date', '2026-12-01', 'end_date', '2026-12-31', 'status', 'draft'
  );

  -- ============================================================
  -- 1. Rekan Sales se-region mengedit SKP Ditolak
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_editor, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_editor::text, true);
  if (select auth.uid()) is distinct from v_editor then
    raise exception 'GAGAL: tidak bisa menyamar sebagai pengguna, RLS tidak teruji';
  end if;
  set local role authenticated;

  -- tambah Dua, lepas Satu, pertahankan yang nonaktif
  if public.save_campaign_form(v_skp, v_fields, array[v_d2, v_d_off]) is distinct from v_skp then
    raise exception 'GAGAL: rekan Sales se-region harus bisa menyimpan SKP Ditolak';
  end if;
  select array_agg(depot_id order by depot_id) into v_ids from public.campaign_depots where campaign_id = v_skp;
  if v_ids is distinct from (select array_agg(x order by x) from unnest(array[v_d2, v_d_off]) x) then
    raise exception 'GAGAL: depo harus persis mengikuti centang terbaru';
  end if;

  -- depo nonaktif lain tidak bisa ditambahkan, dan daftar lama tetap utuh
  v_caught := false;
  begin
    perform public.save_campaign_form(v_skp, v_fields, array[v_d_off, v_d_off2]);
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: depo nonaktif lain tidak boleh ditambahkan'; end if;
  select count(*) into v_n from public.campaign_depots
   where campaign_id = v_skp and depot_id in (v_d2, v_d_off);
  if v_n <> 2 then raise exception 'GAGAL: depo lama hilang saat penyimpanan gagal'; end if;

  -- depo nonaktif yang sudah dilepas tidak bisa dipasang lagi
  perform public.save_campaign_form(v_skp, v_fields, array[v_d2]);
  v_caught := false;
  begin
    perform public.save_campaign_form(v_skp, v_fields, array[v_d2, v_d_off]);
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: depo nonaktif yang sudah dilepas tidak boleh dipasang lagi'; end if;

  -- isian lain berubah, distributor/region sama → depo tetap
  perform public.save_campaign_form(v_skp, v_fields || '{"objective":"ubah lain"}', null);
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp and depot_id = v_d2;
  if v_n <> 1 then raise exception 'GAGAL: mengubah isian lain tidak boleh melepas depo'; end if;
  raise notice 'LOLOS: rekan se-region mengubah depo SKP Ditolak';

  -- ============================================================
  -- 2. Ganti distributor lewat form
  -- ============================================================
  perform public.save_campaign_form(v_skp, v_fields || jsonb_build_object('distributor_id', v_dist_b), array[v_d_b]);
  select array_agg(depot_id) into v_ids from public.campaign_depots where campaign_id = v_skp;
  if v_ids is distinct from array[v_d_b] then
    raise exception 'GAGAL: ganti distributor harus menyisakan depo distributor baru saja';
  end if;
  -- aplikasi yang tidak mengirim depo pun tidak meninggalkan depo distributor lama
  perform public.save_campaign_form(v_skp, v_fields, null);
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 0 then raise exception 'GAGAL: ganti distributor tanpa daftar depo harus melepas semua depo'; end if;
  raise notice 'LOLOS: ganti distributor lewat form';

  -- ============================================================
  -- 3. Terkunci setelah diajukan, juga untuk rekan
  -- ============================================================
  perform public.save_campaign_form(v_skp, v_fields || '{"status":"submitted"}', array[v_d1]);
  if public.save_campaign_form(v_skp, v_fields, '{}') is not null then
    raise exception 'GAGAL: SKP yang sudah diajukan tidak boleh disimpan ulang oleh rekan';
  end if;
  delete from public.campaign_depots where campaign_id = v_skp;
  get diagnostics v_n = row_count;
  if v_n <> 0 then raise exception 'GAGAL: rekan tidak boleh melepas depo SKP yang sudah diajukan'; end if;
  v_caught := false;
  begin
    insert into public.campaign_depots values (v_skp, v_d2);
  exception when insufficient_privilege or check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: rekan tidak boleh menambah depo SKP yang sudah diajukan'; end if;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  raise notice 'LOLOS: depo terkunci setelah SKP diajukan';

  -- ============================================================
  -- 4. Region berubah, lalu "Jadikan Nasional" oleh admin
  -- ============================================================
  insert into public.campaigns (name, department_id, brand_id, region_id, distributor_id, status, created_by)
    values ('TES 100 region', v_dept, v_brand, v_region, v_dist_a, 'approved', v_creator)
    returning id into v_skp;
  insert into public.campaign_depots values (v_skp, v_d1), (v_skp, v_d2);
  update public.campaigns set region_id = v_reg_b where id = v_skp;
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 0 then raise exception 'GAGAL: ganti region harus melepas depo'; end if;

  insert into public.campaigns (name, department_id, brand_id, region_id, distributor_id, status, created_by)
    values ('TES 100 nasional', v_dept, v_brand, v_region, v_dist_a, 'approved', v_creator)
    returning id into v_skp;
  insert into public.campaign_depots values (v_skp, v_d1), (v_skp, v_d2);

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  set local role authenticated;
  -- sama dengan makeNationalAction (app/actions/national-skp.ts)
  update public.campaigns
     set is_national = true, distributor_id = null, region_id = v_national
   where id = v_skp and status = 'approved' and is_national = false;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'GAGAL: Jadikan Nasional pada SKP berdepo harus berhasil'; end if;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  select is_national into v_ok from public.campaigns where id = v_skp;
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_ok is not true or v_n <> 0 then
    raise exception 'GAGAL: SKP Nasional tidak boleh punya depo (tersisa %)', v_n;
  end if;
  raise notice 'LOLOS: Jadikan Nasional melepas depo';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Isian Depo pada SKP Fase 5 (100)'; end $$;

rollback;
