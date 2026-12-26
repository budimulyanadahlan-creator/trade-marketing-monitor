-- Tes Alur Klaim via Pusat Fase 5 (migrasi 092). Jalankan di SQL editor
-- Supabase SETELAH migrasi 092. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji (skenario yang sama dengan lib/claim-flow-route.test.ts):
--   A. Tarik ke Pusat — pelaku, hanya dari Klaim Diajukan jalur Pusat.
--   B. Tarik berhasil — status asal, invoice, pemegang klaim, dan keputusan
--      verifikasi tetap; riwayat withdrawn.
--   C. Teruskan lagi: invoice sama → keputusan tetap; invoice berubah → item
--      Nilai Invoice kembali menunggu, keputusan dokumen tetap, baris invoice
--      tidak dobel.
--   D. Setelah ditarik, Kembalikan ke Cabang memulihkan status semula.
--   E. Batal klaim jalur lama oleh admin / hak layanan mengosongkan tanda
--      jalur Pusat.
--   F. Ditolak setelah Terverifikasi.
--   G. Cabang tidak bisa membatalkan / menarik klaim jalur Pusat yang sudah
--      diteruskan, dan fungsi tidak bisa dipanggil pengguna login.
--
-- Data uji diambil dari data nyata seperti tes 090: SKP Sales/TM Disetujui
-- tanpa realisasi dengan akun cabang yang boleh bertindak dan akun Pusat yang
-- dijadikan petugas Pusat di dalam transaksi. Bagian yang datanya tidak
-- tersedia dilewati dengan notice.

begin;

do $$
begin
  if to_regprocedure('public.pull_claim_back_to_pusat(uuid, uuid)') is null then
    raise exception 'GAGAL: migrasi 092_pusat_pull_back.sql belum dijalankan — jalankan dulu, baru tes ini';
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
  v_spent0   numeric;
  v_row      public.campaigns;
  v_real     public.realizations;
  v_real_id  uuid;
  v_status   public.campaign_status;
  v_caught   boolean;
  v_n        integer;
  v_docs     integer;
begin
  if v_doc is null or v_admin is null then
    raise notice 'DILEWATI: butuh jenis dokumen "Surat Pengantar Klaim" dan admin aktif';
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
     and not exists (select 1 from public.realizations z where z.campaign_id = c.id)
     and lower(trim(dep.name)) in ('sales', 'trade marketing')
   order by c.created_at desc
   limit 1;

  if v_skp is null then
    raise notice 'DILEWATI: butuh SKP Sales/TM Disetujui tanpa realisasi, beraktivitas klaim, dengan akun cabang yang boleh bertindak dan akun Pusat di perusahaan itu / induknya';
    return;
  end if;

  -- Keadaan bersih: hanya v_pusat petugas Pusat; aktivitas mewajibkan Surat
  -- Pengantar Klaim dan filenya sudah ada; belum ada item verifikasi.
  delete from public.claim_document_type_uploaders where document_type_id = v_doc;
  insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
  values (v_doc, v_pusat, v_admin);
  insert into public.claim_activity_documents (claim_activity_id, document_type_id, is_required)
  values (v_act, v_doc, true)
  on conflict (claim_activity_id, document_type_id) do update set is_required = true;
  delete from public.campaign_files where campaign_id = v_skp and document_type_id is not null;
  delete from public.claim_item_verifications where campaign_id = v_skp;
  insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
  values (v_skp, 'surat.pdf', 'tes/092-surat.pdf', 'application/pdf', 1, v_pusat, v_doc);

  -- Tanpa pengguna login = hak layanan.
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  -- ============================================================
  -- A. Pelaku dan status
  -- ============================================================
  -- A1. belum dikirim (Disetujui) → ditolak
  v_caught := false;
  begin
    perform public.pull_claim_back_to_pusat(v_skp, v_pusat);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Tarik ke Pusat hanya dari Klaim Diajukan'; end if;

  -- A2. masih Menunggu Pusat → ditolak
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  v_caught := false;
  begin
    perform public.pull_claim_back_to_pusat(v_skp, v_pusat);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim yang masih Menunggu Pusat tidak perlu / tidak boleh ditarik'; end if;

  perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-092', 1000000, v_today);
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'claim_submitted' or v_row.pre_pusat_status is distinct from 'approved' then
    raise exception 'GAGAL: prasyarat — klaim harus Klaim Diajukan dengan tanda jalur Pusat';
  end if;
  v_real_id := v_row.claim_invoice_realization_id;

  -- A3. cabang pengirim tidak boleh menarik
  v_caught := false;
  begin
    perform public.pull_claim_back_to_pusat(v_skp, v_cabang);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: cabang tidak boleh menarik klaim yang sudah diteruskan'; end if;

  -- A4. Finance tidak boleh menarik
  if v_finance is not null then
    v_caught := false;
    begin
      perform public.pull_claim_back_to_pusat(v_skp, v_finance);
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: Finance tidak boleh menarik klaim ke Pusat'; end if;
  end if;

  -- A5. Klaim Diajukan yang bukan jalur Pusat (tanpa pre_pusat_status) → ditolak
  update public.campaigns set pre_pusat_status = null where id = v_skp;
  v_caught := false;
  begin
    perform public.pull_claim_back_to_pusat(v_skp, v_pusat);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim yang tidak diteruskan lewat Pusat tidak boleh ditarik ke Pusat'; end if;
  v_caught := false;
  begin
    update public.campaigns set status = 'pusat_review' where id = v_skp;
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: trigger harus menolak Klaim Diajukan non-jalur-Pusat masuk Menunggu Pusat'; end if;
  update public.campaigns set pre_pusat_status = 'approved' where id = v_skp;

  if (select status from public.campaigns where id = v_skp) <> 'claim_submitted' then
    raise exception 'GAGAL: penolakan tidak boleh mengubah status';
  end if;
  raise notice 'A LOLOS: pelaku dan status';

  -- ============================================================
  -- B. Tarik ke Pusat berhasil
  -- ============================================================
  -- Finance sudah memutuskan semua item.
  update public.claim_item_verifications
     set status = 'accepted', decided_at = now()
   where campaign_id = v_skp;
  select count(*) into v_docs
    from public.claim_item_verifications
   where campaign_id = v_skp and item_type = 'document' and status = 'accepted';
  if v_docs = 0 then raise exception 'GAGAL: prasyarat — harus ada item dokumen (Surat Pengantar Klaim)'; end if;

  perform public.pull_claim_back_to_pusat(v_skp, v_pusat);

  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'pusat_review' then raise exception 'GAGAL: status harus Menunggu Pusat setelah ditarik'; end if;
  if v_row.pre_pusat_status is distinct from 'approved' then
    raise exception 'GAGAL: status asal (Disetujui) harus dipertahankan, bukan ditimpa Klaim Diajukan';
  end if;
  if v_row.claim_invoice_realization_id is distinct from v_real_id
     or v_row.claim_amount is distinct from 1000000 then
    raise exception 'GAGAL: invoice harus tetap tersimpan setelah ditarik';
  end if;
  if v_row.claim_submitted_by is distinct from v_cabang then
    raise exception 'GAGAL: pemegang klaim harus tetap cabang yang mengirim';
  end if;
  if not exists (select 1 from public.realizations where id = v_real_id and amount = 1000000) then
    raise exception 'GAGAL: baris realisasi invoice tidak boleh hilang / berubah saat ditarik';
  end if;
  select count(*) into v_n
    from public.claim_item_verifications
   where campaign_id = v_skp and status = 'accepted';
  if v_n <> v_docs + 1 then raise exception 'GAGAL: keputusan verifikasi tidak boleh hilang saat ditarik'; end if;
  if not exists (
    select 1 from public.claim_events e
     where e.campaign_id = v_skp and e.action = 'withdrawn'
       and e.actor_id = v_pusat and e.note is not null
  ) then
    raise exception 'GAGAL: riwayat klaim harus mencatat withdrawn beserta pelaku dan tahap asalnya';
  end if;

  -- Sudah ditarik → tidak bisa ditarik lagi
  v_caught := false;
  begin
    perform public.pull_claim_back_to_pusat(v_skp, v_pusat);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim yang sudah ditarik tidak boleh ditarik lagi'; end if;
  raise notice 'B LOLOS: Tarik ke Pusat';

  -- ============================================================
  -- C. Teruskan lagi
  -- ============================================================
  -- C1. invoice sama persis → semua keputusan tetap
  perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-092', 1000000, v_today);
  select count(*) into v_n
    from public.claim_item_verifications
   where campaign_id = v_skp and status = 'accepted';
  if v_n <> v_docs + 1 then
    raise exception 'GAGAL: meneruskan invoice yang sama tidak boleh menghapus keputusan verifikasi';
  end if;
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'claim_submitted' or v_row.pre_pusat_status is distinct from 'approved' then
    raise exception 'GAGAL: setelah diteruskan lagi klaim harus Klaim Diajukan jalur Pusat';
  end if;

  -- C2. admin menarik; invoice diubah → Nilai Invoice diperiksa ulang
  perform public.pull_claim_back_to_pusat(v_skp, v_admin);
  perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-092-R', 1250000, v_today);

  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 1 then raise exception 'GAGAL: meneruskan lagi tidak boleh menambah baris realisasi (ada %)', v_n; end if;
  select * into v_real from public.realizations where id = v_real_id;
  if v_real.invoice_number <> 'INV-092-R' or v_real.amount <> 1250000 then
    raise exception 'GAGAL: baris invoice harus diperbarui dengan isian terbaru';
  end if;
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.claim_amount is distinct from 1250000 or v_row.actual_spent is distinct from v_spent0 + 1250000 then
    raise exception 'GAGAL: claim_amount dan realisasi SKP harus mengikuti Nilai Invoice terbaru';
  end if;
  if not exists (
    select 1 from public.claim_item_verifications
     where campaign_id = v_skp and item_type = 'amount'
       and status = 'pending' and decided_at is null
  ) then
    raise exception 'GAGAL: invoice berubah → item Nilai Invoice harus kembali menunggu';
  end if;
  select count(*) into v_n
    from public.claim_item_verifications
   where campaign_id = v_skp and item_type = 'document' and status = 'accepted';
  if v_n <> v_docs then
    raise exception 'GAGAL: keputusan atas dokumen tidak boleh hilang saat invoice berubah';
  end if;

  -- C3. hanya No. Invoice yang berubah → tetap diperiksa ulang
  update public.claim_item_verifications
     set status = 'revision_requested', note = 'No. Invoice salah', decided_at = now()
   where campaign_id = v_skp and item_type = 'amount';
  perform public.pull_claim_back_to_pusat(v_skp, v_pusat);
  perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-092-R2', 1250000, v_today);
  if not exists (
    select 1 from public.claim_item_verifications
     where campaign_id = v_skp and item_type = 'amount'
       and status = 'pending' and note is null
  ) then
    raise exception 'GAGAL: No. Invoice diperbaiki → item Nilai Invoice harus kembali menunggu tanpa catatan lama';
  end if;
  raise notice 'C LOLOS: teruskan lagi; invoice berubah diperiksa ulang, tidak dobel';

  -- ============================================================
  -- D. Setelah ditarik, Kembalikan ke Cabang memulihkan status semula
  -- ============================================================
  perform public.pull_claim_back_to_pusat(v_skp, v_pusat);
  v_status := public.return_claim_to_cabang(v_skp, v_pusat, 'Faktur Pajak salah');
  select * into v_row from public.campaigns where id = v_skp;
  if v_status <> 'approved' or v_row.status <> 'approved' or v_row.pre_pusat_status is not null then
    raise exception 'GAGAL: klaim yang ditarik lalu dikembalikan harus pulih ke Disetujui tanpa tanda jalur Pusat';
  end if;
  -- Kirim + teruskan lagi: baris invoice yang sama, bukan baris baru.
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-092-R2', 1250000, v_today);
  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 1 then raise exception 'GAGAL: siklus yang sama tidak boleh menambah baris realisasi (ada %)', v_n; end if;
  raise notice 'D LOLOS: tarik → kembalikan ke cabang → kirim → teruskan';

  -- ============================================================
  -- E. Batal klaim jalur lama oleh hak layanan / admin
  -- ============================================================
  update public.campaigns set status = 'ongoing' where id = v_skp;
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'ongoing' or v_row.pre_pusat_status is not null then
    raise exception 'GAGAL: batal klaim oleh admin harus mengosongkan tanda jalur Pusat';
  end if;
  raise notice 'E LOLOS: batal klaim oleh admin mengosongkan tanda jalur Pusat';

  -- ============================================================
  -- F. Ditolak setelah Terverifikasi
  -- ============================================================
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-092-R2', 1250000, v_today);
  -- Migrasi 108: Terverifikasi hanya bila semua item di-Accept.
  update public.claim_item_verifications set status = 'accepted' where campaign_id = v_skp;
  insert into public.claim_item_verifications (campaign_id, item_type, status)
  select v_skp, 'amount', 'accepted'
   where not exists (select 1 from public.claim_item_verifications
                      where campaign_id = v_skp and item_type = 'amount');
  update public.campaigns set status = 'claim_verified' where id = v_skp;
  v_caught := false;
  begin
    perform public.pull_claim_back_to_pusat(v_skp, v_pusat);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim Terverifikasi tidak boleh ditarik petugas Pusat'; end if;
  v_caught := false;
  begin
    perform public.pull_claim_back_to_pusat(v_skp, v_admin);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim Terverifikasi tidak boleh ditarik lewat fungsi ini, juga oleh admin'; end if;
  if (select status from public.campaigns where id = v_skp) <> 'claim_verified' then
    raise exception 'GAGAL: penolakan tidak boleh mengubah status';
  end if;
  raise notice 'F LOLOS: ditolak setelah Terverifikasi';

  -- ============================================================
  -- G. Cabang: tanpa batal / tarik pada klaim jalur Pusat
  -- ============================================================
  update public.campaigns set status = 'claim_submitted' where id = v_skp;
  if (select pre_pusat_status from public.campaigns where id = v_skp) is null then
    raise exception 'GAGAL: prasyarat — tanda jalur Pusat harus masih ada';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_cabang, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_cabang::text, true);
  if (select auth.uid()) is distinct from v_cabang then
    raise notice 'G DILEWATI: tidak bisa menyamar sebagai pengguna di sesi ini (auth.uid() tidak mengikuti request.jwt.claims)';
    return;
  end if;
  set local role authenticated;
  -- G1. batal klaim jalur lama (Klaim Diajukan → Berjalan) oleh pemegang klaim
  v_n := 0;
  begin
    update public.campaigns
       set status = 'ongoing', claim_amount = null, claim_submitted_at = null, claim_submitted_by = null
     where id = v_skp;
    get diagnostics v_n = row_count;
  exception when others then v_n := 0;
  end;
  if v_n <> 0 then
    reset role;
    raise exception 'GAGAL: cabang tidak boleh membatalkan klaim jalur Pusat yang sudah diteruskan';
  end if;
  -- G2. memindah sendiri ke Menunggu Pusat
  v_n := 0;
  begin
    update public.campaigns set status = 'pusat_review' where id = v_skp;
    get diagnostics v_n = row_count;
  exception when others then v_n := 0;
  end;
  -- G3. fungsi tidak bisa dipanggil pengguna login
  v_caught := false;
  begin
    perform public.pull_claim_back_to_pusat(v_skp, v_cabang);
  exception when others then v_caught := true;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if v_n <> 0 then raise exception 'GAGAL: cabang tidak boleh memindah klaim ke Menunggu Pusat tanpa fungsi'; end if;
  if not v_caught then raise exception 'GAGAL: fungsi Tarik ke Pusat tidak boleh dipanggil langsung oleh pengguna login'; end if;
  if (select status from public.campaigns where id = v_skp) <> 'claim_submitted' then
    raise exception 'GAGAL: percobaan langsung tidak boleh mengubah status';
  end if;
  raise notice 'G LOLOS: cabang tidak bisa membatalkan / menarik klaim jalur Pusat';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Alur Klaim via Pusat Fase 5 (092)'; end $$;

rollback;
