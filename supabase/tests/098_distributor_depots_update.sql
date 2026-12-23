-- Tes Isian Depo pada SKP Fase 2 (migrasi 098). Jalankan di SQL editor
-- Supabase SETELAH migrasi 098. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji: distributor/region depo terkunci dari jalur mana pun, aturan nama
-- saat ganti nama, dan RLS ubah (hanya admin/superadmin, tetap tanpa hapus).

begin;

do $$
begin
  if to_regprocedure('public.lock_distributor_depot_owner()') is null then
    raise exception 'GAGAL: migrasi 098_distributor_depots_update.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  v_admin   record;
  v_dist_a  uuid;
  v_dist_b  uuid;
  v_reg_a   uuid;
  v_reg_b   uuid;
  v_bandung uuid;
  v_bogor   uuid;
  v_user    record;
  v_caught  boolean;
  v_n       integer;
  v_admins  integer := 0;
begin
  insert into public.distributors (name) values ('TES 098 A') returning id into v_dist_a;
  insert into public.distributors (name) values ('TES 098 B') returning id into v_dist_b;
  insert into public.regions (name) values ('TES 098 Region A') returning id into v_reg_a;
  insert into public.regions (name) values ('TES 098 Region B') returning id into v_reg_b;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_reg_a, 'Depo Bandung') returning id into v_bandung;
  insert into public.distributor_depots (distributor_id, region_id, name)
    values (v_dist_a, v_reg_a, 'Depo Bogor') returning id into v_bogor;

  -- 1. distributor dan region terkunci, bahkan tanpa RLS (pemilik tabel)
  v_caught := false;
  begin
    update public.distributor_depots set distributor_id = v_dist_b where id = v_bandung;
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: distributor depo tidak boleh bisa diubah'; end if;

  v_caught := false;
  begin
    update public.distributor_depots set region_id = v_reg_b where id = v_bandung;
  exception when check_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: region depo tidak boleh bisa diubah'; end if;

  raise notice 'LOLOS: distributor dan region depo terkunci';

  -- 2. RLS: satu akun aktif dari tiap role non-admin tidak bisa mengubah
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

    update public.distributor_depots set name = 'Diubah' where id = v_bandung;
    get diagnostics v_n = row_count;
    if v_n <> 0 then raise exception 'GAGAL: role % tidak boleh mengganti nama depo', v_user.role; end if;

    update public.distributor_depots set is_active = false where id = v_bandung;
    get diagnostics v_n = row_count;
    if v_n <> 0 then raise exception 'GAGAL: role % tidak boleh menonaktifkan depo', v_user.role; end if;

    reset role;
    raise notice 'LOLOS: role % tidak bisa mengubah depo', v_user.role;
  end loop;

  -- 3. satu akun aktif dari tiap role admin/superadmin
  for v_admin in
    select distinct on (role) id, role from public.users
     where is_active and role in ('admin', 'superadmin') order by role, id
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_admin.id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_admin.id::text, true);
    set local role authenticated;

    update public.distributor_depots set name = 'Depo Bandung Kota' where id = v_bandung;
    get diagnostics v_n = row_count;
    if v_n <> 1 then raise exception 'GAGAL: % harus bisa mengganti nama depo', v_admin.role; end if;

    -- memperbaiki huruf besar/kecil nama sendiri bukan nama ganda
    update public.distributor_depots set name = 'DEPO Bandung Kota' where id = v_bandung;

    v_caught := false;
    begin
      update public.distributor_depots set name = '  depo BOGOR ' where id = v_bandung;
    exception when unique_violation then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: ganti nama menjadi nama ganda harus ditolak'; end if;

    v_caught := false;
    begin
      update public.distributor_depots set name = '   ' where id = v_bandung;
    exception when check_violation then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: ganti nama menjadi kosong harus ditolak'; end if;

    -- nama depo nonaktif tetap terpakai
    update public.distributor_depots set is_active = false where id = v_bogor;
    get diagnostics v_n = row_count;
    if v_n <> 1 then raise exception 'GAGAL: % harus bisa menonaktifkan depo', v_admin.role; end if;
    v_caught := false;
    begin
      update public.distributor_depots set name = 'Depo Bogor' where id = v_bandung;
    exception when unique_violation then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: nama depo nonaktif tidak boleh dipakai ulang'; end if;

    update public.distributor_depots set is_active = true where id = v_bogor;
    get diagnostics v_n = row_count;
    if v_n <> 1 then raise exception 'GAGAL: % harus bisa mengaktifkan kembali depo', v_admin.role; end if;

    v_caught := false;
    begin
      update public.distributor_depots set region_id = v_reg_b where id = v_bandung;
    exception when check_violation then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: % tidak boleh mengubah region depo', v_admin.role; end if;

    v_n := 0;
    begin
      delete from public.distributor_depots where id = v_bandung;
      get diagnostics v_n = row_count;
    exception when insufficient_privilege then v_n := 0;
    end;
    if v_n <> 0 then raise exception 'GAGAL: depo tidak boleh bisa dihapus dari aplikasi'; end if;

    reset role;
    v_admins := v_admins + 1;
    raise notice 'LOLOS: % bisa ganti nama dan nonaktif/aktif, tidak bisa hapus', v_admin.role;
  end loop;
  if v_admins = 0 then
    raise exception 'GAGAL: tidak ada admin aktif untuk diuji';
  end if;
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Isian Depo pada SKP Fase 2 (098)'; end $$;

rollback;
