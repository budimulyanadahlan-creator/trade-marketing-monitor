-- Tes migrasi 087 — notifikasi tersimpan.
-- Jalankan di SQL editor Supabase SETELAH migrasi 087. Semua perubahan
-- di-rollback; gagal = exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Dua akun aktif nyata (A = pemilik, B = orang lain). Notifikasi untuk A
-- dibuat sebagai pemilik sesi (setara service-role), lalu diuji lewat B dan A.

begin;

do $$
begin
  if to_regclass('public.notifications') is null then
    raise exception 'GAGAL: migrasi 087_notifications.sql belum dijalankan';
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications'
  ) then
    raise exception 'GAGAL: notifications belum masuk publikasi supabase_realtime';
  end if;
end
$$;

do $$
declare
  v_a      uuid;
  v_b      uuid;
  v_notif  uuid;
  v_n      integer;
  v_caught boolean;
begin
  select id into v_a from public.users where is_active order by created_at limit 1;
  select id into v_b from public.users where is_active and id <> v_a order by created_at limit 1;
  if v_a is null or v_b is null then
    raise notice 'DILEWATI: butuh dua akun aktif';
    return;
  end if;

  insert into public.notifications (user_id, type, title, body)
  values (v_a, 'test', 'Tes 087', 'isi')
  returning id into v_notif;

  -- ============================================================
  -- A. Orang lain (B)
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_b::text, true);
  if (select auth.uid()) is distinct from v_b then
    raise notice 'DILEWATI: tidak bisa menyamar sebagai pengguna di sesi ini';
    return;
  end if;
  set local role authenticated;

  select count(*) into v_n from public.notifications where id = v_notif;
  if v_n <> 0 then reset role; raise exception 'GAGAL: B bisa membaca notifikasi milik A'; end if;

  update public.notifications set read_at = now() where id = v_notif;
  get diagnostics v_n = row_count;
  if v_n <> 0 then reset role; raise exception 'GAGAL: B bisa menandai dibaca notifikasi milik A'; end if;

  v_caught := false;
  begin
    insert into public.notifications (user_id, type, title, body) values (v_b, 'test', 'x', 'x');
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then reset role; raise exception 'GAGAL: pengguna tidak boleh insert notifikasi (milik sendiri)'; end if;

  v_caught := false;
  begin
    insert into public.notifications (user_id, type, title, body) values (v_a, 'test', 'x', 'x');
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then reset role; raise exception 'GAGAL: pengguna tidak boleh insert notifikasi untuk orang lain'; end if;

  reset role;
  raise notice 'A LOLOS: orang lain tidak bisa membaca, mengubah, atau insert';

  -- ============================================================
  -- B. Pemilik (A)
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_a::text, true);
  set local role authenticated;

  select count(*) into v_n from public.notifications where id = v_notif;
  if v_n <> 1 then reset role; raise exception 'GAGAL: pemilik harus bisa membaca notifikasinya'; end if;

  update public.notifications set read_at = now() where id = v_notif;
  get diagnostics v_n = row_count;
  if v_n <> 1 then reset role; raise exception 'GAGAL: pemilik harus bisa menandai dibaca'; end if;

  -- Kolom selain read_at tidak boleh diubah.
  v_caught := false;
  begin
    update public.notifications set title = 'diubah' where id = v_notif;
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then reset role; raise exception 'GAGAL: pemilik tidak boleh mengubah judul notifikasi'; end if;

  v_caught := false;
  begin
    update public.notifications set user_id = v_b where id = v_notif;
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then reset role; raise exception 'GAGAL: pemilik tidak boleh memindahkan notifikasi ke orang lain'; end if;

  v_caught := false;
  begin
    delete from public.notifications where id = v_notif;
    get diagnostics v_n = row_count;
    if v_n = 0 then v_caught := true; end if;
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then reset role; raise exception 'GAGAL: pemilik tidak boleh menghapus notifikasi'; end if;

  reset role;
  raise notice 'B LOLOS: pemilik membaca dan menandai dibaca, kolom lain terkunci';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: notifikasi tersimpan (087)'; end $$;

rollback;
