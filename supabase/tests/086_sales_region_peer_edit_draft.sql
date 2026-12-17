-- Tes migrasi 086 — rekan Sales satu region boleh mengedit SKP draft/ditolak.
-- Jalankan di SQL editor Supabase SETELAH migrasi 086. Semua perubahan
-- di-rollback; gagal = exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Data uji diambil dari data nyata: satu SKP berstatus Ditolak buatan akun
-- Sales, satu akun Sales lain di region yang sama (rekan), dan satu akun
-- Sales di region lain (orang luar).

begin;

do $$
begin
  if to_regprocedure('public.is_sales_region_peer(uuid)') is null then
    raise exception 'GAGAL: migrasi 086_sales_region_peer_edit_draft.sql belum dijalankan';
  end if;
end
$$;

do $$
declare
  v_campaign uuid;
  v_region   uuid;
  v_creator  uuid;
  v_peer     uuid;
  v_outsider uuid;
  v_file     uuid;
  v_n        integer;
  v_caught   boolean;
begin
  select c.id, c.region_id, c.created_by, p.id
    into v_campaign, v_region, v_creator, v_peer
    from public.campaigns c
    join public.users p
      on p.region_id = c.region_id and p.id <> c.created_by
     and p.role = 'user' and p.is_active
    join public.departments d on d.id = p.department_id and lower(trim(d.name)) = 'sales'
   where c.status = 'rejected'
   limit 1;

  if v_campaign is null then
    raise notice 'DILEWATI: tidak ada SKP Ditolak dengan rekan Sales satu region';
    return;
  end if;

  select u.id into v_outsider
    from public.users u
    join public.departments d on d.id = u.department_id and lower(trim(d.name)) = 'sales'
   where u.role = 'user' and u.is_active and u.region_id is not null
     and u.region_id <> v_region and u.id <> v_creator
   limit 1;

  -- ============================================================
  -- A. Rekan satu region
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_peer, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_peer::text, true);
  if (select auth.uid()) is distinct from v_peer then
    raise notice 'DILEWATI: tidak bisa menyamar sebagai pengguna di sesi ini';
    return;
  end if;
  set local role authenticated;

  update public.campaigns set objective = coalesce(objective, '') where id = v_campaign;
  get diagnostics v_n = row_count;
  if v_n <> 1 then reset role; raise exception 'GAGAL: rekan region harus bisa mengedit SKP Ditolak'; end if;

  insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
  values (v_campaign, 'tes.pdf', 'tes/086.pdf', 'application/pdf', 1, v_peer, null)
  returning id into v_file;

  select count(*) into v_n from public.campaign_files where id = v_file;
  if v_n <> 1 then reset role; raise exception 'GAGAL: rekan region harus bisa melihat lampiran SKP'; end if;

  -- Rekan tidak boleh langsung menyetujui SKP.
  v_caught := false;
  begin
    update public.campaigns set status = 'approved' where id = v_campaign;
  exception when insufficient_privilege or check_violation then v_caught := true;
  end;
  if not v_caught then reset role; raise exception 'GAGAL: rekan region tidak boleh menyetujui SKP'; end if;

  -- ============================================================
  -- B. Pembuat menghapus lampiran yang diunggah rekan
  -- ============================================================
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_creator, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_creator::text, true);
  set local role authenticated;

  delete from public.campaign_files where id = v_file;
  get diagnostics v_n = row_count;
  if v_n <> 1 then reset role; raise exception 'GAGAL: pembuat harus bisa menghapus lampiran rekan saat Ditolak'; end if;
  reset role;
  raise notice 'A+B LOLOS: rekan region mengedit, mengunggah, melihat; pembuat menghapus lampiran rekan';

  -- ============================================================
  -- C. Orang luar region
  -- ============================================================
  if v_outsider is null then
    raise notice 'C DILEWATI: tidak ada akun Sales di region lain';
    return;
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_outsider, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_outsider::text, true);
  set local role authenticated;

  update public.campaigns set objective = coalesce(objective, '') where id = v_campaign;
  get diagnostics v_n = row_count;
  if v_n <> 0 then reset role; raise exception 'GAGAL: akun region lain tidak boleh mengedit'; end if;

  v_caught := false;
  begin
    insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
    values (v_campaign, 'tes.pdf', 'tes/086-luar.pdf', 'application/pdf', 1, v_outsider, null);
  exception when insufficient_privilege then v_caught := true;
  end;
  if not v_caught then reset role; raise exception 'GAGAL: akun region lain tidak boleh mengunggah'; end if;

  reset role;
  raise notice 'C LOLOS: akun region lain tertolak';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: rekan Sales satu region (086)'; end $$;

rollback;
