-- Tes Alur Klaim via Pusat Fase 8 (migrasi 095). Jalankan di SQL editor
-- Supabase SETELAH migrasi 095. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji (skenario yang sama dengan claimInvoiceDraft di
-- lib/claim-flow-route.test.ts):
--   A. Jalur tanpa Pusat — realisasi yang sudah dicatat Finance digantikan
--      invoice saat Submit Klaim: satu baris, tidak dobel.
--   B. Dibayar memulai siklus baru — invoice baru ditambahkan, baris siklus
--      lama utuh; pengajuan ulang di siklus baru hanya mengganti baris siklus
--      itu.
--   C. Jalur Pusat — Teruskan ke Finance mengambil alih realisasi Finance
--      siklus berjalan; penerusan ulang tidak menambah baris dan tidak
--      mengubah keputusan Finance bila invoice sama.
--   D. Pengguna login: Finance tidak bisa menambah realisasi di SKP
--      distributor (tetap bisa di SKP tanpa distributor) dan awal siklus tidak
--      bisa diubah langsung.
--
-- Catatan: dalam satu transaksi now() tidak bergerak, jadi baris realisasi uji
-- diberi created_at eksplisit supaya urutannya terhadap awal siklus jelas.
--
-- Data uji diambil dari data nyata seperti tes 094. Bagian yang datanya tidak
-- tersedia dilewati dengan notice.

begin;

do $$
begin
  if to_regprocedure('public.claim_cycle_store_invoice(uuid, uuid, timestamptz, boolean, uuid, text, bigint, date)') is null then
    raise exception 'GAGAL: migrasi 095_claim_cycle_realizations.sql belum dijalankan — jalankan dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  v_doc      uuid := (select id from public.claim_document_types
                       where lower(trim(name)) = 'surat pengantar klaim' limit 1);
  v_admin    uuid := (select id from public.users where role in ('admin', 'superadmin') and is_active limit 1);
  v_finance  uuid := (select id from public.users where role = 'finance' and is_active limit 1);
  v_today    date := (now() at time zone 'Asia/Jakarta')::date;
  v_cabang   uuid;
  v_pusat    uuid;
  v_skp      uuid;
  v_skp_free uuid;
  v_act      uuid;
  v_spent0   numeric;
  v_row      public.campaigns;
  v_real     public.realizations;
  v_fin1     uuid;
  v_fin2     uuid;
  v_cycle1   uuid;
  v_cycle2   uuid;
  v_cycle3   uuid;
  v_stray    uuid;
  v_caught   boolean;
  v_n        integer;
  v_note     text;
begin
  if v_admin is null then
    raise notice 'DILEWATI: butuh admin aktif';
    return;
  end if;

  select c.id, c.claim_activity_id, c.actual_spent, h.id, p.id
    into v_skp, v_act, v_spent0, v_cabang, v_pusat
    from public.campaigns c
    join public.departments dep on dep.id = c.department_id
    join public.distributors d on d.id = c.distributor_id
    join public.users h
      on h.role = 'distributor' and h.is_active
     and h.distributor_id = c.distributor_id
     and h.distributor_scope is distinct from 'pusat'
     and h.region_id = c.region_id
    join public.users p
      on p.role = 'distributor' and p.is_active and p.distributor_scope = 'pusat'
     and p.distributor_id in (c.distributor_id, d.parent_distributor_id)
     and p.id <> h.id
   where c.status = 'approved'
     and c.is_national is not true
     and c.parent_campaign_id is null
     and c.claim_activity_id is not null
     and c.paid_at is null
     and not exists (select 1 from public.realizations z where z.campaign_id = c.id)
     and lower(trim(dep.name)) in ('sales', 'trade marketing')
   order by c.created_at desc
   limit 1;

  if v_skp is null then
    raise notice 'DILEWATI: butuh SKP Sales/TM Disetujui tanpa realisasi, beraktivitas klaim, dengan akun cabang yang boleh bertindak dan akun Pusat di perusahaan itu / induknya';
    return;
  end if;

  -- Keadaan bersih: tidak ada petugas Pusat (jalur tanpa Pusat), belum ada
  -- item verifikasi, awal siklus kosong.
  if v_doc is not null then
    delete from public.claim_document_type_uploaders where document_type_id = v_doc;
  end if;
  delete from public.claim_item_verifications where campaign_id = v_skp;

  -- Tanpa pengguna login = hak layanan.
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  if (select claim_cycle_started_at from public.campaigns where id = v_skp) is not null then
    raise exception 'GAGAL: prasyarat — SKP yang belum pernah dibayar tidak boleh punya awal siklus';
  end if;

  -- ============================================================
  -- A. Jalur tanpa Pusat: realisasi Finance digantikan invoice
  -- ============================================================
  -- SKP Berjalan dengan dua realisasi yang dicatat Finance (cara lama).
  insert into public.realizations (campaign_id, invoice_number, amount, realization_date, created_by, created_at)
  values (v_skp, 'FIN-095-1', 300000, v_today - 2, v_finance, now() - interval '2 days')
  returning id into v_fin1;
  insert into public.realizations (campaign_id, invoice_number, amount, realization_date, created_by, created_at)
  values (v_skp, 'FIN-095-2', 700000, v_today - 1, v_finance, now() - interval '1 day')
  returning id into v_fin2;
  update public.campaigns set status = 'ongoing' where id = v_skp;

  perform public.submit_claim_direct(v_skp, v_cabang, 'INV-095', 1000000, v_today);

  select * into v_row from public.campaigns where id = v_skp;
  v_cycle1 := v_row.claim_invoice_realization_id;
  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 1 then
    raise exception 'GAGAL: realisasi Finance harus digantikan invoice — harus tepat satu baris (ada %)', v_n;
  end if;
  if v_cycle1 is distinct from v_fin2 then
    raise exception 'GAGAL: catatan realisasi terbaru harus diambil alih menjadi baris invoice';
  end if;
  select * into v_real from public.realizations where id = v_cycle1;
  if v_real.invoice_number <> 'INV-095' or v_real.amount <> 1000000
     or v_real.realization_date <> v_today or v_real.created_by is distinct from v_cabang then
    raise exception 'GAGAL: baris yang diambil alih harus memuat invoice dan pengajunya';
  end if;
  if v_row.claim_amount is distinct from 1000000
     or v_row.actual_spent is distinct from v_spent0 + 1000000 then
    raise exception 'GAGAL: realisasi SKP harus sebesar Nilai Invoice saja, tidak dobel (actual_spent %)', v_row.actual_spent;
  end if;
  select e.note into v_note
    from public.claim_events e
   where e.campaign_id = v_skp and e.action = 'submitted'
   order by e.created_at desc
   limit 1;
  if v_note is null or position('menggantikan 2 catatan realisasi' in v_note) = 0 then
    raise exception 'GAGAL: riwayat harus menyebut realisasi yang digantikan (catatan: %)', v_note;
  end if;
  raise notice 'A LOLOS: realisasi Finance digantikan invoice di jalur tanpa Pusat';

  -- ============================================================
  -- B. Dibayar memulai siklus baru
  -- ============================================================
  update public.claim_item_verifications
     set status = 'accepted', decided_at = now()
   where campaign_id = v_skp;
  update public.campaigns set status = 'paid', paid_at = now() - interval '30 days' where id = v_skp;

  select * into v_row from public.campaigns where id = v_skp;
  if v_row.claim_cycle_started_at is null or v_row.claim_cycle_started_at < now() - interval '1 minute' then
    raise exception 'GAGAL: menandai Dibayar harus mencatat awal siklus = saat itu, bukan tanggal bayar yang diketik';
  end if;

  -- B1. klaim kedua: invoice baru ditambahkan, siklus pertama utuh
  perform public.submit_claim_direct(v_skp, v_cabang, 'INV-095-S2', 400000, v_today);
  select * into v_row from public.campaigns where id = v_skp;
  v_cycle2 := v_row.claim_invoice_realization_id;
  if v_cycle2 is null or v_cycle2 = v_cycle1 then
    raise exception 'GAGAL: klaim setelah Dibayar harus memakai baris invoice baru';
  end if;
  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 2 then raise exception 'GAGAL: siklus kedua harus menambah satu baris (ada %)', v_n; end if;
  if not exists (select 1 from public.realizations where id = v_cycle1 and amount = 1000000 and invoice_number = 'INV-095') then
    raise exception 'GAGAL: baris invoice siklus pertama tidak boleh berubah';
  end if;
  if v_row.actual_spent is distinct from v_spent0 + 1000000 + 400000 then
    raise exception 'GAGAL: total realisasi harus menjumlahkan kedua siklus';
  end if;
  if exists (select 1 from public.claim_item_verifications where campaign_id = v_skp and status <> 'pending') then
    raise exception 'GAGAL: verifikasi siklus baru harus mulai dari nol';
  end if;
  select e.note into v_note
    from public.claim_events e
   where e.campaign_id = v_skp and e.action = 'submitted' and e.claim_amount = 400000
   limit 1;
  if v_note is null or position('menggantikan' in v_note) > 0 then
    raise exception 'GAGAL: kiriman pertama setelah Dibayar tidak menggantikan apa pun (catatan: %)', v_note;
  end if;

  -- B2. batal, ada catatan nyasar di siklus baru, ajukan ulang: hanya baris
  --     siklus baru yang diganti
  update public.campaigns
     set status = 'ongoing', claim_amount = null, claim_submitted_at = null, claim_submitted_by = null
   where id = v_skp;
  insert into public.realizations (campaign_id, invoice_number, amount, realization_date, created_by, created_at)
  values (v_skp, 'NYASAR-095', 50000, v_today, v_admin, now() + interval '1 minute')
  returning id into v_stray;

  perform public.submit_claim_direct(v_skp, v_cabang, 'INV-095-S2B', 500000, v_today);
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.claim_invoice_realization_id is distinct from v_cycle2 then
    raise exception 'GAGAL: pengajuan ulang pada siklus yang sama harus memakai baris invoice yang sama';
  end if;
  if exists (select 1 from public.realizations where id = v_stray) then
    raise exception 'GAGAL: catatan realisasi lain pada siklus berjalan harus digantikan';
  end if;
  if not exists (select 1 from public.realizations where id = v_cycle1 and amount = 1000000) then
    raise exception 'GAGAL: baris siklus yang sudah dibayar tidak boleh ikut terhapus';
  end if;
  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 2 or v_row.actual_spent is distinct from v_spent0 + 1000000 + 500000 then
    raise exception 'GAGAL: setelah pengajuan ulang harus dua baris dengan total kedua siklus (baris %, actual_spent %)', v_n, v_row.actual_spent;
  end if;
  raise notice 'B LOLOS: Dibayar memulai siklus baru';

  -- ============================================================
  -- C. Jalur Pusat: Teruskan mengambil alih realisasi Finance
  -- ============================================================
  if v_doc is null then
    raise notice 'C DILEWATI: jenis dokumen Surat Pengantar Klaim tidak ada';
  else
    -- Siklus kedua lunas; siklus ketiga dimulai dengan realisasi Finance lama.
    update public.claim_item_verifications
       set status = 'accepted', decided_at = now()
     where campaign_id = v_skp;
    update public.campaigns set status = 'paid', paid_at = now() where id = v_skp;
    update public.campaigns set status = 'ongoing' where id = v_skp;
    if (select claim_invoice_realization_id from public.campaigns where id = v_skp) is not null then
      raise exception 'GAGAL: prasyarat — Dibayar → Berjalan harus mengosongkan penunjuk invoice';
    end if;
    insert into public.realizations (campaign_id, invoice_number, amount, realization_date, created_by, created_at)
    values (v_skp, 'FIN-095-3', 250000, v_today, v_finance, now() + interval '2 minutes')
    returning id into v_cycle3;

    insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
    values (v_doc, v_pusat, v_admin);
    insert into public.claim_activity_documents (claim_activity_id, document_type_id, is_required)
    values (v_act, v_doc, true)
    on conflict (claim_activity_id, document_type_id) do update set is_required = true;
    delete from public.campaign_files where campaign_id = v_skp and document_type_id = v_doc;
    insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
    values (v_skp, 'surat.pdf', 'tes/095-surat.pdf', 'application/pdf', 1, v_pusat, v_doc);

    perform public.send_claim_to_pusat(v_skp, v_cabang);
    perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-095-P', 260000, v_today);

    select * into v_row from public.campaigns where id = v_skp;
    if v_row.claim_invoice_realization_id is distinct from v_cycle3 then
      raise exception 'GAGAL: Teruskan harus mengambil alih realisasi Finance siklus berjalan';
    end if;
    select * into v_real from public.realizations where id = v_cycle3;
    if v_real.invoice_number <> 'INV-095-P' or v_real.amount <> 260000
       or v_real.created_by is distinct from v_pusat then
      raise exception 'GAGAL: baris yang diambil alih harus memuat invoice Pusat';
    end if;
    select count(*) into v_n from public.realizations where campaign_id = v_skp;
    if v_n <> 3 or v_row.actual_spent is distinct from v_spent0 + 1000000 + 500000 + 260000 then
      raise exception 'GAGAL: Teruskan tidak boleh menambah baris di atas realisasi Finance (baris %, actual_spent %)', v_n, v_row.actual_spent;
    end if;
    select e.note into v_note
      from public.claim_events e
     where e.campaign_id = v_skp and e.action = 'forwarded_to_finance' and e.claim_amount = 260000
     limit 1;
    if v_note is null or position('menggantikan 1 catatan realisasi' in v_note) = 0 then
      raise exception 'GAGAL: riwayat Teruskan harus menyebut realisasi yang digantikan (catatan: %)', v_note;
    end if;

    -- Finance menerima Nilai Invoice; Pusat menarik lalu meneruskan lagi
    -- dengan invoice yang sama, sementara ada catatan nyasar di siklus ini.
    update public.claim_item_verifications
       set status = 'accepted', decided_at = now()
     where campaign_id = v_skp and item_type = 'amount';
    perform public.pull_claim_back_to_pusat(v_skp, v_pusat);
    insert into public.realizations (campaign_id, invoice_number, amount, realization_date, created_by, created_at)
    values (v_skp, 'NYASAR-095-P', 10000, v_today, v_admin, now() + interval '3 minutes')
    returning id into v_stray;
    perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-095-P', 260000, v_today);

    select * into v_row from public.campaigns where id = v_skp;
    select count(*) into v_n from public.realizations where campaign_id = v_skp;
    if v_row.claim_invoice_realization_id is distinct from v_cycle3 or v_n <> 3
       or exists (select 1 from public.realizations where id = v_stray) then
      raise exception 'GAGAL: penerusan ulang harus memakai baris yang sama dan membuang catatan lain siklus ini (baris %)', v_n;
    end if;
    if not exists (
      select 1 from public.claim_item_verifications
       where campaign_id = v_skp and item_type = 'amount' and status = 'accepted'
    ) then
      raise exception 'GAGAL: invoice tidak berubah → keputusan Finance atas Nilai Invoice harus tetap';
    end if;
    if not exists (select 1 from public.realizations where id = v_cycle1 and amount = 1000000)
       or not exists (select 1 from public.realizations where id = v_cycle2 and amount = 500000) then
      raise exception 'GAGAL: baris siklus yang sudah dibayar tidak boleh berubah';
    end if;
    raise notice 'C LOLOS: Teruskan ke Finance mengambil alih realisasi Finance';
  end if;

  -- ============================================================
  -- D. Pengguna login
  -- ============================================================
  if v_finance is null then
    raise notice 'D DILEWATI: butuh akun Finance aktif';
    return;
  end if;

  select c.id into v_skp_free
    from public.campaigns c
   where c.distributor_id is null
     and c.is_national is not true
     and c.status in ('approved', 'ongoing')
   limit 1;

  perform set_config('request.jwt.claims', json_build_object('sub', v_finance, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_finance::text, true);
  if (select auth.uid()) is distinct from v_finance then
    raise notice 'D DILEWATI: tidak bisa menyamar sebagai pengguna di sesi ini (auth.uid() tidak mengikuti request.jwt.claims)';
    return;
  end if;
  set local role authenticated;
  -- D1. Finance menambah realisasi di SKP distributor → ditolak
  v_caught := false;
  begin
    insert into public.realizations (campaign_id, invoice_number, amount, realization_date, created_by)
    values (v_skp, 'FIN-095-X', 1000, v_today, v_finance);
  exception when others then v_caught := true;
  end;
  -- D2. Finance tetap bisa di SKP tanpa distributor
  v_n := -1;
  if v_skp_free is not null then
    begin
      insert into public.realizations (campaign_id, invoice_number, amount, realization_date, created_by)
      values (v_skp_free, 'FIN-095-Y', 1000, v_today, v_finance);
      get diagnostics v_n = row_count;
    exception when others then
      v_n := 0;
      v_note := sqlerrm;
    end;
  end if;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if not v_caught then
    raise exception 'GAGAL: Finance tidak boleh menambah realisasi di SKP distributor';
  end if;
  if v_skp_free is null then
    raise notice 'D (sebagian) DILEWATI: tidak ada SKP tanpa distributor berstatus Disetujui / Berjalan';
  elsif v_n <> 1 then
    raise exception 'GAGAL: Finance harus tetap bisa mencatat realisasi di SKP tanpa distributor (%)', v_note;
  end if;

  -- D3. awal siklus tidak bisa diubah langsung oleh pengguna login selain admin
  perform set_config('request.jwt.claims', json_build_object('sub', v_cabang, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_cabang::text, true);
  set local role authenticated;
  begin
    update public.campaigns set claim_cycle_started_at = null where id = v_skp;
  exception when others then null;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if (select claim_cycle_started_at from public.campaigns where id = v_skp) is null then
    raise exception 'GAGAL: cabang tidak boleh mengubah awal siklus klaim';
  end if;
  raise notice 'D LOLOS: Finance tidak menambah realisasi di SKP distributor; awal siklus terlindung';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Alur Klaim via Pusat Fase 8 (095)'; end $$;

rollback;
