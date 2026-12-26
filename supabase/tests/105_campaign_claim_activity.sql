-- Tes Aktivitas Klaim Fase 3 (migrasi 105). Jalankan di SQL editor Supabase
-- SETELAH migrasi 105. Semua perubahan di-rollback; gagal = exception
-- "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji: penandaan SKP lama, form SKP (draft boleh kosong, pengajuan tidak),
-- aktivitas harus cocok dengan kategori, ganti kategori, isi otomatis lewat
-- jalur tanpa form, kunci setelah diajukan, dan approval SKP yang aktivitasnya
-- masih kosong.

begin;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'campaigns' and column_name = 'claim_activity_id'
  ) then
    raise exception 'GAGAL: migrasi 105_campaign_claim_activity.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  v_creator  uuid;
  v_region   uuid;
  v_dept     uuid;
  v_brand    uuid;
  v_admin    uuid;
  v_approver uuid;
  v_cat_multi  uuid;
  v_cat_single uuid;
  v_cat_none   uuid;
  v_cat_late   uuid;
  v_act_a    uuid;
  v_act_b    uuid;
  v_act_s    uuid;
  v_act_off  uuid;
  v_skp      uuid;
  v_fields   jsonb;
  v_got      uuid;
  v_status   text;
  v_budget   numeric;
  v_caught   boolean;
  v_n        integer;
begin
  -- ============================================================
  -- 1. SKP lama berkategori aktivitas tunggal sudah tertanda
  -- ============================================================
  select count(*) into v_n from public.campaigns c
   where c.claim_activity_id is null
     and (select count(*) from public.claim_activity_categories l
            join public.claim_activities a on a.id = l.claim_activity_id and a.is_active
           where l.promotion_category_id = c.promotion_category_id) = 1;
  if v_n <> 0 then
    raise exception 'GAGAL: % SKP berkategori aktivitas tunggal belum tertanda', v_n;
  end if;
  select count(*) into v_n from public.campaigns c
   where c.claim_activity_id is not null
     and not exists (
       select 1 from public.claim_activity_categories l
        where l.promotion_category_id = c.promotion_category_id
          and l.claim_activity_id = c.claim_activity_id);
  if v_n <> 0 then
    raise exception 'GAGAL: % SKP beraktivitas di luar pilihan kategorinya', v_n;
  end if;
  raise notice 'LOLOS: SKP lama berkategori aktivitas tunggal tertanda';

  -- ============================================================
  -- Data uji: kategori dengan dua, satu, dan tanpa aktivitas
  -- ============================================================
  select u.id, u.region_id, u.department_id into v_creator, v_region, v_dept
    from public.users u
   where u.role = 'user' and u.is_active and u.region_id is not null and u.department_id is not null
   order by u.id limit 1;
  select id into v_admin from public.users
   where role::text in ('admin', 'superadmin') and is_active order by id limit 1;
  select id into v_approver from public.users
   where role::text in ('manager', 'finance') and is_active order by id limit 1;
  if v_creator is null or v_admin is null or v_approver is null then
    raise exception 'GAGAL: butuh akun user (ber-region dan berdepartemen), admin, dan manager/finance aktif untuk diuji';
  end if;
  select id into v_brand from public.brands limit 1;

  insert into public.claim_activities (name, sort_order) values ('TES 105 A', 991) returning id into v_act_a;
  insert into public.claim_activities (name, sort_order) values ('TES 105 B', 992) returning id into v_act_b;
  insert into public.claim_activities (name, sort_order) values ('TES 105 Tunggal', 993) returning id into v_act_s;
  insert into public.claim_activities (name, sort_order, is_active)
    values ('TES 105 Nonaktif', 994, false) returning id into v_act_off;

  insert into public.promotion_categories (name, type, account_code)
    select 'TES 105 Multi', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat_multi;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 105 Tunggal', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat_single;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 105 Kosong', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat_none;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 105 Menyusul', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat_late;

  insert into public.claim_activity_categories (promotion_category_id, claim_activity_id) values
    (v_cat_multi, v_act_a), (v_cat_multi, v_act_b), (v_cat_multi, v_act_off),
    -- aktivitas nonaktif tidak dihitung: kategori ini tetap beraktivitas tunggal
    (v_cat_single, v_act_s), (v_cat_single, v_act_off);

  v_fields := jsonb_build_object(
    'name', 'TES 105 SKP', 'department_id', v_dept, 'brand_id', v_brand, 'region_id', v_region,
    'promotion_category_id', v_cat_multi, 'mechanism', 'tes', 'avg_sales_3months', 0,
    'requested_budget', 50000, 'sales_projection', 0,
    'start_date', '2026-12-01', 'end_date', '2026-12-31', 'status', 'draft'
  );

  -- ============================================================
  -- 2. Form SKP oleh pembuat
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_creator, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_creator::text, true);
  if (select auth.uid()) is distinct from v_creator then
    raise exception 'GAGAL: tidak bisa menyamar sebagai pengguna, RLS tidak teruji';
  end if;
  set local role authenticated;

  -- draft boleh tanpa aktivitas
  v_skp := public.save_campaign_form(null, v_fields, null);
  select claim_activity_id into v_got from public.campaigns where id = v_skp;
  if v_skp is null or v_got is not null then
    raise exception 'GAGAL: draft berkategori banyak aktivitas harus tersimpan tanpa aktivitas';
  end if;

  -- pengajuan tanpa aktivitas ditolak, SKP tetap draft
  v_caught := false;
  begin
    perform public.save_campaign_form(v_skp, v_fields || '{"status":"submitted"}', null);
  exception when check_violation then v_caught := true;
  end;
  select status::text into v_status from public.campaigns where id = v_skp;
  if not v_caught or v_status <> 'draft' then
    raise exception 'GAGAL: pengajuan tanpa Aktivitas Klaim harus ditolak dan SKP tetap draft';
  end if;

  -- aktivitas di luar pilihan kategori, nonaktif, atau tidak ada: ditolak
  foreach v_got in array array[v_act_s, v_act_off] loop
    v_caught := false;
    begin
      perform public.save_campaign_form(v_skp, v_fields || jsonb_build_object('claim_activity_id', v_got), null);
    exception when check_violation then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: aktivitas yang bukan pilihan kategori diterima (%)', v_got; end if;
  end loop;
  v_caught := false;
  begin
    perform public.save_campaign_form(null, v_fields || jsonb_build_object('claim_activity_id', v_act_s), null);
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: SKP baru dengan aktivitas yang tidak cocok diterima'; end if;

  -- pilihan tersimpan, dan form yang tidak mengirim aktivitas tidak mengubahnya
  perform public.save_campaign_form(v_skp, v_fields || jsonb_build_object('claim_activity_id', v_act_a), null);
  perform public.save_campaign_form(v_skp, v_fields || '{"objective":"ubah lain"}', null);
  select claim_activity_id into v_got from public.campaigns where id = v_skp;
  if v_got is distinct from v_act_a then raise exception 'GAGAL: aktivitas terpilih harus tersimpan'; end if;

  -- boleh dikosongkan lagi selama draft
  perform public.save_campaign_form(v_skp, v_fields || '{"claim_activity_id":null}', null);
  select claim_activity_id into v_got from public.campaigns where id = v_skp;
  if v_got is not null then raise exception 'GAGAL: aktivitas draft harus bisa dikosongkan'; end if;
  perform public.save_campaign_form(v_skp, v_fields || jsonb_build_object('claim_activity_id', v_act_a), null);

  -- ganti kategori: yang tidak cocok dikosongkan / diisi otomatis
  perform public.save_campaign_form(v_skp, v_fields || jsonb_build_object('promotion_category_id', v_cat_single), null);
  select claim_activity_id into v_got from public.campaigns where id = v_skp;
  if v_got is distinct from v_act_s then
    raise exception 'GAGAL: pindah ke kategori beraktivitas tunggal harus mengisi aktivitasnya';
  end if;
  perform public.save_campaign_form(v_skp, v_fields, null);
  select claim_activity_id into v_got from public.campaigns where id = v_skp;
  if v_got is not null then
    raise exception 'GAGAL: pindah ke kategori lain harus mengosongkan aktivitas yang tidak cocok';
  end if;
  perform public.save_campaign_form(v_skp, v_fields || jsonb_build_object('promotion_category_id', v_cat_single), null);
  perform public.save_campaign_form(v_skp, v_fields || jsonb_build_object('promotion_category_id', v_cat_none), null);
  select claim_activity_id into v_got from public.campaigns where id = v_skp;
  if v_got is not null then
    raise exception 'GAGAL: kategori tanpa aktivitas harus mengosongkan aktivitas';
  end if;
  -- kategori dan aktivitas diganti sekaligus menjadi pasangan yang tidak cocok
  v_caught := false;
  begin
    perform public.save_campaign_form(
      v_skp, v_fields || jsonb_build_object('promotion_category_id', v_cat_single, 'claim_activity_id', v_act_a), null);
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: pasangan kategori–aktivitas yang tidak cocok diterima'; end if;
  raise notice 'LOLOS: draft, pilihan aktivitas, dan ganti kategori';

  -- kategori tanpa aktivitas dan beraktivitas tunggal diajukan tanpa memilih
  v_got := public.save_campaign_form(null, v_fields || jsonb_build_object('name', 'TES 105 kosong', 'promotion_category_id', v_cat_none), null);
  perform public.save_campaign_form(v_got, v_fields || jsonb_build_object('name', 'TES 105 kosong', 'promotion_category_id', v_cat_none, 'status', 'submitted'), null);
  v_got := public.save_campaign_form(null, v_fields || jsonb_build_object('name', 'TES 105 tunggal', 'promotion_category_id', v_cat_single), null);
  perform public.save_campaign_form(v_got, v_fields || jsonb_build_object('name', 'TES 105 tunggal', 'promotion_category_id', v_cat_single, 'status', 'submitted'), null);
  select count(*) into v_n from public.campaigns
   where name in ('TES 105 kosong', 'TES 105 tunggal') and status = 'submitted'
     and claim_activity_id is not distinct from (case when name = 'TES 105 tunggal' then v_act_s end);
  if v_n <> 2 then
    raise exception 'GAGAL: kategori tanpa / beraktivitas tunggal harus bisa diajukan tanpa memilih';
  end if;

  -- diajukan dengan aktivitas terpilih
  perform public.save_campaign_form(
    v_skp, v_fields || jsonb_build_object('claim_activity_id', v_act_b, 'status', 'submitted'), null);
  select status::text, claim_activity_id into v_status, v_got from public.campaigns where id = v_skp;
  if v_status <> 'submitted' or v_got is distinct from v_act_b then
    raise exception 'GAGAL: SKP dengan aktivitas terpilih harus bisa diajukan';
  end if;
  raise notice 'LOLOS: pengajuan';

  -- ============================================================
  -- 3. Setelah diajukan: hanya admin yang mengubah aktivitas
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_approver, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_approver::text, true);
  v_caught := false;
  begin
    update public.campaigns set claim_activity_id = v_act_a where id = v_skp;
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then
    raise exception 'GAGAL: manager/finance tidak boleh mengubah aktivitas SKP yang sudah diajukan';
  end if;
  -- perubahan lain (alur approval) tetap jalan
  update public.campaigns set objective = 'catatan approver' where id = v_skp;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'GAGAL: perubahan lain oleh approver harus tetap bisa'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  update public.campaigns set claim_activity_id = v_act_a where id = v_skp;
  select claim_activity_id into v_got from public.campaigns where id = v_skp;
  if v_got is distinct from v_act_a then raise exception 'GAGAL: admin harus bisa mengubah aktivitas'; end if;
  v_caught := false;
  begin
    update public.campaigns set claim_activity_id = v_act_s where id = v_skp;
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: admin pun tidak boleh memasang aktivitas di luar kategori'; end if;

  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  raise notice 'LOLOS: aktivitas terkunci setelah diajukan';

  -- ============================================================
  -- 4. Jalur tanpa form (skrip impor)
  -- ============================================================
  insert into public.campaigns (name, department_id, brand_id, region_id, promotion_category_id, status, created_by)
    values ('TES 105 impor tunggal', v_dept, v_brand, v_region, v_cat_single, 'approved', v_creator)
    returning id, claim_activity_id into v_skp, v_got;
  if v_got is distinct from v_act_s then
    raise exception 'GAGAL: SKP impor berkategori aktivitas tunggal harus terisi otomatis';
  end if;
  select status::text, requested_budget into v_status, v_budget from public.campaigns where id = v_skp;

  -- kategori diganti langsung: dikosongkan, lalu terisi lagi
  update public.campaigns set promotion_category_id = v_cat_multi where id = v_skp;
  select claim_activity_id into v_got from public.campaigns where id = v_skp;
  if v_got is not null then raise exception 'GAGAL: ganti kategori langsung harus mengosongkan aktivitas'; end if;
  update public.campaigns set promotion_category_id = v_cat_single where id = v_skp;
  select claim_activity_id into v_got from public.campaigns where id = v_skp;
  if v_got is distinct from v_act_s then raise exception 'GAGAL: kembali ke kategori tunggal harus terisi lagi'; end if;
  if (select (status::text, requested_budget) is distinct from (v_status, v_budget)
        from public.campaigns where id = v_skp) then
    raise exception 'GAGAL: penandaan tidak boleh mengubah status atau budget';
  end if;

  insert into public.campaigns (name, department_id, brand_id, region_id, promotion_category_id, status, created_by)
    values ('TES 105 impor multi', v_dept, v_brand, v_region, v_cat_multi, 'approved', v_creator)
    returning claim_activity_id into v_got;
  if v_got is not null then
    raise exception 'GAGAL: SKP impor berkategori banyak aktivitas harus masuk tanpa aktivitas';
  end if;

  v_caught := false;
  begin
    insert into public.campaigns (name, department_id, brand_id, region_id, promotion_category_id, claim_activity_id, status, created_by)
      values ('TES 105 impor salah', v_dept, v_brand, v_region, v_cat_multi, v_act_s, 'approved', v_creator);
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: SKP impor dengan aktivitas yang tidak cocok diterima'; end if;
  raise notice 'LOLOS: jalur tanpa form';

  -- ============================================================
  -- 5. SKP dalam approval yang aktivitasnya kosong tetap bisa diproses
  -- ============================================================
  -- Diajukan saat kategorinya belum punya aktivitas, lalu kategori itu
  -- mendapat dua aktivitas (= SKP lama sebelum penandaan Fase 5).
  insert into public.campaigns (name, department_id, brand_id, region_id, promotion_category_id, status, created_by)
    values ('TES 105 approval', v_dept, v_brand, v_region, v_cat_late, 'submitted', v_creator)
    returning id into v_skp;
  insert into public.claim_activity_categories (promotion_category_id, claim_activity_id) values
    (v_cat_late, v_act_a), (v_cat_late, v_act_b);

  update public.campaigns set status = 'rejected' where id = v_skp;
  update public.campaigns set status = 'draft' where id = v_skp;
  select status::text, claim_activity_id into v_status, v_got from public.campaigns where id = v_skp;
  if v_status <> 'draft' or v_got is not null then
    raise exception 'GAGAL: SKP tanpa aktivitas harus tetap bisa ditolak';
  end if;
  -- ...tetapi pengajuan ulangnya wajib memilih
  v_caught := false;
  begin
    update public.campaigns set status = 'submitted' where id = v_skp;
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: pengajuan ulang tanpa aktivitas harus ditolak'; end if;

  insert into public.campaigns (name, department_id, brand_id, region_id, promotion_category_id, status, created_by)
    values ('TES 105 approval 2', v_dept, v_brand, v_region, v_cat_none, 'submitted', v_creator)
    returning id into v_skp;
  insert into public.claim_activity_categories (promotion_category_id, claim_activity_id) values
    (v_cat_none, v_act_a), (v_cat_none, v_act_b);
  update public.campaigns set status = 'approved' where id = v_skp;
  select status::text, claim_activity_id into v_status, v_got from public.campaigns where id = v_skp;
  if v_status <> 'approved' or v_got is not null then
    raise exception 'GAGAL: SKP tanpa aktivitas harus tetap bisa disetujui';
  end if;
  raise notice 'LOLOS: approval SKP yang aktivitasnya masih kosong';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Aktivitas Klaim Fase 3 (105)'; end $$;

rollback;
