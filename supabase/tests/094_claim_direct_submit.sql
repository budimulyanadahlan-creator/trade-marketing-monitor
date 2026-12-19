-- Tes Alur Klaim via Pusat Fase 7 (migrasi 094). Jalankan di SQL editor
-- Supabase SETELAH migrasi 094. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji (skenario yang sama dengan lib/claim-flow-route.test.ts):
--   A. Submit Klaim tanpa tahap Pusat — pelaku, perusahaan ber-petugas Pusat,
--      dan isian invoice.
--   B. Submit berhasil dari Disetujui — baris realisasi, claim_amount, pemegang
--      klaim, item verifikasi, riwayat submitted; bukan jalur Pusat.
--   C. Revisi Nilai Invoice — pemegang klaim memperbaiki invoicenya; rekan
--      cabang, akun Pusat, dan Finance ditolak; tanpa baris kedua.
--   D. Batalkan Pengajuan lalu ajukan ulang — baris invoice yang sama diperbarui.
--   E. Siklus baru setelah Dibayar — baris invoice baru, verifikasi dari nol;
--      Dibayar → Berjalan melepas penunjuk invoice siklus lama.
--   F. Cabang tidak bisa memindah status sendiri / memanggil fungsi.
--
-- Data uji diambil dari data nyata seperti tes 093. Bagian yang datanya tidak
-- tersedia dilewati dengan notice.

begin;

do $$
begin
  if to_regprocedure('public.submit_claim_direct(uuid, uuid, text, bigint, date)') is null then
    raise exception 'GAGAL: migrasi 094_claim_direct_submit.sql belum dijalankan — jalankan dulu, baru tes ini';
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
  v_rekan    uuid;
  v_skp      uuid;
  v_cat      uuid;
  v_spent0   numeric;
  v_row      public.campaigns;
  v_real     public.realizations;
  v_real_id  uuid;
  v_real_id2 uuid;
  v_caught   boolean;
  v_n        integer;
  v_reqs     integer;
  v_note     text;
begin
  if v_admin is null then
    raise notice 'DILEWATI: butuh admin aktif';
    return;
  end if;

  select c.id, c.promotion_category_id, c.actual_spent, h.id, p.id
    into v_skp, v_cat, v_spent0, v_cabang, v_pusat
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
     and c.promotion_category_id is not null
     and not exists (select 1 from public.realizations z where z.campaign_id = c.id)
     and lower(trim(dep.name)) in ('sales', 'trade marketing')
   order by c.created_at desc
   limit 1;

  if v_skp is null then
    raise notice 'DILEWATI: butuh SKP Sales/TM Disetujui tanpa realisasi, berkategori promosi, dengan akun cabang yang boleh bertindak dan akun Pusat di perusahaan itu / induknya';
    return;
  end if;

  -- Rekan cabang seregion (boleh bertindak atas SKP yang sama), bila ada.
  select u.id into v_rekan
    from public.users u
    join public.campaigns c on c.id = v_skp
   where u.role = 'distributor' and u.is_active
     and u.distributor_id = c.distributor_id
     and u.distributor_scope is distinct from 'pusat'
     and u.region_id = c.region_id
     and u.id <> v_cabang
   limit 1;

  -- Keadaan bersih: tidak ada petugas Pusat sama sekali (jalur tanpa Pusat),
  -- belum ada item verifikasi.
  if v_doc is not null then
    delete from public.claim_document_type_uploaders where document_type_id = v_doc;
  end if;
  delete from public.claim_item_verifications where campaign_id = v_skp;
  select count(*) into v_reqs from public.claim_requirements where promotion_category_id = v_cat;

  -- Tanpa pengguna login = hak layanan.
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  if exists (select 1 from public.claim_pusat_officer_ids(v_skp)) then
    raise exception 'GAGAL: prasyarat — SKP uji tidak boleh punya petugas Pusat';
  end if;

  -- ============================================================
  -- A. Pelaku, perusahaan ber-petugas Pusat, isian invoice
  -- ============================================================
  -- A1. Finance tidak boleh mengajukan
  if v_finance is not null then
    v_caught := false;
    begin
      perform public.submit_claim_direct(v_skp, v_finance, 'INV-094', 1000000, v_today);
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: Finance tidak boleh mengajukan klaim'; end if;
  end if;

  -- A2. isian invoice tidak lengkap
  v_caught := false;
  begin
    perform public.submit_claim_direct(v_skp, v_cabang, '  ', 1000000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: No. Invoice kosong harus ditolak'; end if;

  v_caught := false;
  begin
    perform public.submit_claim_direct(v_skp, v_cabang, 'INV-094', 0, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Nilai Invoice 0 harus ditolak'; end if;

  v_caught := false;
  begin
    perform public.submit_claim_direct(v_skp, v_cabang, 'INV-094', 1000000, null);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Tanggal Invoice kosong harus ditolak'; end if;

  v_caught := false;
  begin
    perform public.submit_claim_direct(v_skp, v_cabang, 'INV-094', 1000000, v_today + 1);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Tanggal Invoice melewati hari ini harus ditolak'; end if;

  -- A3. perusahaan yang punya petugas Pusat → harus lewat Kirim ke Pusat
  if v_doc is not null then
    insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
    values (v_doc, v_pusat, v_admin);
    v_caught := false;
    begin
      perform public.submit_claim_direct(v_skp, v_cabang, 'INV-094', 1000000, v_today);
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: perusahaan ber-petugas Pusat tidak boleh Submit Klaim langsung (cabang)'; end if;
    v_caught := false;
    begin
      perform public.submit_claim_direct(v_skp, v_admin, 'INV-094', 1000000, v_today);
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: perusahaan ber-petugas Pusat tidak boleh Submit Klaim langsung (admin)'; end if;
    delete from public.claim_document_type_uploaders where document_type_id = v_doc;
  end if;

  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'approved' or exists (select 1 from public.realizations where campaign_id = v_skp) then
    raise exception 'GAGAL: penolakan tidak boleh mengubah status atau menambah realisasi';
  end if;
  raise notice 'A LOLOS: pelaku, perusahaan ber-petugas Pusat, dan isian invoice';

  -- ============================================================
  -- B. Submit berhasil dari Disetujui
  -- ============================================================
  perform public.submit_claim_direct(v_skp, v_cabang, ' INV-094 ', 1000000, v_today);

  select * into v_row from public.campaigns where id = v_skp;
  v_real_id := v_row.claim_invoice_realization_id;
  if v_row.status <> 'claim_submitted' then raise exception 'GAGAL: status harus Klaim Diajukan'; end if;
  if v_row.pre_pusat_status is not null then raise exception 'GAGAL: klaim tanpa tahap Pusat tidak boleh bertanda jalur Pusat'; end if;
  if v_row.claim_submitted_by is distinct from v_cabang or v_row.claim_submitted_at is null then
    raise exception 'GAGAL: pengaju harus menjadi pemegang klaim';
  end if;
  if v_row.claim_amount is distinct from 1000000 or v_real_id is null
     or v_row.actual_spent is distinct from v_spent0 + 1000000 then
    raise exception 'GAGAL: claim_amount, penunjuk invoice, dan realisasi SKP harus mengikuti Nilai Invoice';
  end if;
  select * into v_real from public.realizations where id = v_real_id;
  if v_real.invoice_number <> 'INV-094' or v_real.amount <> 1000000
     or v_real.realization_date <> v_today or v_real.created_by is distinct from v_cabang then
    raise exception 'GAGAL: invoice harus tersimpan sebagai baris realisasi';
  end if;
  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 1 then raise exception 'GAGAL: harus tepat satu baris realisasi (ada %)', v_n; end if;

  select count(*) into v_n from public.claim_item_verifications
   where campaign_id = v_skp and item_type = 'amount' and status = 'pending';
  if v_n <> 1 then raise exception 'GAGAL: harus ada satu item Nilai Invoice yang menunggu'; end if;
  select count(*) into v_n from public.claim_item_verifications
   where campaign_id = v_skp and item_type = 'document';
  if v_n <> v_reqs then raise exception 'GAGAL: item dokumen harus sejumlah syarat kategori (% dari %)', v_n, v_reqs; end if;

  select e.note into v_note
    from public.claim_events e
   where e.campaign_id = v_skp and e.action = 'submitted'
     and e.actor_id = v_cabang and e.claim_amount = 1000000
   order by e.created_at desc
   limit 1;
  if v_note is null or position('INV-094' in v_note) = 0 then
    raise exception 'GAGAL: riwayat harus mencatat submitted beserta No. Invoice (catatan: %)', v_note;
  end if;

  -- Sudah diajukan → tidak bisa diajukan lagi
  v_caught := false;
  begin
    perform public.submit_claim_direct(v_skp, v_cabang, 'INV-094-B', 1000000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim yang sudah diajukan tidak boleh diajukan lagi'; end if;
  -- Klaim tanpa tahap Pusat tidak bisa ditarik ke Pusat
  v_caught := false;
  begin
    perform public.pull_claim_back_to_pusat(v_skp, v_admin);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim tanpa tahap Pusat tidak boleh ditarik ke Pusat'; end if;
  raise notice 'B LOLOS: Submit Klaim tanpa tahap Pusat';

  -- ============================================================
  -- C. Revisi Nilai Invoice oleh pemegang klaim
  -- ============================================================
  -- C1. belum diminta revisi → ditolak
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_cabang, 'INV-094-R', 900000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Ubah Invoice hanya saat item Nilai Invoice diminta revisi'; end if;

  update public.claim_item_verifications
     set status = 'revision_requested', note = 'Nilai tidak sesuai faktur',
         actor_id = v_finance, decided_at = now()
   where campaign_id = v_skp and item_type = 'amount';

  -- C2. akun Pusat, rekan cabang, dan Finance ditolak
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_pusat, 'INV-094-R', 900000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: akun Pusat yang bukan pemegang klaim tidak boleh mengubah invoice'; end if;

  if v_rekan is not null then
    v_caught := false;
    begin
      perform public.update_claim_invoice(v_skp, v_rekan, 'INV-094-R', 900000, v_today);
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: rekan cabang yang bukan pemegang klaim tidak boleh mengubah invoice'; end if;
  else
    raise notice 'C (sebagian) DILEWATI: tidak ada rekan cabang seregion untuk diuji';
  end if;

  if v_finance is not null then
    v_caught := false;
    begin
      perform public.update_claim_invoice(v_skp, v_finance, 'INV-094-R', 900000, v_today);
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: Finance tidak boleh mengubah invoice'; end if;
  end if;

  -- C3. invoice yang sama persis ditolak
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_cabang, 'INV-094', 1000000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: invoice yang sama persis harus ditolak'; end if;

  -- C4. pemegang klaim memperbaiki invoicenya
  perform public.update_claim_invoice(v_skp, v_cabang, 'INV-094-R', 900000, v_today);
  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 1 then raise exception 'GAGAL: Ubah Invoice tidak boleh menambah baris realisasi (ada %)', v_n; end if;
  select * into v_real from public.realizations where id = v_real_id;
  select * into v_row from public.campaigns where id = v_skp;
  if v_real.invoice_number <> 'INV-094-R' or v_real.amount <> 900000
     or v_row.claim_amount is distinct from 900000
     or v_row.actual_spent is distinct from v_spent0 + 900000 then
    raise exception 'GAGAL: baris invoice, claim_amount, dan realisasi SKP harus mengikuti invoice terbaru';
  end if;
  if v_row.status <> 'claim_submitted' or v_row.claim_submitted_by is distinct from v_cabang then
    raise exception 'GAGAL: Ubah Invoice tidak boleh memindah klaim atau mengganti pemegangnya';
  end if;
  if not exists (
    select 1 from public.claim_item_verifications
     where campaign_id = v_skp and item_type = 'amount'
       and status = 'pending' and note is null and decided_at is null
  ) then
    raise exception 'GAGAL: item Nilai Invoice harus kembali menunggu';
  end if;
  if not exists (
    select 1 from public.claim_events
     where campaign_id = v_skp and action = 'invoice_updated'
       and actor_id = v_cabang and claim_amount = 900000
  ) then
    raise exception 'GAGAL: riwayat harus mencatat invoice_updated oleh pemegang klaim';
  end if;

  -- C5. admin sebagai jalan terakhir
  update public.claim_item_verifications
     set status = 'revision_requested', note = 'Tanggal salah', decided_at = now()
   where campaign_id = v_skp and item_type = 'amount';
  perform public.update_claim_invoice(v_skp, v_admin, 'INV-094-R', 900000, v_today - 1);
  if (select realization_date from public.realizations where id = v_real_id) <> v_today - 1 then
    raise exception 'GAGAL: admin harus bisa mengubah invoice saat revisi diminta';
  end if;
  raise notice 'C LOLOS: revisi Nilai Invoice oleh pemegang klaim';

  -- ============================================================
  -- D. Batalkan Pengajuan → ajukan ulang
  -- ============================================================
  -- Batal klaim jalur lama (aksi aplikasi cancelKlaimAction).
  update public.campaigns
     set status = 'ongoing', claim_amount = null, claim_submitted_at = null, claim_submitted_by = null
   where id = v_skp;
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'ongoing' or v_row.claim_invoice_realization_id is distinct from v_real_id then
    raise exception 'GAGAL: pembatalan harus mempertahankan penunjuk invoice siklus berjalan';
  end if;

  update public.claim_item_verifications
     set status = 'accepted', decided_at = now()
   where campaign_id = v_skp and item_type = 'amount';
  perform public.submit_claim_direct(v_skp, v_cabang, 'INV-094-R2', 950000, v_today);
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.claim_invoice_realization_id is distinct from v_real_id then
    raise exception 'GAGAL: pengajuan ulang pada siklus yang sama harus memakai baris invoice yang sama';
  end if;
  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 1 then raise exception 'GAGAL: pengajuan ulang tidak boleh menambah baris realisasi (ada %)', v_n; end if;
  if v_row.claim_amount is distinct from 950000
     or v_row.actual_spent is distinct from v_spent0 + 950000 then
    raise exception 'GAGAL: pengajuan ulang harus memperbarui nilai invoice';
  end if;
  if not exists (
    select 1 from public.claim_item_verifications
     where campaign_id = v_skp and item_type = 'amount' and status = 'pending'
  ) then
    raise exception 'GAGAL: invoice berubah → item Nilai Invoice harus kembali menunggu';
  end if;
  raise notice 'D LOLOS: batal lalu ajukan ulang memperbarui baris yang sama';

  -- ============================================================
  -- E. Siklus baru setelah Dibayar
  -- ============================================================
  update public.claim_item_verifications
     set status = 'accepted', decided_at = now()
   where campaign_id = v_skp;
  update public.campaigns set status = 'paid', paid_at = now() where id = v_skp;

  perform public.submit_claim_direct(v_skp, v_cabang, 'INV-094-S2', 400000, v_today);
  select * into v_row from public.campaigns where id = v_skp;
  v_real_id2 := v_row.claim_invoice_realization_id;
  if v_real_id2 is null or v_real_id2 = v_real_id then
    raise exception 'GAGAL: klaim setelah Dibayar harus memakai baris invoice baru';
  end if;
  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 2 then raise exception 'GAGAL: siklus kedua harus menambah satu baris realisasi (ada %)', v_n; end if;
  if not exists (select 1 from public.realizations where id = v_real_id and amount = 950000) then
    raise exception 'GAGAL: baris invoice siklus pertama tidak boleh berubah';
  end if;
  if v_row.claim_amount is distinct from 400000
     or v_row.actual_spent is distinct from v_spent0 + 950000 + 400000 then
    raise exception 'GAGAL: total realisasi harus menjumlahkan kedua siklus';
  end if;
  if exists (
    select 1 from public.claim_item_verifications
     where campaign_id = v_skp and status <> 'pending'
  ) then
    raise exception 'GAGAL: verifikasi siklus baru harus mulai dari nol';
  end if;

  -- Dibayar → Berjalan (Finance mencatat realisasi baru) melepas penunjuk
  -- invoice siklus yang sudah dibayar.
  update public.campaigns set status = 'paid', paid_at = now() where id = v_skp;
  update public.campaigns set status = 'ongoing' where id = v_skp;
  if (select claim_invoice_realization_id from public.campaigns where id = v_skp) is not null then
    raise exception 'GAGAL: Dibayar → Berjalan harus mengosongkan penunjuk invoice';
  end if;
  perform public.submit_claim_direct(v_skp, v_cabang, 'INV-094-S3', 100000, v_today);
  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 3 then raise exception 'GAGAL: klaim setelah Dibayar → Berjalan harus menambah baris baru (ada %)', v_n; end if;
  if not exists (select 1 from public.realizations where id = v_real_id2 and amount = 400000) then
    raise exception 'GAGAL: baris invoice siklus kedua tidak boleh tertimpa';
  end if;
  raise notice 'E LOLOS: siklus baru setelah Dibayar';

  -- ============================================================
  -- F. Cabang: tidak bisa memindah status sendiri / memanggil fungsi
  -- ============================================================
  update public.campaigns
     set status = 'ongoing', claim_amount = null, claim_submitted_at = null, claim_submitted_by = null
   where id = v_skp;

  perform set_config('request.jwt.claims', json_build_object('sub', v_cabang, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_cabang::text, true);
  if (select auth.uid()) is distinct from v_cabang then
    raise notice 'F DILEWATI: tidak bisa menyamar sebagai pengguna di sesi ini (auth.uid() tidak mengikuti request.jwt.claims)';
    return;
  end if;
  set local role authenticated;
  -- F1. Submit Klaim lama (tanpa invoice, memindah status sendiri)
  v_n := 0;
  begin
    update public.campaigns
       set status = 'claim_submitted', claim_amount = 5, claim_submitted_by = v_cabang
     where id = v_skp;
    get diagnostics v_n = row_count;
  exception when others then v_n := 0;
  end;
  -- F2. fungsi tidak bisa dipanggil pengguna login
  v_caught := false;
  begin
    perform public.submit_claim_direct(v_skp, v_cabang, 'INV-094-X', 800000, v_today);
  exception when others then v_caught := true;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if v_n <> 0 then raise exception 'GAGAL: cabang tidak boleh memindah SKP ke Klaim Diajukan tanpa fungsi submit_claim_direct'; end if;
  if not v_caught then raise exception 'GAGAL: fungsi Submit Klaim tidak boleh dipanggil langsung oleh pengguna login'; end if;
  if (select status from public.campaigns where id = v_skp) <> 'ongoing' then
    raise exception 'GAGAL: percobaan langsung tidak boleh mengubah status';
  end if;

  -- F3. pemegang klaim tetap bisa membatalkan pengajuannya sendiri (aturan lama)
  perform public.submit_claim_direct(v_skp, v_cabang, 'INV-094-S3', 100000, v_today);
  perform set_config('request.jwt.claims', json_build_object('sub', v_cabang, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_cabang::text, true);
  set local role authenticated;
  v_n := 0;
  begin
    update public.campaigns
       set status = 'ongoing', claim_amount = null, claim_submitted_at = null, claim_submitted_by = null
     where id = v_skp;
    get diagnostics v_n = row_count;
  exception when others then v_n := -1;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if v_n <> 1 then raise exception 'GAGAL: pemegang klaim harus tetap bisa membatalkan pengajuan tanpa tahap Pusat (hasil %)', v_n; end if;
  raise notice 'F LOLOS: cabang tidak bisa memindah status sendiri; batal tetap bisa';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Alur Klaim via Pusat Fase 7 (094)'; end $$;

rollback;
