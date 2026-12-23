-- Tes Isian Depo pada SKP Fase 8 (migrasi 101). Jalankan di SQL editor
-- Supabase SETELAH migrasi 101. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji: "Ubah Depo" oleh admin di semua status, catatan perubahan, tanpa
-- catatan bila tidak berubah atau gagal, penolakan non-admin, tidak ada jalur
-- tulis langsung ke catatan, dan hak baca catatan mengikuti SKP.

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
  v_admin     uuid;
  v_creator   uuid;
  v_region    uuid;
  v_dept      uuid;
  v_brand     uuid;
  v_reg_b     uuid;
  v_dist_a    uuid;
  v_dist_b    uuid;
  v_d1        uuid;
  v_d2        uuid;
  v_d_off     uuid;
  v_d_off2    uuid;
  v_d_reg_b   uuid;
  v_d_dist_b  uuid;
  v_skp       uuid;
  v_skp2      uuid;
  v_skp_none  uuid;
  v_bad       uuid;
  v_status    public.campaign_status;
  v_history   integer;
  v_n         integer;
  v_m         integer;
  v_caught    boolean;
  v_log       public.campaign_depot_changes;
  v_user      record;
  v_dist_user record;
  v_seen_yes  boolean := false;
  v_seen_no   boolean := false;
begin
  select id into v_admin from public.users
   where role::text in ('admin', 'superadmin') and is_active order by id limit 1;
  select u.id, u.region_id, u.department_id into v_creator, v_region, v_dept
    from public.users u
    join public.departments d on d.id = u.department_id and lower(trim(d.name)) = 'sales'
   where u.role = 'user' and u.is_active and u.region_id is not null
   order by u.id limit 1;
  if v_admin is null or v_creator is null then
    raise exception 'GAGAL: butuh akun admin aktif dan akun Sales aktif untuk diuji';
  end if;
  select id into v_brand from public.brands limit 1;

  insert into public.distributors (name) values ('TES 101 A') returning id into v_dist_a;
  insert into public.distributors (name) values ('TES 101 B') returning id into v_dist_b;
  insert into public.regions (name) values ('TES 101 Region B') returning id into v_reg_b;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_region, 'Depo Satu') returning id into v_d1;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_region, 'Depo Dua') returning id into v_d2;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_region, 'Depo Tutup') returning id into v_d_off;
  insert into public.distributor_depots (distributor_id, region_id, name, is_active)
    values (v_dist_a, v_region, 'Depo Tutup Lain', false) returning id into v_d_off2;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_reg_b, 'Depo Region B') returning id into v_d_reg_b;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_b, v_region, 'Depo Distributor B') returning id into v_d_dist_b;

  -- ============================================================
  -- 1. Admin mengubah depo di setiap status; status dan approval tetap
  -- ============================================================
  for v_status in select unnest(enum_range(null::public.campaign_status)) loop
    insert into public.campaigns (name, department_id, brand_id, region_id, distributor_id, status, created_by)
      values ('TES 101 ' || v_status, v_dept, v_brand, v_region, v_dist_a, v_status, v_creator)
      returning id into v_skp;
    select count(*) into v_history from public.approval_history where campaign_id = v_skp;

    perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_admin::text, true);
    if (select auth.uid()) is distinct from v_admin then
      raise exception 'GAGAL: tidak bisa menyamar sebagai pengguna, RLS tidak teruji';
    end if;
    set local role authenticated;
    if public.change_campaign_depots(v_skp, array[v_d1, v_d2, v_d1]) is not true then
      raise exception 'GAGAL: Ubah Depo pada status % harus berhasil', v_status;
    end if;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);

    select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
    if v_n <> 2 then raise exception 'GAGAL: status %: harus ada 2 depo, ada %', v_status, v_n; end if;
    if (select status from public.campaigns where id = v_skp) is distinct from v_status then
      raise exception 'GAGAL: Ubah Depo mengubah status SKP %', v_status;
    end if;
    select count(*) into v_n from public.approval_history where campaign_id = v_skp;
    if v_n <> v_history then raise exception 'GAGAL: Ubah Depo menambah Riwayat Approval (status %)', v_status; end if;
    select count(*) into v_n from public.campaign_depot_changes where campaign_id = v_skp;
    if v_n <> 1 then raise exception 'GAGAL: status %: harus ada 1 catatan, ada %', v_status, v_n; end if;
    select * into v_log from public.campaign_depot_changes where campaign_id = v_skp;
    if v_log.actor_id is distinct from v_admin or v_log.created_at is null
       or v_log.before_names <> '{}'::text[] or v_log.after_names <> array['Depo Dua', 'Depo Satu'] then
      raise exception 'GAGAL: isi catatan salah: % → %', v_log.before_names, v_log.after_names;
    end if;
  end loop;
  raise notice 'LOLOS: admin mengubah depo di semua status dan tercatat';

  -- ============================================================
  -- 2. Tanpa perubahan, depo nonaktif, depo tidak sah, SKP tanpa distributor
  -- ============================================================
  insert into public.campaigns (name, department_id, brand_id, region_id, distributor_id, status, created_by)
    values ('TES 101 utama', v_dept, v_brand, v_region, v_dist_a, 'approved', v_creator) returning id into v_skp;
  insert into public.campaign_depots values (v_skp, v_d1), (v_skp, v_d_off);
  update public.distributor_depots set is_active = false where id = v_d_off;
  insert into public.campaigns (name, department_id, brand_id, region_id, status, created_by)
    values ('TES 101 tanpa distributor', v_dept, v_brand, v_region, 'approved', v_creator) returning id into v_skp_none;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  set local role authenticated;

  if public.change_campaign_depots(v_skp, array[v_d_off, v_d1]) is not false then
    raise exception 'GAGAL: daftar yang sama harus dilaporkan tidak berubah';
  end if;
  select count(*) into v_n from public.campaign_depot_changes where campaign_id = v_skp;
  if v_n <> 0 then raise exception 'GAGAL: tanpa perubahan tidak boleh ada catatan'; end if;

  -- semua yang gagal: depo tetap, tanpa catatan
  foreach v_bad in array array[v_d_off2, v_d_reg_b, v_d_dist_b, gen_random_uuid(), null::uuid] loop
    v_caught := false;
    begin
      perform public.change_campaign_depots(v_skp, array[v_d2, v_bad]);
    exception when check_violation or foreign_key_violation then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: depo tidak sah diterima (%)', v_bad; end if;
  end loop;
  select count(*) into v_n from public.campaign_depots
   where campaign_id = v_skp and depot_id in (v_d1, v_d_off);
  select count(*) into v_m from public.campaign_depot_changes where campaign_id = v_skp;
  if v_n <> 2 or v_m <> 0 then
    raise exception 'GAGAL: penyimpanan gagal harus membiarkan depo (%) dan catatan (%)', v_n, v_m;
  end if;

  v_caught := false;
  begin
    perform public.change_campaign_depots(v_skp_none, '{}');
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: SKP tanpa distributor harus ditolak'; end if;

  -- depo nonaktif yang terpasang bertahan; lalu dikosongkan
  perform public.change_campaign_depots(v_skp, array[v_d2, v_d_off]);
  select * into v_log from public.campaign_depot_changes where campaign_id = v_skp;
  if v_log.before_names <> array['Depo Satu', 'Depo Tutup']
     or v_log.after_names <> array['Depo Dua', 'Depo Tutup'] then
    raise exception 'GAGAL: catatan depo nonaktif salah: % → %', v_log.before_names, v_log.after_names;
  end if;
  perform public.change_campaign_depots(v_skp, '{}');
  select count(*) into v_n from public.campaign_depot_changes
   where campaign_id = v_skp and after_names = '{}'::text[] and before_names = array['Depo Dua', 'Depo Tutup'];
  if v_n <> 1 then raise exception 'GAGAL: mengosongkan depo harus tercatat'; end if;

  -- catatan tidak bisa ditulis, diubah, atau dihapus langsung, juga oleh admin
  v_caught := false;
  begin
    insert into public.campaign_depot_changes (campaign_id, actor_id, before_names, after_names)
      values (v_skp, v_admin, '{}', '{palsu}');
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: catatan tidak boleh ditulis langsung'; end if;
  v_caught := false;
  begin
    update public.campaign_depot_changes set after_names = '{palsu}' where campaign_id = v_skp;
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: catatan tidak boleh diubah langsung'; end if;
  v_caught := false;
  begin
    delete from public.campaign_depot_changes where campaign_id = v_skp;
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: catatan tidak boleh dihapus langsung'; end if;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  -- ganti nama depo tidak mengubah catatan lama
  update public.distributor_depots set name = 'Depo Dua Baru' where id = v_d2;
  select count(*) into v_n from public.campaign_depot_changes
   where campaign_id = v_skp and 'Depo Dua' = any (after_names);
  if v_n <> 1 then raise exception 'GAGAL: catatan harus menyimpan nama depo saat itu'; end if;
  raise notice 'LOLOS: tanpa perubahan, depo tidak sah, dan catatan terkunci';

  -- ============================================================
  -- 3. Non-admin ditolak; hak baca catatan mengikuti SKP
  -- ============================================================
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
    values ('TES 101 baca', v_dept, v_brand, v_dist_user.region_id, v_dist_user.distributor_id, 'approved', v_creator)
    returning id into v_skp2;
  insert into public.campaign_depot_changes (campaign_id, actor_id, before_names, after_names)
    values (v_skp2, v_admin, '{}', array['Depo A']), (v_skp2, v_admin, array['Depo A'], '{}');

  for v_user in
    (select distinct on (role) id, role::text as role from public.users where is_active order by role, id)
    union
    select v_dist_user.id, 'distributor'
    union
    select v_creator, 'user'
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_user.id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_user.id::text, true);
    set local role authenticated;

    -- Kedua SKP punya 2 catatan.
    foreach v_bad in array array[v_skp, v_skp2] loop
      select count(*) into v_n from public.campaigns where id = v_bad;
      select count(*) into v_m from public.campaign_depot_changes where campaign_id = v_bad;
      if v_m <> v_n * 2 then
        raise exception 'GAGAL: role % melihat SKP=% tetapi catatan=%', v_user.role, v_n, v_m;
      end if;
      if v_user.id = v_dist_user.id then
        v_seen_yes := v_seen_yes or v_n = 1;
        v_seen_no  := v_seen_no or v_n = 0;
      end if;
    end loop;

    if v_user.role not in ('admin', 'superadmin') then
      v_caught := false;
      begin
        perform public.change_campaign_depots(v_skp, array[v_d1]);
      exception when insufficient_privilege then v_caught := true;
      end;
      if not v_caught then raise exception 'GAGAL: role % tidak boleh memakai Ubah Depo', v_user.role; end if;
    end if;
    reset role;
    raise notice 'LOLOS: role % — hak baca catatan dan hak Ubah Depo', v_user.role;
  end loop;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if not (v_seen_yes and v_seen_no) then
    raise exception 'GAGAL: akun distributor harus melihat catatan SKP-nya sendiri saja (terlihat=%, tertolak=%)', v_seen_yes, v_seen_no;
  end if;
  select count(*) into v_n from public.campaign_depots where campaign_id = v_skp;
  if v_n <> 0 then raise exception 'GAGAL: percobaan non-admin tidak boleh mengubah depo'; end if;

  -- catatan ikut terhapus bersama SKP
  delete from public.campaigns where id = v_skp;
  select count(*) into v_n from public.campaign_depot_changes where campaign_id = v_skp;
  if v_n <> 0 then raise exception 'GAGAL: catatan harus terhapus bersama SKP'; end if;
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Isian Depo pada SKP Fase 8 (101)'; end $$;

rollback;
