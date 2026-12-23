-- Tes Isian Depo pada SKP Fase 1 (migrasi 097). Jalankan di SQL editor
-- Supabase SETELAH migrasi 097. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji: nama unik per distributor + region, nama kosong, dan RLS (baca
-- semua terautentikasi, tambah hanya admin/superadmin, tanpa hapus).

begin;

do $$
begin
  if to_regclass('public.distributor_depots') is null then
    raise exception 'GAGAL: migrasi 097_distributor_depots.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  v_admin  uuid := (select id from public.users where role in ('admin', 'superadmin') and is_active limit 1);
  v_dist_a uuid;
  v_dist_b uuid;
  v_reg_a  uuid;
  v_reg_b  uuid;
  v_user   record;
  v_caught boolean;
  v_n      integer;
begin
  if v_admin is null then
    raise exception 'GAGAL: tidak ada admin aktif untuk diuji';
  end if;

  insert into public.distributors (name) values ('TES 097 A') returning id into v_dist_a;
  insert into public.distributors (name) values ('TES 097 B') returning id into v_dist_b;
  insert into public.regions (name) values ('TES 097 Region A') returning id into v_reg_a;
  insert into public.regions (name) values ('TES 097 Region B') returning id into v_reg_b;

  -- 1. nama unik per distributor + region, tanpa beda huruf dan spasi tepi
  insert into public.distributor_depots (distributor_id, region_id, name) values (v_dist_a, v_reg_a, 'Depo Bandung');
  v_caught := false;
  begin
    insert into public.distributor_depots (distributor_id, region_id, name) values (v_dist_a, v_reg_a, '  DEPO bandung ');
  exception when unique_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: nama depo ganda harus ditolak'; end if;

  -- 2. nama sama di region lain / distributor lain diterima
  insert into public.distributor_depots (distributor_id, region_id, name) values (v_dist_a, v_reg_b, 'Depo Bandung');
  insert into public.distributor_depots (distributor_id, region_id, name) values (v_dist_b, v_reg_a, 'Depo Bandung');

  -- 3. nama kosong ditolak
  v_caught := false;
  begin
    insert into public.distributor_depots (distributor_id, region_id, name) values (v_dist_a, v_reg_a, '   ');
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: nama depo kosong harus ditolak'; end if;

  raise notice 'LOLOS: nama unik dan nama kosong';

  -- 4. RLS: satu akun aktif dari tiap role non-admin bisa membaca, tidak bisa menulis
  for v_user in
    select distinct on (role) id, role from public.users
     where is_active and role not in ('admin', 'superadmin') order by role, id
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_user.id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_user.id::text, true);
    if (select auth.uid()) is distinct from v_user.id then
      raise exception 'GAGAL: tidak bisa menyamar sebagai pengguna, RLS tidak teruji';
    end if;
    set local role authenticated;

    select count(*) into v_n from public.distributor_depots where distributor_id = v_dist_a;
    if v_n <> 2 then raise exception 'GAGAL: role % harus bisa membaca depo (terbaca %)', v_user.role, v_n; end if;

    v_caught := false;
    begin
      insert into public.distributor_depots (distributor_id, region_id, name) values (v_dist_b, v_reg_b, 'Depo Terlarang');
    exception when insufficient_privilege then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: role % tidak boleh menambah depo', v_user.role; end if;

    v_n := 0;
    begin
      update public.distributor_depots set name = 'Diubah' where distributor_id = v_dist_a;
      get diagnostics v_n = row_count;
    exception when insufficient_privilege then v_n := 0;
    end;
    if v_n <> 0 then raise exception 'GAGAL: role % tidak boleh mengubah depo', v_user.role; end if;

    reset role;
    raise notice 'LOLOS: role % hanya bisa membaca', v_user.role;
  end loop;

  -- 5. RLS: admin bisa menambah, tidak bisa menghapus
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  set local role authenticated;

  insert into public.distributor_depots (distributor_id, region_id, name) values (v_dist_b, v_reg_b, 'Depo Admin');

  v_n := 0;
  begin
    delete from public.distributor_depots where distributor_id = v_dist_b;
    get diagnostics v_n = row_count;
  exception when insufficient_privilege then v_n := 0;
  end;
  if v_n <> 0 then raise exception 'GAGAL: depo tidak boleh bisa dihapus dari aplikasi'; end if;

  reset role;
  raise notice 'LOLOS: admin bisa menambah, tidak bisa menghapus';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Isian Depo pada SKP Fase 1 (097)'; end $$;

rollback;
