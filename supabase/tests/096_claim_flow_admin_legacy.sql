-- Tes Alur Klaim via Pusat Fase 10 (peralihan dan rilis). Tidak ada migrasi
-- baru — tes ini memeriksa fungsi dan trigger migrasi 089–095 dari dua sudut
-- yang menjadi syarat rilis. Jalankan di SQL editor Supabase SETELAH migrasi
-- 095. Semua perubahan di-rollback; gagal = exception "GAGAL: ...", sukses =
-- notice "SEMUA LOLOS".
--
-- Menguji:
--   A. Admin menjalankan SETIAP aksi di SETIAP tahap seorang diri — kirim,
--      kembalikan, tarik kembali, teruskan, tarik ke Pusat, ubah invoice — dan
--      setiap langkah tercatat di riwayat atas nama admin.
--   B. Klaim macet: penunjukan petugas Pusat dicabut saat klaim Menunggu Pusat.
--      Akun Pusat itu tidak lagi bisa bertindak; admin tetap bisa meneruskan,
--      dan sesudahnya admin tetap bisa menariknya kembali.
--   C. Klaim Diajukan LAMA (nominal ketikan cabang, tanpa invoice, tanpa tanda
--      jalur Pusat) di perusahaan yang kini punya petugas Pusat: tidak tertarik
--      ke Pusat, tidak punya Ubah Invoice, verifikasi sampai Dibayar tetap
--      jalan, dan pemegang klaim tetap bisa mengubah nominal serta membatalkan.
--   D. Setelah klaim lama dibatalkan, pengajuan berikutnya memakai alur baru
--      (Kirim ke Pusat), bukan Submit Klaim langsung.
--
-- Data uji diambil dari data nyata seperti tes 092. Bagian yang datanya tidak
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
  v_act      uuid;
  v_row      public.campaigns;
  v_real_id  uuid;
  v_caught   boolean;
  v_n        integer;
begin
  if v_doc is null or v_admin is null then
    raise notice 'DILEWATI: butuh jenis dokumen "Surat Pengantar Klaim" dan admin aktif';
    return;
  end if;

  select c.id, c.claim_activity_id, h.id, p.id
    into v_skp, v_act, v_cabang, v_pusat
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
     and not exists (select 1 from public.realizations z where z.campaign_id = c.id)
     and lower(trim(dep.name)) in ('sales', 'trade marketing')
   order by c.created_at desc
   limit 1;

  if v_skp is null then
    raise notice 'DILEWATI: butuh SKP Sales/TM Disetujui tanpa realisasi, beraktivitas klaim, dengan akun cabang yang boleh bertindak dan akun Pusat di perusahaan itu / induknya';
    return;
  end if;

  -- Keadaan bersih: hanya v_pusat petugas Pusat; aktivitas mewajibkan Surat
  -- Pengantar Klaim dan filenya sudah ada; belum ada item verifikasi maupun
  -- riwayat klaim.
  delete from public.claim_document_type_uploaders where document_type_id = v_doc;
  insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
  values (v_doc, v_pusat, v_admin);
  insert into public.claim_activity_documents (claim_activity_id, document_type_id, is_required)
  values (v_act, v_doc, true)
  on conflict (claim_activity_id, document_type_id) do update set is_required = true;
  delete from public.campaign_files where campaign_id = v_skp and document_type_id is not null;
  delete from public.claim_item_verifications where campaign_id = v_skp;
  delete from public.claim_events where campaign_id = v_skp;
  insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
  values (v_skp, 'surat.pdf', 'tes/096-surat.pdf', 'application/pdf', 1, v_pusat, v_doc);

  -- Tanpa pengguna login = hak layanan (cara aplikasi memanggil fungsi ini).
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  -- ============================================================
  -- A. Admin menjalankan setiap aksi di setiap tahap
  -- ============================================================
  -- A1. kirim → kembalikan (catatan wajib)
  perform public.send_claim_to_pusat(v_skp, v_admin);
  if (select status from public.campaigns where id = v_skp) <> 'pusat_review' then
    raise exception 'GAGAL: admin harus bisa mengirim klaim ke Pusat';
  end if;
  v_caught := false;
  begin
    perform public.return_claim_to_cabang(v_skp, v_admin, '   ');
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: catatan pengembalian tetap wajib untuk admin'; end if;
  perform public.return_claim_to_cabang(v_skp, v_admin, 'Faktur belum lengkap');
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'approved' or v_row.pusat_return_note is distinct from 'Faktur belum lengkap' then
    raise exception 'GAGAL: admin harus bisa mengembalikan klaim ke cabang (status %, catatan %)', v_row.status, v_row.pusat_return_note;
  end if;

  -- A2. kirim → tarik kembali
  perform public.send_claim_to_pusat(v_skp, v_admin);
  perform public.withdraw_claim_from_pusat(v_skp, v_admin);
  if (select status from public.campaigns where id = v_skp) <> 'approved' then
    raise exception 'GAGAL: admin harus bisa menarik kembali klaim dari Pusat';
  end if;

  -- A3. kirim (oleh cabang) → admin menarik klaim milik akun lain
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  perform public.withdraw_claim_from_pusat(v_skp, v_admin);
  if (select status from public.campaigns where id = v_skp) <> 'approved' then
    raise exception 'GAGAL: admin harus bisa menarik kembali klaim yang dikirim akun lain';
  end if;

  -- A4. kirim → teruskan → tarik ke Pusat → teruskan lagi
  perform public.send_claim_to_pusat(v_skp, v_admin);
  perform public.forward_claim_to_finance(v_skp, v_admin, 'INV-096', 1000000, v_today);
  select * into v_row from public.campaigns where id = v_skp;
  v_real_id := v_row.claim_invoice_realization_id;
  if v_row.status <> 'claim_submitted' or v_row.pre_pusat_status is distinct from 'approved'
     or v_row.claim_amount is distinct from 1000000 or v_real_id is null then
    raise exception 'GAGAL: admin harus bisa meneruskan klaim ke Finance';
  end if;
  perform public.pull_claim_back_to_pusat(v_skp, v_admin);
  if (select status from public.campaigns where id = v_skp) <> 'pusat_review' then
    raise exception 'GAGAL: admin harus bisa menarik klaim ke Pusat';
  end if;
  perform public.forward_claim_to_finance(v_skp, v_admin, 'INV-096', 1000000, v_today);

  -- A5. ubah invoice saat Nilai Invoice diminta revisi
  update public.claim_item_verifications
     set status = 'revision_requested', note = 'Nilai tidak sesuai faktur',
         actor_id = v_finance, decided_at = now()
   where campaign_id = v_skp and item_type = 'amount';
  perform public.update_claim_invoice(v_skp, v_admin, 'INV-096-R', 900000, v_today);
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'claim_submitted' or v_row.claim_amount is distinct from 900000
     or v_row.claim_invoice_realization_id is distinct from v_real_id then
    raise exception 'GAGAL: admin harus bisa mengubah invoice tanpa memindah klaim';
  end if;
  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 1 then raise exception 'GAGAL: semua langkah admin harus memakai satu baris invoice (ada %)', v_n; end if;

  -- A6. riwayat: setiap langkah atas nama admin
  select count(*) into v_n from public.claim_events
   where campaign_id = v_skp and actor_id = v_admin and action = 'sent_to_pusat';
  if v_n <> 3 then raise exception 'GAGAL: riwayat harus mencatat 3 kiriman admin (ada %)', v_n; end if;
  select count(*) into v_n from public.claim_events
   where campaign_id = v_skp and actor_id = v_admin and action = 'returned_to_cabang'
     and note = 'Faktur belum lengkap';
  if v_n <> 1 then raise exception 'GAGAL: riwayat harus mencatat pengembalian admin beserta catatannya (ada %)', v_n; end if;
  select count(*) into v_n from public.claim_events
   where campaign_id = v_skp and actor_id = v_admin and action = 'withdrawn';
  if v_n <> 3 then raise exception 'GAGAL: riwayat harus mencatat 3 penarikan admin — 2 tarik kembali, 1 tarik ke Pusat (ada %)', v_n; end if;
  select count(*) into v_n from public.claim_events
   where campaign_id = v_skp and actor_id = v_admin and action = 'forwarded_to_finance';
  if v_n <> 2 then raise exception 'GAGAL: riwayat harus mencatat 2 penerusan admin (ada %)', v_n; end if;
  select count(*) into v_n from public.claim_events
   where campaign_id = v_skp and actor_id = v_admin and action = 'invoice_updated'
     and claim_amount = 900000;
  if v_n <> 1 then raise exception 'GAGAL: riwayat harus mencatat perubahan invoice oleh admin (ada %)', v_n; end if;
  raise notice 'A LOLOS: admin menjalankan setiap aksi di setiap tahap, tercatat atas namanya';

  -- ============================================================
  -- B. Klaim macet: penunjukan petugas Pusat dicabut saat Menunggu Pusat
  -- ============================================================
  perform public.pull_claim_back_to_pusat(v_skp, v_admin);
  delete from public.claim_document_type_uploaders where document_type_id = v_doc;
  if exists (select 1 from public.claim_pusat_officer_ids(v_skp)) then
    raise exception 'GAGAL: prasyarat B — SKP uji tidak boleh lagi punya petugas Pusat';
  end if;

  -- B1. akun Pusat yang penunjukannya dicabut tidak lagi bisa bertindak
  v_caught := false;
  begin
    perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-096-R', 900000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: akun Pusat yang penunjukannya dicabut tidak boleh meneruskan klaim'; end if;
  v_caught := false;
  begin
    perform public.return_claim_to_cabang(v_skp, v_pusat, 'catatan');
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: akun Pusat yang penunjukannya dicabut tidak boleh mengembalikan klaim'; end if;

  -- B2. admin membuka klaim yang macet: teruskan, lalu tarik lagi
  perform public.forward_claim_to_finance(v_skp, v_admin, 'INV-096-R', 900000, v_today);
  if (select status from public.campaigns where id = v_skp) <> 'claim_submitted' then
    raise exception 'GAGAL: admin harus bisa meneruskan klaim yang petugas Pusatnya sudah tidak ada';
  end if;
  perform public.pull_claim_back_to_pusat(v_skp, v_admin);
  perform public.return_claim_to_cabang(v_skp, v_admin, 'Dibuka admin');
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'approved' or v_row.pre_pusat_status is not null then
    raise exception 'GAGAL: admin harus bisa mengembalikan klaim macet ke status semula (status %)', v_row.status;
  end if;
  raise notice 'B LOLOS: admin membuka klaim yang petugas Pusatnya dicabut';

  -- ============================================================
  -- C. Klaim Diajukan lama di perusahaan yang kini punya petugas Pusat
  -- ============================================================
  insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
  values (v_doc, v_pusat, v_admin);
  -- Bentuk klaim sebelum rilis: nominal ketikan cabang, tanpa invoice, tanpa
  -- tanda jalur Pusat. Baris invoice tes A ikut dibuang.
  delete from public.claim_item_verifications where campaign_id = v_skp;
  update public.campaigns set claim_invoice_realization_id = null where id = v_skp;
  delete from public.realizations where campaign_id = v_skp;
  update public.campaigns set status = 'ongoing' where id = v_skp;
  update public.campaigns
     set status = 'claim_submitted', claim_amount = 750000,
         claim_submitted_at = now(), claim_submitted_by = v_cabang
   where id = v_skp;
  insert into public.claim_item_verifications (campaign_id, item_type, status)
  values (v_skp, 'amount', 'pending');

  select * into v_row from public.campaigns where id = v_skp;
  if v_row.pre_pusat_status is not null or v_row.claim_invoice_realization_id is not null then
    raise exception 'GAGAL: prasyarat C — klaim lama tidak boleh bertanda jalur Pusat atau ber-invoice';
  end if;

  -- C1. tidak tertarik ke Pusat — oleh petugas Pusat maupun admin
  v_caught := false;
  begin
    perform public.pull_claim_back_to_pusat(v_skp, v_pusat);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim lama tidak boleh ditarik ke Pusat oleh petugas Pusat'; end if;
  v_caught := false;
  begin
    perform public.pull_claim_back_to_pusat(v_skp, v_admin);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim lama tidak boleh ditarik ke Pusat oleh admin'; end if;
  v_caught := false;
  begin
    perform public.send_claim_to_pusat(v_skp, v_cabang);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim lama yang sedang di Finance tidak boleh dikirim ke Pusat'; end if;

  -- C2. tidak punya Ubah Invoice — juga saat nominalnya diminta revisi
  update public.claim_item_verifications
     set status = 'revision_requested', note = 'Nominal tidak sesuai',
         actor_id = v_finance, decided_at = now()
   where campaign_id = v_skp and item_type = 'amount';
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_cabang, 'INV-096-L', 700000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim lama tanpa invoice tidak boleh memakai Ubah Invoice'; end if;
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'claim_submitted' or v_row.claim_amount is distinct from 750000
     or exists (select 1 from public.realizations where campaign_id = v_skp) then
    raise exception 'GAGAL: penolakan tidak boleh mengubah klaim lama atau menambah realisasi';
  end if;

  -- C3. pemegang klaim tetap mengubah nominal dan membatalkan (aturan lama)
  perform set_config('request.jwt.claims', json_build_object('sub', v_cabang, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_cabang::text, true);
  if (select auth.uid()) is distinct from v_cabang then
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    raise notice 'C3 DILEWATI: tidak bisa menyamar sebagai pengguna di sesi ini (auth.uid() tidak mengikuti request.jwt.claims)';
  else
    set local role authenticated;
    v_n := 0;
    begin
      update public.campaigns set claim_amount = 700000 where id = v_skp;
      get diagnostics v_n = row_count;
    exception when others then v_n := -1;
    end;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    if v_n <> 1 then raise exception 'GAGAL: pemegang klaim lama harus tetap bisa mengubah nominal klaimnya (hasil %)', v_n; end if;
    if (select claim_amount from public.campaigns where id = v_skp) is distinct from 700000 then
      raise exception 'GAGAL: nominal klaim lama harus tersimpan';
    end if;
  end if;

  -- C4. verifikasi Finance sampai Dibayar tetap jalan, tanpa tanda jalur Pusat
  update public.claim_item_verifications
     set status = 'accepted', decided_at = now()
   where campaign_id = v_skp;
  update public.campaigns set status = 'claim_verified' where id = v_skp;
  update public.campaigns set status = 'ready_to_pay' where id = v_skp;
  update public.campaigns set status = 'paid', paid_at = now() where id = v_skp;
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'paid' or v_row.pre_pusat_status is not null
     or v_row.claim_invoice_realization_id is not null then
    raise exception 'GAGAL: klaim lama harus bisa diverifikasi sampai Dibayar tanpa menjadi klaim jalur Pusat';
  end if;
  raise notice 'C LOLOS: Klaim Diajukan lama tidak berubah perilaku';

  -- ============================================================
  -- D. Batal klaim lama → pengajuan berikutnya memakai alur baru
  -- ============================================================
  -- Kembali ke Klaim Diajukan lama, lalu pemegang klaim membatalkannya.
  update public.campaigns set status = 'ongoing' where id = v_skp;
  update public.campaigns
     set status = 'claim_submitted', claim_amount = 700000,
         claim_submitted_at = now(), claim_submitted_by = v_cabang
   where id = v_skp;

  perform set_config('request.jwt.claims', json_build_object('sub', v_cabang, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_cabang::text, true);
  if (select auth.uid()) is distinct from v_cabang then
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    raise notice 'D (batal oleh pemegang) DILEWATI: tidak bisa menyamar sebagai pengguna di sesi ini';
    update public.campaigns
       set status = 'ongoing', claim_amount = null, claim_submitted_at = null, claim_submitted_by = null
     where id = v_skp;
  else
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
    if v_n <> 1 then raise exception 'GAGAL: pemegang klaim lama harus tetap bisa membatalkan klaimnya (hasil %)', v_n; end if;
  end if;
  if (select status from public.campaigns where id = v_skp) <> 'ongoing' then
    raise exception 'GAGAL: klaim lama yang dibatalkan harus kembali Berjalan';
  end if;

  -- Perusahaan punya petugas Pusat → Submit Klaim langsung ditolak, Kirim ke
  -- Pusat berlaku.
  v_caught := false;
  begin
    perform public.submit_claim_direct(v_skp, v_cabang, 'INV-096-D', 700000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: setelah dibatalkan, klaim di perusahaan ber-petugas Pusat tidak boleh diajukan langsung'; end if;
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'pusat_review' or v_row.pre_pusat_status is distinct from 'ongoing'
     or v_row.claim_submitted_by is distinct from v_cabang then
    raise exception 'GAGAL: pengajuan berikutnya harus masuk Menunggu Pusat atas nama cabang';
  end if;
  raise notice 'D LOLOS: setelah dibatalkan, klaim lama memakai alur baru';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Alur Klaim via Pusat Fase 10 (096)'; end $$;

rollback;
