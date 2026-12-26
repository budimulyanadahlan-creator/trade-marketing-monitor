-- Tes Aktivitas Klaim Fase 2 (migrasi 104). Jalankan di SQL editor Supabase
-- SETELAH migrasi 104 dan SEBELUM admin mengubah daftar dokumen aktivitas
-- (bagian 1 membandingkan isi awal dengan PRD). Semua perubahan di-rollback;
-- gagal = exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji: isi awal sama persis dengan dua tabel PRD, hak akses tiap role,
-- syarat per kategori tidak tersentuh, dan dokumen terpakai tidak bisa dihapus.

begin;

do $$
begin
  if to_regclass('public.claim_activity_documents') is null then
    raise exception 'GAGAL: migrasi 104_claim_activities.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  c_names constant text[] := array[
    'Add. Discount / Trade Promo', 'Rafaksi', 'Incentive Distributor', 'Incentive Team',
    'Listing', 'Gondola / Display', 'Competition', 'Sample/FOC'
  ];
  v_text   text;
  v_admin  uuid;
  v_act    uuid;
  v_doc    uuid;
  v_cat    uuid;
  v_user   record;
  v_stmt   text;
  v_caught boolean;
  v_n      integer;
begin
  -- ============================================================
  -- 1. Isi awal sama persis dengan PRD
  -- ============================================================
  if (select array_agg(name order by sort_order) from public.claim_activities where is_active)
     is distinct from c_names then
    raise exception 'GAGAL: delapan aktivitas tidak sesuai PRD';
  end if;

  -- Nomor = urutan aktivitas di c_names.
  with expected as (
    select x.category, c_names[n] as activity
      from (values
        ('Trade Promo Fund', array[1, 2, 7]), ('Trading Term and Business Plan', array[1, 2]),
        ('FOC', array[8]), ('Distributor Incentives Office', array[3]),
        ('Distributor Incentives ASM', array[4]), ('Distributor Incentives SPV', array[4]),
        ('Distributor Incentives Salesman', array[4]), ('Listing Fee', array[5]),
        ('Listing Fee Additional', array[5]), ('Listing Vendor', array[5]), ('Display Rent', array[6])
      ) as x(category, acts), unnest(x.acts) as n
  ), actual as (
    select btrim(c.name) as category, a.name as activity
      from public.claim_activity_categories l
      join public.promotion_categories c on c.id = l.promotion_category_id
      join public.claim_activities a on a.id = l.claim_activity_id
  ), diff as (
    (select 'kurang' as k, * from expected except select 'kurang', * from actual)
    union all
    (select 'lebih', * from actual except select 'lebih', * from expected)
  )
  select string_agg(k || ': ' || category || ' → ' || activity, '; ') into v_text from diff;
  if v_text is not null then raise exception 'GAGAL: hubungan kategori berbeda dari PRD (%)', v_text; end if;

  -- Satu huruf per aktivitas, urut c_names: V wajib, o opsional, - tidak diminta.
  with expected as (
    select x.document, c_names[n] as activity,
           case substr(x.marks, n, 1) when 'V' then 'wajib' else 'opsional' end as sifat
      from (values
        ('SKP Number',                  'VVVVVVVV'),
        ('Checklist Form (ASM Sign)',   'VVVVVVVV'),
        ('Surat Pengantar Klaim',       'VVVVVVVV'),
        ('VAT Document',                'VoV-VVVV'),
        ('WHT 23',                      '----V---'),
        ('WHT Final 4(2)',              '-----V--'),
        ('Recap Sell In/Sell Out',      'VVVV--VV'),
        ('Delivery Note / Surat Jalan', 'V------V'),
        ('Kwitansi Outlet',             '-V--VVV-'),
        ('Transfer Slip',               '---VVV--'),
        ('ID Card & Phone No',          '---V----'),
        ('Agreement Store',             '-V--VV--'),
        ('Foto Timestamp',              '-V--VV-V')
      ) as x(document, marks), generate_series(1, 8) as n
     where substr(x.marks, n, 1) <> '-'
  ), actual as (
    select btrim(t.name) as document, a.name as activity,
           case when d.is_required then 'wajib' else 'opsional' end as sifat
      from public.claim_activity_documents d
      join public.claim_document_types t on t.id = d.document_type_id
      join public.claim_activities a on a.id = d.claim_activity_id
  ), diff as (
    (select 'kurang' as k, * from expected except select 'kurang', * from actual)
    union all
    (select 'lebih', * from actual except select 'lebih', * from expected)
  )
  select string_agg(k || ': ' || activity || ' → ' || document || ' (' || sifat || ')', '; ') into v_text from diff;
  if v_text is not null then raise exception 'GAGAL: dokumen aktivitas berbeda dari PRD (%)', v_text; end if;
  raise notice 'LOLOS: isi awal sesuai PRD';

  -- ============================================================
  -- 2. Dokumen yang dipakai aktivitas tidak bisa dihapus
  -- ============================================================
  select id into v_admin from public.users
   where role::text in ('admin', 'superadmin') and is_active order by id limit 1;
  if v_admin is null then raise exception 'GAGAL: butuh akun admin aktif untuk diuji'; end if;

  insert into public.claim_activities (name, sort_order) values ('TES 104', 999) returning id into v_act;
  insert into public.claim_document_types (name, sort_order) values ('TES 104', 999) returning id into v_doc;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 104', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat;
  insert into public.claim_activity_documents (claim_activity_id, document_type_id) values (v_act, v_doc);
  insert into public.claim_activity_categories (claim_activity_id, promotion_category_id) values (v_act, v_cat);

  v_caught := false;
  begin
    delete from public.claim_document_types where id = v_doc;
  exception when foreign_key_violation then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: dokumen yang dipakai aktivitas tidak boleh bisa dihapus'; end if;
  raise notice 'LOLOS: dokumen terpakai terlindungi';

  -- ============================================================
  -- 3. Role selain admin/superadmin: baca saja
  -- ============================================================
  for v_user in
    select distinct on (role) id, role from public.users
     where is_active and role::text not in ('admin', 'superadmin') order by role, id
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_user.id, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_user.id::text, true);
    if (select auth.uid()) is distinct from v_user.id then
      raise exception 'GAGAL: tidak bisa menyamar sebagai pengguna, RLS tidak teruji';
    end if;
    set local role authenticated;

    select (select count(*) from public.claim_activities where id = v_act)
         + (select count(*) from public.claim_activity_documents where claim_activity_id = v_act)
         + (select count(*) from public.claim_activity_categories where claim_activity_id = v_act)
      into v_n;
    if v_n <> 3 then raise exception 'GAGAL: role % harus bisa membaca aktivitas klaim', v_user.role; end if;

    -- Baris yang disisipkan sah dan tidak ganda, jadi hanya hak akses yang bisa menolaknya.
    foreach v_stmt in array array[
      'insert into public.claim_activities (name, sort_order) values (''TES 104 Terlarang'', 998)',
      format('insert into public.claim_activity_documents (claim_activity_id, document_type_id)
                select %L, id from public.claim_document_types where id <> %L limit 1', v_act, v_doc),
      format('insert into public.claim_activity_categories (claim_activity_id, promotion_category_id)
                select %L, id from public.promotion_categories where id <> %L limit 1', v_act, v_cat),
      format('update public.claim_activities set name = ''Diubah'' where id = %L', v_act),
      format('update public.claim_activity_documents set is_required = false where claim_activity_id = %L', v_act),
      format('delete from public.claim_activities where id = %L', v_act),
      format('delete from public.claim_activity_documents where claim_activity_id = %L', v_act),
      format('delete from public.claim_activity_categories where claim_activity_id = %L', v_act)
    ] loop
      v_n := 0;
      begin
        execute v_stmt;
        get diagnostics v_n = row_count;
      exception when insufficient_privilege then v_n := 0;
      end;
      if v_n <> 0 then raise exception 'GAGAL: role % tidak boleh menjalankan: %', v_user.role, v_stmt; end if;
    end loop;

    reset role;
    raise notice 'LOLOS: role % hanya bisa membaca', v_user.role;
  end loop;

  -- ============================================================
  -- 4. Admin: tambah, ubah sifat, lepas dokumen
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  set local role authenticated;

  -- Bentuk yang sama dengan yang dikirim aplikasi (upsert).
  insert into public.claim_activity_documents (claim_activity_id, document_type_id, is_required)
    select v_act, id, true from public.claim_document_types where btrim(name) in ('SKP Number', 'TES 104')
    on conflict (claim_activity_id, document_type_id) do update set is_required = excluded.is_required;
  insert into public.claim_activity_documents (claim_activity_id, document_type_id, is_required)
    values (v_act, v_doc, false)
    on conflict (claim_activity_id, document_type_id) do update set is_required = excluded.is_required;
  select count(*) into v_n from public.claim_activity_documents
   where claim_activity_id = v_act and is_required = (document_type_id <> v_doc);
  if v_n <> 2 then raise exception 'GAGAL: admin harus bisa menambah dan mengubah sifat dokumen'; end if;

  delete from public.claim_activity_documents where claim_activity_id = v_act and document_type_id <> v_doc;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'GAGAL: admin harus bisa melepas dokumen'; end if;

  v_n := 0;
  begin
    delete from public.claim_activities where id = v_act;
    get diagnostics v_n = row_count;
  exception when insufficient_privilege then v_n := 0;
  end;
  if v_n <> 0 then raise exception 'GAGAL: aktivitas tidak boleh bisa dihapus dari aplikasi'; end if;

  reset role;
  raise notice 'LOLOS: admin bisa mengatur dokumen aktivitas';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Aktivitas Klaim Fase 2 (104)'; end $$;

rollback;
