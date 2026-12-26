-- Tes Aktivitas Klaim Fase 1 (migrasi 103). Jalankan di SQL editor Supabase
-- SETELAH migrasi 103. Semua perubahan di-rollback; gagal = exception
-- "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji: hasil migrasi pada master dokumen, lalu aturan penggabungan dengan
-- tiga jenis dokumen tiruan — syarat kategori tanpa duplikat, file tetap,
-- checklist, item verifikasi beserta catatan revisi, pengunggah khusus,
-- riwayat, aman diulang, dan tidak bisa dipanggil pengguna aplikasi.

begin;

do $$
begin
  if to_regprocedure('public.merge_claim_document_types(uuid, uuid[])') is null then
    raise exception 'GAGAL: migrasi 103_merge_recap_document_types.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  v_name    text;
  v_admin   uuid;
  v_pusat   uuid;
  v_dept    uuid;
  v_brand   uuid;
  v_region  uuid;
  v_t       uuid;
  v_s1      uuid;
  v_s2      uuid;
  v_other   uuid;
  v_cat_a   uuid;
  v_cat_b   uuid;
  v_cat_c   uuid;
  v_skp     uuid;
  v_skps    uuid[] := '{}';
  v_case    record;
  v_check   public.distributor_claim_checklists;
  v_item    public.claim_item_verifications;
  v_n       integer;
  v_m       integer;
  v_round   integer;
begin
  -- ============================================================
  -- 1. Hasil migrasi
  -- ============================================================
  foreach v_name in array array[
    'Recap Sell In/Sell Out', 'Delivery Note / Surat Jalan', 'Agreement Store',
    'SKP Number', 'Checklist Form (ASM Sign)', 'Surat Pengantar Klaim'
  ] loop
    select count(*) into v_n from public.claim_document_types where name = v_name;
    if v_n <> 1 then raise exception 'GAGAL: harus ada tepat satu "%", ada %', v_name, v_n; end if;
  end loop;
  select count(*) into v_n from public.claim_document_types where name ilike 'recap%';
  if v_n <> 1 then raise exception 'GAGAL: harus ada satu jenis Recap, ada %', v_n; end if;
  select count(*) into v_n from public.claim_document_types
   where btrim(name) in ('Delivery Note', 'Contract Agreement Store');
  if v_n <> 0 then raise exception 'GAGAL: nama dokumen lama masih ada'; end if;
  raise notice 'LOLOS: master dokumen sesudah migrasi';

  -- ============================================================
  -- 2. Data tiruan
  -- ============================================================
  select id into v_admin from public.users
   where role::text in ('admin', 'superadmin') and is_active order by id limit 1;
  select id into v_dept from public.departments order by id limit 1;
  select id into v_brand from public.brands order by id limit 1;
  select id into v_region from public.regions order by id limit 1;
  if v_admin is null then raise exception 'GAGAL: butuh akun admin aktif untuk diuji'; end if;

  insert into public.claim_document_types (name, sort_order) values ('TES 103 In', 901) returning id into v_t;
  insert into public.claim_document_types (name, sort_order) values ('TES 103 Out', 902) returning id into v_s1;
  insert into public.claim_document_types (name, sort_order) values ('TES 103 Outlet', 903) returning id into v_s2;
  insert into public.claim_document_types (name, sort_order) values ('TES 103 Lain', 904) returning id into v_other;

  -- Kategori A meminta ketiganya, B hanya salah satu jenis lama, C tidak sama sekali.
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 103 A', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat_a;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 103 B', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat_b;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 103 C', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat_c;
  insert into public.claim_requirements (promotion_category_id, document_type_id) values
    (v_cat_a, v_t), (v_cat_a, v_s1), (v_cat_a, v_s2), (v_cat_a, v_other),
    (v_cat_b, v_s2), (v_cat_c, v_other);

  -- Satu SKP per kasus: status item (tujuan, lama 1, lama 2); null = tidak ada.
  for v_case in
    select * from (values
      (1, 'accepted',           'accepted',           'accepted',           'accepted'),
      (2, 'accepted',           'pending',            null,                 'pending'),
      (3, 'accepted',           'revision_requested', 'pending',            'revision_requested'),
      (4, 'revision_requested', 'accepted',           'revision_requested', 'revision_requested'),
      (5, null,                 null,                 'accepted',           'accepted'),
      (6, null,                 null,                 null,                 null)
    ) as x(n, a, b, c, expected) order by n
  loop
    insert into public.campaigns (name, department_id, brand_id, region_id, status, created_by)
      values ('TES 103 ' || v_case.n, v_dept, v_brand, v_region, 'claim_submitted', v_admin)
      returning id into v_skp;
    v_skps := v_skps || v_skp;
    insert into public.claim_item_verifications (campaign_id, item_type, document_type_id, status, note, actor_id, decided_at)
      select v_skp, 'document', x.doc, x.st,
             case when x.st = 'revision_requested' then 'catatan ' || x.lbl end,
             case when x.st <> 'pending' then v_admin end,
             case when x.st <> 'pending' then now() end
        from (values (v_t, v_case.a, 'in'), (v_s1, v_case.b, 'out'), (v_s2, v_case.c, 'outlet')) as x(doc, st, lbl)
       where x.st is not null;
    insert into public.claim_item_verifications (campaign_id, item_type, status) values (v_skp, 'amount', 'pending');
    insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
      select v_skp, x.nm, 'tes-103/' || v_case.n || x.nm, 'application/pdf', 1, v_admin, x.doc
        from (values ('in.pdf', v_t), ('out-1.pdf', v_s1), ('out-2.pdf', v_s1),
                     ('outlet.pdf', v_s2), ('lain.pdf', v_other), ('lampiran.pdf', null::uuid)) as x(nm, doc);
  end loop;

  -- Checklist: 1 = hanya jenis lama yang terpenuhi, 2 = tidak ada yang
  -- terpenuhi, 5 = hanya satu baris jenis lama.
  insert into public.distributor_claim_checklists (campaign_id, distributor_id, document_type_id, is_fulfilled, updated_at) values
    (v_skps[1], v_admin, v_t,  false, now()),
    (v_skps[1], v_admin, v_s1, true,  now() - interval '2 days'),
    (v_skps[1], v_admin, v_s2, false, now()),
    (v_skps[2], v_admin, v_t,  false, now()),
    (v_skps[2], v_admin, v_s2, false, now()),
    (v_skps[5], v_admin, v_s2, true,  now());

  insert into public.claim_events (campaign_id, actor_id, action, note, item_label)
    values (v_skps[3], v_admin, 'item_revision_requested', 'catatan out', 'TES 103 Out');

  select u.id into v_pusat from public.users u
   where u.role = 'distributor' and u.is_active and u.distributor_id is not null
     and u.distributor_scope = 'pusat' order by u.id limit 1;
  if v_pusat is not null then
    insert into public.claim_document_type_uploaders (document_type_id, user_id)
      values (v_s1, v_pusat), (v_s2, v_pusat);
  end if;

  -- ============================================================
  -- 3. Gabungkan dua kali: putaran kedua tidak boleh mengubah apa pun
  -- ============================================================
  for v_round in 1..2 loop
    perform public.merge_claim_document_types(v_t, array[v_s1, v_s2]);

    select count(*) into v_n from public.claim_document_types where id in (v_s1, v_s2);
    if v_n <> 0 then raise exception 'GAGAL: jenis dokumen lama masih ada'; end if;

    -- syarat kategori
    select count(*) into v_n from public.claim_requirements where promotion_category_id = v_cat_a;
    select count(*) into v_m from public.claim_requirements
     where promotion_category_id in (v_cat_a, v_cat_b) and document_type_id = v_t;
    if v_n <> 2 or v_m <> 2 then
      raise exception 'GAGAL: syarat kategori harus meminta item gabungan sekali (A=%, gabungan=%)', v_n, v_m;
    end if;
    select count(*) into v_n from public.claim_requirements where promotion_category_id = v_cat_c;
    select count(*) into v_m from public.claim_requirements
     where promotion_category_id = v_cat_c and document_type_id = v_other;
    if v_n <> 1 or v_m <> 1 then raise exception 'GAGAL: kategori tanpa recap tidak boleh berubah'; end if;

    -- file
    foreach v_skp in array v_skps loop
      select count(*) filter (where document_type_id = v_t), count(*) into v_n, v_m
        from public.campaign_files where campaign_id = v_skp;
      if v_n <> 4 or v_m <> 6 then
        raise exception 'GAGAL: file harus 4 recap dari 6 total, ada % dari %', v_n, v_m;
      end if;
      if (select count(*) from public.campaign_files
           where campaign_id = v_skp and document_type_id = v_other) <> 1 then
        raise exception 'GAGAL: file dokumen lain tidak boleh berpindah';
      end if;
    end loop;

    -- checklist
    select count(*) into v_n from public.distributor_claim_checklists where campaign_id = any (v_skps);
    if v_n <> 3 then raise exception 'GAGAL: checklist harus satu baris per SKP (3), ada %', v_n; end if;
    for v_case in select * from (values (1, true), (2, false), (5, true)) as x(n, expected) loop
      select * into v_check from public.distributor_claim_checklists where campaign_id = v_skps[v_case.n];
      if v_check.document_type_id is distinct from v_t or v_check.is_fulfilled is distinct from v_case.expected then
        raise exception 'GAGAL: checklist SKP % harus terpenuhi=%, hasilnya %', v_case.n, v_case.expected, v_check.is_fulfilled;
      end if;
    end loop;

    -- verifikasi
    for v_case in
      select * from (values
        (1, 'accepted',           null),
        (2, 'pending',            null),
        (3, 'revision_requested', 'catatan out'),
        (4, 'revision_requested', E'TES 103 In: catatan in\nTES 103 Outlet: catatan outlet'),
        (5, 'accepted',           null)
      ) as x(n, expected, note)
    loop
      select count(*) into v_n from public.claim_item_verifications
       where campaign_id = v_skps[v_case.n] and item_type = 'document';
      if v_n <> 1 then raise exception 'GAGAL: SKP % harus punya satu item gabungan, ada %', v_case.n, v_n; end if;
      select * into v_item from public.claim_item_verifications
       where campaign_id = v_skps[v_case.n] and item_type = 'document';
      if v_item.document_type_id is distinct from v_t or v_item.status is distinct from v_case.expected
         or v_item.note is distinct from v_case.note then
        raise exception 'GAGAL: item SKP % harus % (%), hasilnya % (%)',
          v_case.n, v_case.expected, v_case.note, v_item.status, v_item.note;
      end if;
      if (v_item.status = 'pending') <> (v_item.decided_at is null and v_item.actor_id is null) then
        raise exception 'GAGAL: pemeriksa item SKP % tidak cocok dengan statusnya', v_case.n;
      end if;
    end loop;
    select count(*) into v_n from public.claim_item_verifications
     where campaign_id = v_skps[6] and item_type = 'document';
    if v_n <> 0 then raise exception 'GAGAL: SKP tanpa item recap tidak boleh mendapat item baru'; end if;
    select count(*) into v_n from public.claim_item_verifications
     where campaign_id = any (v_skps) and item_type = 'amount';
    if v_n <> 6 then raise exception 'GAGAL: item nominal klaim berubah'; end if;

    -- riwayat menyimpan nama saat kejadian
    select count(*) into v_n from public.claim_events
     where campaign_id = v_skps[3] and item_label = 'TES 103 Out' and note = 'catatan out';
    if v_n <> 1 then raise exception 'GAGAL: riwayat klaim berubah'; end if;

    if v_pusat is not null then
      select count(*) into v_n from public.claim_document_type_uploaders where document_type_id = v_t;
      if v_n <> 1 then raise exception 'GAGAL: pengunggah khusus harus satu baris, ada %', v_n; end if;
    end if;
    raise notice 'LOLOS: penggabungan, putaran %', v_round;
  end loop;

  -- ============================================================
  -- 4. Pengguna aplikasi tidak bisa menggabungkan dokumen
  -- ============================================================
  if has_function_privilege('authenticated', 'public.merge_claim_document_types(uuid, uuid[])', 'execute')
     or has_function_privilege('anon', 'public.merge_claim_document_types(uuid, uuid[])', 'execute') then
    raise exception 'GAGAL: fungsi penggabungan tidak boleh dipanggil pengguna aplikasi';
  end if;
  raise notice 'LOLOS: fungsi penggabungan tertutup';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Aktivitas Klaim Fase 1 (103)'; end $$;

rollback;
