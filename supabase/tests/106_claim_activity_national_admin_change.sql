-- Tes Aktivitas Klaim Fase 4 (migrasi 106). Jalankan di SQL editor Supabase
-- SETELAH migrasi 106. Semua perubahan di-rollback; gagal = exception
-- "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji: klaim turunan mewarisi aktivitas induk, turunan tidak bisa diubah
-- sendiri, "Ubah Aktivitas" oleh admin beserta catatannya, penerusan ke
-- turunan yang belum sampai Finance, kunci sejak Klaim Diajukan, dan hak akses.

begin;

do $$
begin
  if to_regprocedure('public.change_campaign_claim_activity(uuid, uuid)') is null
     or to_regclass('public.campaign_claim_activity_changes') is null then
    raise exception 'GAGAL: migrasi 106_claim_activity_national_admin_change.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  v_finance  constant public.campaign_status[] :=
    array['claim_submitted', 'claim_verified', 'ready_to_pay', 'paid', 'completed']::public.campaign_status[];
  v_admin    uuid;
  v_creator  uuid;
  v_dept     uuid;
  v_region   uuid;
  v_brand    uuid;
  v_national uuid := (select id from public.regions where lower(trim(name)) = 'national' limit 1);
  v_owner    public.users;
  v_cat      uuid;
  v_cat_none uuid;
  v_act_a    uuid;
  v_act_b    uuid;
  v_act_x    uuid;
  v_act_off  uuid;
  v_parent   uuid;
  v_parent0  uuid;
  v_k1       uuid;
  v_k2       uuid;
  v_k0       uuid;
  v_skp      uuid;
  v_draft    uuid;
  v_status   public.campaign_status;
  v_got      uuid;
  v_res      jsonb;
  v_log      public.campaign_claim_activity_changes;
  v_history  integer;
  v_n        integer;
  v_caught   boolean;
begin
  select id into v_admin from public.users
   where role::text in ('admin', 'superadmin') and is_active order by id limit 1;
  select u.id, u.department_id, u.region_id into v_creator, v_dept, v_region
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

  insert into public.claim_activities (name, sort_order) values ('TES 106 A', 991) returning id into v_act_a;
  insert into public.claim_activities (name, sort_order) values ('TES 106 B', 992) returning id into v_act_b;
  insert into public.claim_activities (name, sort_order) values ('TES 106 Lain', 993) returning id into v_act_x;
  insert into public.claim_activities (name, sort_order, is_active)
    values ('TES 106 Nonaktif', 994, false) returning id into v_act_off;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 106 Multi', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 106 Kosong', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat_none;
  insert into public.claim_activity_categories (promotion_category_id, claim_activity_id) values
    (v_cat, v_act_a), (v_cat, v_act_b), (v_cat, v_act_off);

  -- ============================================================
  -- 1. Klaim turunan mewarisi aktivitas induk
  -- ============================================================
  insert into public.campaigns (
    name, department_id, brand_id, region_id, promotion_category_id, claim_activity_id,
    status, created_by, is_national, skp_number
  ) values (
    'TES 106 induk', v_dept, v_brand, v_national, v_cat, v_act_a,
    'approved', v_creator, true, 'TES-106'
  ) returning id into v_parent;

  -- lewat Buat Klaim
  v_k1 := public.create_national_child_claim(v_parent, v_owner.id);
  select claim_activity_id into v_got from public.campaigns where id = v_k1;
  if v_got is distinct from v_act_a then
    raise exception 'GAGAL: klaim turunan dari Buat Klaim harus mewarisi aktivitas induk';
  end if;
  -- k1 sampai ke Finance
  update public.campaigns
     set status = 'claim_submitted', claim_amount = 1000,
         claim_submitted_at = now(), claim_submitted_by = v_owner.id
   where id = v_k1;

  -- disisipkan langsung dengan aktivitas lain: tetap mengikuti induk
  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, promotion_category_id, claim_activity_id,
    requested_budget, status, created_by, skp_number, parent_campaign_id, claim_owner_id, child_seq
  ) values (
    'TES 106 turunan langsung', v_dept, v_brand, v_owner.region_id, v_owner.distributor_id, v_cat, v_act_b,
    0, 'approved', v_owner.id, 'TES-106-K99', v_parent, v_owner.id, 99
  ) returning id, claim_activity_id into v_k2, v_got;
  if v_got is distinct from v_act_a then
    raise exception 'GAGAL: klaim turunan yang disisipkan langsung harus memakai aktivitas induk';
  end if;

  -- induk belum beraktivitas: turunan lahir kosong dan tidak ditolak
  insert into public.campaigns (
    name, department_id, brand_id, region_id, promotion_category_id,
    status, created_by, is_national, skp_number
  ) values (
    'TES 106 induk kosong', v_dept, v_brand, v_national, v_cat,
    'approved', v_creator, true, 'TES-106-0'
  ) returning id into v_parent0;
  v_k0 := public.create_national_child_claim(v_parent0, v_owner.id);
  select claim_activity_id into v_got from public.campaigns where id = v_k0;
  if v_k0 is null or v_got is not null then
    raise exception 'GAGAL: turunan dari induk tanpa aktivitas harus lahir tanpa aktivitas';
  end if;
  raise notice 'LOLOS: klaim turunan mewarisi aktivitas induk dari semua jalur';

  -- ============================================================
  -- 2. Aktivitas klaim turunan tidak bisa diubah sendiri
  -- ============================================================
  -- hak layanan pun tidak
  v_caught := false;
  begin
    update public.campaigns set claim_activity_id = v_act_b where id = v_k2;
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: aktivitas turunan tidak boleh berbeda dari induk (hak layanan)'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  if (select auth.uid()) is distinct from v_admin then
    raise exception 'GAGAL: tidak bisa menyamar sebagai pengguna, RLS tidak teruji';
  end if;
  set local role authenticated;

  v_caught := false;
  begin
    update public.campaigns set claim_activity_id = v_act_b where id = v_k2;
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: admin tidak boleh mengubah aktivitas turunan secara langsung'; end if;
  v_caught := false;
  begin
    perform public.change_campaign_claim_activity(v_k2, v_act_b);
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Ubah Aktivitas pada klaim turunan harus ditolak'; end if;
  raise notice 'LOLOS: aktivitas klaim turunan tidak bisa diubah sendiri';

  -- ============================================================
  -- 3. Ubah Aktivitas pada induk: turunan ikut, yang di Finance tidak
  -- ============================================================
  -- pilihan tidak sah: semuanya ditolak tanpa mengubah apa pun
  foreach v_got in array array[v_act_x, v_act_off, gen_random_uuid(), null::uuid] loop
    v_caught := false;
    begin
      perform public.change_campaign_claim_activity(v_parent, v_got);
    exception when check_violation then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: aktivitas tidak sah diterima (%)', v_got; end if;
  end loop;
  select count(*) into v_n from public.campaign_claim_activity_changes
   where campaign_id in (v_parent, v_k1, v_k2);
  if v_n <> 0 then raise exception 'GAGAL: penyimpanan gagal tidak boleh meninggalkan catatan'; end if;

  -- pilihan yang sama: tidak berubah, tidak dicatat
  v_res := public.change_campaign_claim_activity(v_parent, v_act_a);
  if v_res <> '{"changed": false, "children_changed": 0, "children_skipped": 0}'::jsonb then
    raise exception 'GAGAL: pilihan yang sama harus dilaporkan tidak berubah (dapat %)', v_res;
  end if;
  select count(*) into v_n from public.campaign_claim_activity_changes
   where campaign_id in (v_parent, v_k1, v_k2);
  if v_n <> 0 then raise exception 'GAGAL: pilihan yang sama tidak boleh menambah riwayat'; end if;

  v_res := public.change_campaign_claim_activity(v_parent, v_act_b);
  if v_res <> '{"changed": true, "children_changed": 1, "children_skipped": 1}'::jsonb then
    raise exception 'GAGAL: hasil Ubah Aktivitas induk salah (dapat %)', v_res;
  end if;
  if (select claim_activity_id from public.campaigns where id = v_parent) is distinct from v_act_b
     or (select claim_activity_id from public.campaigns where id = v_k2) is distinct from v_act_b then
    raise exception 'GAGAL: induk dan turunan yang belum sampai Finance harus berganti aktivitas';
  end if;
  if (select claim_activity_id from public.campaigns where id = v_k1) is distinct from v_act_a then
    raise exception 'GAGAL: turunan yang sudah sampai Finance tidak boleh berubah';
  end if;
  if (select status from public.campaigns where id = v_parent) <> 'approved'
     or (select status from public.campaigns where id = v_k2) <> 'approved'
     or (select status from public.campaigns where id = v_k1) <> 'claim_submitted' then
    raise exception 'GAGAL: Ubah Aktivitas tidak boleh mengubah status';
  end if;

  select count(*) into v_n from public.campaign_claim_activity_changes where campaign_id = v_k1;
  if v_n <> 0 then raise exception 'GAGAL: turunan yang tidak berubah tidak boleh punya catatan'; end if;
  foreach v_skp in array array[v_parent, v_k2] loop
    select count(*) into v_n from public.campaign_claim_activity_changes where campaign_id = v_skp;
    if v_n <> 1 then raise exception 'GAGAL: harus ada 1 catatan per SKP yang berubah, ada %', v_n; end if;
    select * into v_log from public.campaign_claim_activity_changes where campaign_id = v_skp;
    if v_log.actor_id is distinct from v_admin or v_log.created_at is null
       or v_log.before_name is distinct from 'TES 106 A' or v_log.after_name <> 'TES 106 B' then
      raise exception 'GAGAL: isi catatan salah: % → %', v_log.before_name, v_log.after_name;
    end if;
  end loop;

  -- diulang: tidak ada yang berubah, yang di Finance tetap dilaporkan
  v_res := public.change_campaign_claim_activity(v_parent, v_act_b);
  if v_res <> '{"changed": false, "children_changed": 0, "children_skipped": 1}'::jsonb then
    raise exception 'GAGAL: pengulangan harus tanpa perubahan (dapat %)', v_res;
  end if;
  select count(*) into v_n from public.campaign_claim_activity_changes
   where campaign_id in (v_parent, v_k1, v_k2);
  if v_n <> 2 then raise exception 'GAGAL: pengulangan tidak boleh menambah riwayat'; end if;

  -- catatan tidak bisa ditulis, diubah, atau dihapus langsung, juga oleh admin
  v_caught := false;
  begin
    insert into public.campaign_claim_activity_changes (campaign_id, actor_id, before_name, after_name)
      values (v_parent, v_admin, null, 'palsu');
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: catatan tidak boleh ditulis langsung'; end if;
  v_caught := false;
  begin
    update public.campaign_claim_activity_changes set after_name = 'palsu' where campaign_id = v_parent;
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: catatan tidak boleh diubah langsung'; end if;
  v_caught := false;
  begin
    delete from public.campaign_claim_activity_changes where campaign_id = v_parent;
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: catatan tidak boleh dihapus langsung'; end if;

  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  -- k1 kembali dari Finance: menyimpan pilihan yang sama di induk menyamakannya
  update public.campaigns set status = 'ongoing' where id = v_k1;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  set local role authenticated;
  v_res := public.change_campaign_claim_activity(v_parent, v_act_b);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if v_res <> '{"changed": false, "children_changed": 1, "children_skipped": 0}'::jsonb then
    raise exception 'GAGAL: turunan yang kembali dari Finance harus disamakan (dapat %)', v_res;
  end if;
  select count(*) into v_n from public.campaign_claim_activity_changes
   where campaign_id = v_k1 and before_name = 'TES 106 A' and after_name = 'TES 106 B';
  if v_n <> 1 or (select claim_activity_id from public.campaigns where id = v_k1) is distinct from v_act_b then
    raise exception 'GAGAL: turunan yang disamakan harus berganti aktivitas dan tercatat';
  end if;

  -- ganti nama aktivitas tidak mengubah catatan lama
  update public.claim_activities set name = 'TES 106 B Baru' where id = v_act_b;
  select count(*) into v_n from public.campaign_claim_activity_changes
   where campaign_id = v_parent and after_name = 'TES 106 B';
  if v_n <> 1 then raise exception 'GAGAL: catatan harus menyimpan nama aktivitas saat itu'; end if;
  raise notice 'LOLOS: Ubah Aktivitas induk diteruskan ke turunan dan tercatat';

  -- ============================================================
  -- 4. SKP biasa: boleh sebelum Finance, ditolak sejak Klaim Diajukan
  -- ============================================================
  for v_status in select unnest(enum_range(null::public.campaign_status)) loop
    insert into public.campaigns (
      name, department_id, brand_id, region_id, distributor_id,
      promotion_category_id, claim_activity_id, status, created_by
    ) values (
      'TES 106 ' || v_status, v_dept, v_brand, v_owner.region_id, v_owner.distributor_id,
      v_cat, v_act_a, v_status, v_creator
    ) returning id into v_skp;
    select count(*) into v_history from public.approval_history where campaign_id = v_skp;

    perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_admin::text, true);
    set local role authenticated;

    if v_status = any (v_finance) then
      v_caught := false;
      begin
        perform public.change_campaign_claim_activity(v_skp, v_act_b);
      exception when check_violation then v_caught := true;
      end;
      if not v_caught then raise exception 'GAGAL: Ubah Aktivitas pada status % harus ditolak', v_status; end if;
      v_caught := false;
      begin
        update public.campaigns set claim_activity_id = v_act_b where id = v_skp;
      exception when check_violation then v_caught := true;
      end;
      if not v_caught then raise exception 'GAGAL: perubahan langsung pada status % harus ditolak', v_status; end if;
    else
      v_res := public.change_campaign_claim_activity(v_skp, v_act_b);
      if v_res <> '{"changed": true, "children_changed": 0, "children_skipped": 0}'::jsonb then
        raise exception 'GAGAL: Ubah Aktivitas pada status % harus berhasil (dapat %)', v_status, v_res;
      end if;
    end if;

    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);

    select claim_activity_id into v_got from public.campaigns where id = v_skp;
    select count(*) into v_n from public.campaign_claim_activity_changes where campaign_id = v_skp;
    if v_status = any (v_finance) then
      if v_got is distinct from v_act_a or v_n <> 0 then
        raise exception 'GAGAL: status %: aktivitas dan riwayat harus tetap', v_status;
      end if;
    elsif v_got is distinct from v_act_b or v_n <> 1 then
      raise exception 'GAGAL: status %: aktivitas harus berganti dan tercatat sekali', v_status;
    end if;
    if (select status from public.campaigns where id = v_skp) is distinct from v_status then
      raise exception 'GAGAL: Ubah Aktivitas mengubah status SKP %', v_status;
    end if;
    select count(*) into v_n from public.approval_history where campaign_id = v_skp;
    if v_n <> v_history then
      raise exception 'GAGAL: Ubah Aktivitas menambah Riwayat Approval (status %)', v_status;
    end if;
  end loop;
  raise notice 'LOLOS: Ubah Aktivitas berlaku sebelum Finance dan ditolak sejak Klaim Diajukan';

  -- ============================================================
  -- 5. Hak akses
  -- ============================================================
  insert into public.campaigns (
    name, department_id, brand_id, region_id, promotion_category_id, claim_activity_id, status, created_by
  ) values (
    'TES 106 draft', v_dept, v_brand, v_region, v_cat, v_act_a, 'draft', v_creator
  ) returning id into v_draft;
  insert into public.campaigns (
    name, department_id, brand_id, region_id, promotion_category_id, status, created_by
  ) values (
    'TES 106 tanpa pilihan', v_dept, v_brand, v_region, v_cat_none, 'approved', v_creator
  ) returning id into v_skp;

  -- selain admin: ditolak, juga pada SKP miliknya sendiri
  foreach v_got in array array[v_creator, v_owner.id] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_got, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_got::text, true);
    set local role authenticated;
    v_caught := false;
    begin
      perform public.change_campaign_claim_activity(v_draft, v_act_b);
    exception when insufficient_privilege then v_caught := true;
    end;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    if not v_caught then raise exception 'GAGAL: selain admin tidak boleh memakai Ubah Aktivitas (%)', v_got; end if;
  end loop;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  set local role authenticated;
  -- kategori tanpa aktivitas: tidak ada yang bisa dipilih
  v_caught := false;
  begin
    perform public.change_campaign_claim_activity(v_skp, v_act_a);
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: SKP berkategori tanpa aktivitas tidak boleh diberi aktivitas'; end if;
  -- SKP tidak ada
  v_caught := false;
  begin
    perform public.change_campaign_claim_activity(gen_random_uuid(), v_act_a);
  exception when no_data_found then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: SKP yang tidak ada harus ditolak'; end if;

  perform public.change_campaign_claim_activity(v_draft, v_act_b);
  select count(*) into v_n from public.campaign_claim_activity_changes where campaign_id = v_draft;
  if v_n <> 1 then raise exception 'GAGAL: admin harus bisa membaca catatan SKP'; end if;
  reset role;

  -- riwayat mengikuti hak baca SKP: distributor tidak melihat SKP draft
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner.id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_owner.id::text, true);
  set local role authenticated;
  select count(*) into v_n from public.campaigns where id = v_draft;
  if v_n <> 0 then
    reset role;
    raise exception 'GAGAL: akun distributor seharusnya tidak melihat SKP draft, hak baca riwayat tidak teruji';
  end if;
  select count(*) into v_n from public.campaign_claim_activity_changes where campaign_id = v_draft;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if v_n <> 0 then raise exception 'GAGAL: riwayat terlihat oleh akun yang tidak bisa melihat SKP-nya'; end if;

  -- pemilik klaim turunan melihat riwayat klaimnya
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner.id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_owner.id::text, true);
  set local role authenticated;
  select count(*) into v_n from public.campaign_claim_activity_changes where campaign_id = v_k2;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if v_n <> 1 then raise exception 'GAGAL: pemilik klaim turunan harus bisa membaca riwayat klaimnya'; end if;
  raise notice 'LOLOS: hak akses Ubah Aktivitas dan riwayatnya';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Aktivitas Klaim Fase 4 (106)'; end $$;

rollback;
