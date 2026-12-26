-- Tes Alur Klaim via Pusat Fase 3 (migrasi 090). Jalankan di SQL editor
-- Supabase SETELAH migrasi 090. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji (skenario yang sama dengan lib/claim-flow-route.test.ts):
--   A. Siapa yang boleh meneruskan dan syarat invoice.
--   B. Syarat Surat Pengantar Klaim bila aktivitas mewajibkannya.
--   C. Hasil Teruskan — status, nominal klaim, baris realisasi, item
--      verifikasi, riwayat, pemegang klaim.
--   D. Klaim yang kembali ke Pusat pada siklus yang sama memperbarui baris
--      invoice yang sama (tidak dobel).
--   E. Penunjuk invoice tidak bisa diubah langsung; Finance tetap bisa
--      menghapus baris realisasinya, dan Teruskan berikutnya membuat baris baru.
--
-- Data uji diambil dari data nyata seperti tes 089: SKP Sales/TM Disetujui
-- dengan akun cabang yang boleh bertindak dan akun Pusat lain yang dijadikan
-- petugas Pusat di dalam transaksi. Bagian yang datanya tidak tersedia
-- dilewati dengan notice.

begin;

do $$
begin
  if to_regprocedure('public.forward_claim_to_finance(uuid, uuid, text, bigint, date)') is null then
    raise exception 'GAGAL: migrasi 090_pusat_forward.sql belum dijalankan — jalankan dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  v_doc     uuid := (select id from public.claim_document_types
                      where lower(trim(name)) = 'surat pengantar klaim' limit 1);
  v_admin   uuid := (select id from public.users where role in ('admin', 'superadmin') and is_active limit 1);
  v_finance uuid := (select id from public.users where role = 'finance' and is_active limit 1);
  v_today   date := (now() at time zone 'Asia/Jakarta')::date;
  v_cabang  uuid;
  v_pusat   uuid;
  v_skp     uuid;
  v_act     uuid;
  v_spent0  numeric;
  v_row     public.campaigns;
  v_real    public.realizations;
  v_real_id uuid;
  v_caught  boolean;
  v_n       integer;
begin
  if v_doc is null or v_admin is null then
    raise notice 'DILEWATI: butuh jenis dokumen "Surat Pengantar Klaim" dan admin aktif';
    return;
  end if;

  -- SKP biasa Disetujui, tanpa realisasi, punya aktivitas klaim + akun cabang
  -- yang boleh bertindak (bukan Pusat) + akun Pusat untuk dijadikan petugas.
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
  -- Pengantar Klaim; belum ada file dokumen klaim maupun item verifikasi.
  delete from public.claim_document_type_uploaders where document_type_id = v_doc;
  insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
  values (v_doc, v_pusat, v_admin);
  insert into public.claim_activity_documents (claim_activity_id, document_type_id, is_required)
  values (v_act, v_doc, true)
  on conflict (claim_activity_id, document_type_id) do update set is_required = true;
  delete from public.campaign_files where campaign_id = v_skp and document_type_id is not null;
  delete from public.claim_item_verifications where campaign_id = v_skp;

  -- Tanpa pengguna login = hak layanan.
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  -- Belum Menunggu Pusat → Teruskan ditolak.
  v_caught := false;
  begin
    perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-090', 1000000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Teruskan hanya dari Menunggu Pusat'; end if;

  perform public.send_claim_to_pusat(v_skp, v_cabang);

  -- ============================================================
  -- A. Pelaku dan syarat invoice
  -- ============================================================
  insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
  values (v_skp, 'surat.pdf', 'tes/090-surat.pdf', 'application/pdf', 1, v_pusat, v_doc);

  -- A1. cabang pengirim bukan petugas Pusat
  v_caught := false;
  begin
    perform public.forward_claim_to_finance(v_skp, v_cabang, 'INV-090', 1000000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: cabang tidak boleh meneruskan klaim ke Finance'; end if;

  -- A2. Finance tidak boleh meneruskan
  if v_finance is not null then
    v_caught := false;
    begin
      perform public.forward_claim_to_finance(v_skp, v_finance, 'INV-090', 1000000, v_today);
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: Finance tidak boleh meneruskan klaim'; end if;
  end if;

  -- A3. No. Invoice kosong
  v_caught := false;
  begin
    perform public.forward_claim_to_finance(v_skp, v_pusat, '   ', 1000000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: No. Invoice kosong harus ditolak'; end if;

  -- A4. Nilai Invoice 0
  v_caught := false;
  begin
    perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-090', 0, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Nilai Invoice 0 harus ditolak'; end if;

  -- A5. Tanggal Invoice kosong / besok
  v_caught := false;
  begin
    perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-090', 1000000, null);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Tanggal Invoice kosong harus ditolak'; end if;
  v_caught := false;
  begin
    perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-090', 1000000, v_today + 1);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Tanggal Invoice setelah hari ini harus ditolak'; end if;

  -- A6. petugas Pusat tidak bisa memindah status langsung (tanpa fungsi)
  perform set_config('request.jwt.claims', json_build_object('sub', v_pusat, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_pusat::text, true);
  if (select auth.uid()) is distinct from v_pusat then
    raise notice 'DILEWATI: tidak bisa menyamar sebagai pengguna di sesi ini (auth.uid() tidak mengikuti request.jwt.claims)';
    return;
  end if;
  set local role authenticated;
  v_n := 0;
  begin
    update public.campaigns set status = 'claim_submitted', claim_amount = 1 where id = v_skp;
    get diagnostics v_n = row_count;
  exception when others then v_n := 0;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if v_n <> 0 then raise exception 'GAGAL: petugas Pusat tidak boleh memindah status tanpa fungsi forward_claim_to_finance'; end if;

  if (select status from public.campaigns where id = v_skp) <> 'pusat_review' then
    raise exception 'GAGAL: penolakan tidak boleh mengubah status';
  end if;
  if exists (select 1 from public.realizations where campaign_id = v_skp) then
    raise exception 'GAGAL: penolakan tidak boleh meninggalkan baris realisasi';
  end if;
  raise notice 'A LOLOS: pelaku dan syarat invoice';

  -- ============================================================
  -- B. Surat Pengantar Klaim wajib bila aktivitas mewajibkannya
  -- ============================================================
  delete from public.campaign_files where campaign_id = v_skp and document_type_id = v_doc;
  v_caught := false;
  begin
    perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-090', 1000000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Teruskan tanpa file Surat Pengantar Klaim harus ditolak bila aktivitas mewajibkannya'; end if;

  -- Aktivitas tidak mewajibkannya → tanpa file pun boleh (dicek lewat hasil C).
  delete from public.claim_activity_documents where claim_activity_id = v_act and document_type_id = v_doc;
  raise notice 'B LOLOS: syarat Surat Pengantar Klaim';

  -- ============================================================
  -- C. Teruskan berhasil
  -- ============================================================
  perform public.forward_claim_to_finance(v_skp, v_pusat, '  INV-090  ', 1000000, v_today);

  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'claim_submitted' then raise exception 'GAGAL: status harus Klaim Diajukan setelah diteruskan'; end if;
  if v_row.claim_amount is distinct from 1000000 then raise exception 'GAGAL: claim_amount harus sama dengan Nilai Invoice'; end if;
  if v_row.claim_submitted_at is null then raise exception 'GAGAL: claim_submitted_at harus terisi'; end if;
  if v_row.claim_submitted_by is distinct from v_cabang then
    raise exception 'GAGAL: pemegang klaim harus tetap cabang yang mengirim';
  end if;
  if v_row.pre_pusat_status is distinct from 'approved' then
    raise exception 'GAGAL: pre_pusat_status harus dipertahankan setelah diteruskan';
  end if;
  if v_row.claim_invoice_realization_id is null then raise exception 'GAGAL: penunjuk invoice harus terisi'; end if;
  if v_row.actual_spent is distinct from v_spent0 + 1000000 then
    raise exception 'GAGAL: realisasi SKP harus bertambah sebesar Nilai Invoice';
  end if;

  select * into v_real from public.realizations where id = v_row.claim_invoice_realization_id;
  if v_real.invoice_number <> 'INV-090' or v_real.amount <> 1000000
     or v_real.realization_date <> v_today or v_real.created_by is distinct from v_pusat then
    raise exception 'GAGAL: baris realisasi harus memuat No. / Nilai / Tanggal Invoice dan pelakunya';
  end if;
  v_real_id := v_real.id;

  if not exists (
    select 1 from public.claim_item_verifications
     where campaign_id = v_skp and item_type = 'amount' and status = 'pending'
  ) then
    raise exception 'GAGAL: item verifikasi nominal harus dibuat (pending)';
  end if;
  select count(*) into v_n
    from public.claim_activity_documents r
   where r.claim_activity_id = v_act
     and not exists (
       select 1 from public.claim_item_verifications civ
        where civ.campaign_id = v_skp and civ.document_type_id = r.document_type_id
     );
  if v_n <> 0 then raise exception 'GAGAL: setiap dokumen aktivitas harus punya item verifikasi'; end if;

  if not exists (
    select 1 from public.claim_events e
     where e.campaign_id = v_skp and e.action = 'forwarded_to_finance'
       and e.actor_id = v_pusat and e.claim_amount = 1000000
  ) then
    raise exception 'GAGAL: riwayat klaim harus mencatat forwarded_to_finance beserta Nilai Invoice';
  end if;

  -- Teruskan kedua kali ditolak (sudah bukan Menunggu Pusat)
  v_caught := false;
  begin
    perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-090', 1000000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim yang sudah diteruskan tidak boleh diteruskan lagi'; end if;
  raise notice 'C LOLOS: Teruskan ke Finance';

  -- ============================================================
  -- D. Kembali ke Pusat pada siklus yang sama → baris invoice diperbarui
  -- ============================================================
  -- Keputusan Finance yang sudah ada harus bertahan.
  update public.claim_item_verifications
     set status = 'accepted'
   where campaign_id = v_skp and item_type = 'amount';
  -- Batal klaim (jalur lama) lalu kirim ulang ke Pusat.
  update public.campaigns set status = 'ongoing' where id = v_skp;
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  if (select claim_invoice_realization_id from public.campaigns where id = v_skp) is distinct from v_real_id then
    raise exception 'GAGAL: penunjuk invoice harus dipertahankan saat dikirim ulang dari Berjalan';
  end if;
  perform public.forward_claim_to_finance(v_skp, v_admin, 'INV-090-R', 1250000, v_today);

  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 1 then raise exception 'GAGAL: Teruskan ulang pada siklus yang sama tidak boleh menambah baris realisasi (ada %)', v_n; end if;
  select * into v_real from public.realizations where id = v_real_id;
  if v_real.invoice_number <> 'INV-090-R' or v_real.amount <> 1250000 then
    raise exception 'GAGAL: baris invoice harus diperbarui dengan isian terbaru';
  end if;
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.claim_amount is distinct from 1250000 or v_row.actual_spent is distinct from v_spent0 + 1250000 then
    raise exception 'GAGAL: claim_amount dan realisasi SKP harus mengikuti Nilai Invoice terbaru';
  end if;
  -- Item nominal tetap ada (tidak dihapus / digandakan). Statusnya setelah
  -- invoice berubah diatur migrasi 092 (kembali menunggu) dan diuji di
  -- supabase/tests/092_pusat_pull_back.sql.
  select count(*) into v_n
    from public.claim_item_verifications
   where campaign_id = v_skp and item_type = 'amount';
  if v_n <> 1 then
    raise exception 'GAGAL: item verifikasi nominal siklus yang sama harus tetap satu (ada %)', v_n;
  end if;
  raise notice 'D LOLOS: admin meneruskan; baris invoice diperbarui, tidak dobel';

  -- ============================================================
  -- E. Penunjuk invoice
  -- ============================================================
  if v_finance is not null then
    -- E1. Finance tidak bisa mengisi penunjuk langsung
    update public.campaigns set claim_invoice_realization_id = null where id = v_skp;
    perform set_config('request.jwt.claims', json_build_object('sub', v_finance, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_finance::text, true);
    set local role authenticated;
    v_n := 0;
    begin
      update public.campaigns set claim_invoice_realization_id = v_real_id where id = v_skp;
      get diagnostics v_n = row_count;
    exception when others then v_n := 0;
    end;
    reset role;
    if v_n <> 0 then raise exception 'GAGAL: penunjuk invoice tidak boleh diisi langsung oleh pengguna'; end if;

    -- E2. Finance tetap bisa menghapus baris realisasi invoice
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    update public.campaigns set claim_invoice_realization_id = v_real_id where id = v_skp;
    perform set_config('request.jwt.claims', json_build_object('sub', v_finance, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_finance::text, true);
    set local role authenticated;
    delete from public.realizations where id = v_real_id;
    get diagnostics v_n = row_count;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    if v_n <> 1 then raise exception 'GAGAL: Finance harus tetap bisa menghapus baris realisasi invoice'; end if;

    -- E3. penunjuk ke baris yang sudah dihapus → Teruskan membuat baris baru
    update public.campaigns set status = 'ongoing' where id = v_skp;
    perform public.send_claim_to_pusat(v_skp, v_cabang);
    perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-090-B', 900000, v_today);
    select * into v_row from public.campaigns where id = v_skp;
    select count(*) into v_n from public.realizations where campaign_id = v_skp;
    if v_n <> 1 or v_row.claim_invoice_realization_id is null
       or v_row.claim_invoice_realization_id = v_real_id
       or not exists (select 1 from public.realizations where id = v_row.claim_invoice_realization_id and amount = 900000) then
      raise exception 'GAGAL: setelah baris invoice dihapus, Teruskan harus membuat baris realisasi baru dan menunjuknya';
    end if;
    raise notice 'E LOLOS: penunjuk invoice terjaga';
  end if;
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Alur Klaim via Pusat Fase 3 (090)'; end $$;

rollback;
