-- Tes Alur Klaim via Pusat Fase 6 (migrasi 093). Jalankan di SQL editor
-- Supabase SETELAH migrasi 093. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji (skenario yang sama dengan lib/claim-flow-route.test.ts):
--   A. Ubah Invoice — pelaku, status, dan syarat item Nilai Invoice berstatus
--      Revisi Diminta.
--   B. Ubah Invoice berhasil — baris realisasi & claim_amount diperbarui tanpa
--      baris kedua, status tetap Klaim Diajukan, item Nilai Invoice kembali
--      menunggu, keputusan dokumen tetap, riwayat invoice_updated.
--   C. Isian tidak lengkap / tidak berubah ditolak.
--   D. Klaim yang bukan jalur Pusat ditolak.
--   E. Cabang tidak bisa mengubah nominal klaim ber-invoice secara langsung,
--      dan fungsi tidak bisa dipanggil pengguna login.
--
-- Data uji diambil dari data nyata seperti tes 092. Bagian yang datanya tidak
-- tersedia dilewati dengan notice.

begin;

do $$
begin
  if to_regprocedure('public.update_claim_invoice(uuid, uuid, text, bigint, date)') is null then
    raise exception 'GAGAL: migrasi 093_pusat_invoice_revision.sql belum dijalankan — jalankan dulu, baru tes ini';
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
  v_caught   boolean;
  v_n        integer;
  v_docs     integer;
  v_note     text;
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
  values (v_skp, 'surat.pdf', 'tes/093-surat.pdf', 'application/pdf', 1, v_pusat, v_doc);

  -- Tanpa pengguna login = hak layanan.
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  -- ============================================================
  -- A. Pelaku, status, dan syarat revisi
  -- ============================================================
  -- A1. masih Menunggu Pusat → ditolak (di sana invoice diisi lewat Teruskan)
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_pusat, 'INV-093-R', 900000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Ubah Invoice hanya saat Klaim Diajukan'; end if;

  perform public.forward_claim_to_finance(v_skp, v_pusat, 'INV-093', 1000000, v_today);
  select * into v_row from public.campaigns where id = v_skp;
  v_real_id := v_row.claim_invoice_realization_id;
  if v_row.status <> 'claim_submitted' or v_real_id is null then
    raise exception 'GAGAL: prasyarat — klaim harus Klaim Diajukan ber-invoice';
  end if;

  -- A2. item Nilai Invoice masih menunggu → ditolak
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_pusat, 'INV-093-R', 900000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Ubah Invoice hanya saat item Nilai Invoice diminta revisi (menunggu)'; end if;

  -- A3. item Nilai Invoice sudah diterima → ditolak
  update public.claim_item_verifications
     set status = 'accepted', decided_at = now()
   where campaign_id = v_skp;
  select count(*) into v_docs
    from public.claim_item_verifications
   where campaign_id = v_skp and item_type = 'document' and status = 'accepted';
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_pusat, 'INV-093-R', 900000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Ubah Invoice hanya saat item Nilai Invoice diminta revisi (diterima)'; end if;

  -- Finance meminta revisi atas Nilai Invoice; dokumen tetap diterima.
  update public.claim_item_verifications
     set status = 'revision_requested', note = 'Nilai tidak sesuai faktur',
         actor_id = v_finance, decided_at = now()
   where campaign_id = v_skp and item_type = 'amount';

  -- A4. cabang pengirim tidak boleh
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_cabang, 'INV-093-R', 900000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: cabang tidak boleh mengubah invoice'; end if;

  -- A5. Finance tidak boleh
  if v_finance is not null then
    v_caught := false;
    begin
      perform public.update_claim_invoice(v_skp, v_finance, 'INV-093-R', 900000, v_today);
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: Finance tidak boleh mengubah invoice'; end if;
  end if;

  if not exists (select 1 from public.realizations where id = v_real_id and amount = 1000000 and invoice_number = 'INV-093') then
    raise exception 'GAGAL: penolakan tidak boleh mengubah baris invoice';
  end if;
  raise notice 'A LOLOS: pelaku, status, dan syarat revisi';

  -- ============================================================
  -- C. Isian tidak lengkap / tidak berubah
  -- ============================================================
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_pusat, '  ', 900000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: No. Invoice kosong harus ditolak'; end if;

  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_pusat, 'INV-093-R', 0, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Nilai Invoice 0 harus ditolak'; end if;

  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_pusat, 'INV-093-R', 900000, v_today + 1);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Tanggal Invoice melewati hari ini harus ditolak'; end if;

  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_pusat, ' INV-093 ', 1000000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: invoice yang sama persis harus ditolak'; end if;
  raise notice 'C LOLOS: isian tidak lengkap / tidak berubah ditolak';

  -- ============================================================
  -- B. Ubah Invoice berhasil
  -- ============================================================
  perform public.update_claim_invoice(v_skp, v_pusat, 'INV-093-R', 900000, v_today);

  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 1 then raise exception 'GAGAL: Ubah Invoice tidak boleh menambah baris realisasi (ada %)', v_n; end if;
  select * into v_real from public.realizations where id = v_real_id;
  if v_real.invoice_number <> 'INV-093-R' or v_real.amount <> 900000 then
    raise exception 'GAGAL: baris invoice harus diperbarui dengan isian terbaru';
  end if;
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'claim_submitted' or v_row.pre_pusat_status is distinct from 'approved' then
    raise exception 'GAGAL: Ubah Invoice tidak boleh memindahkan klaim dari Klaim Diajukan jalur Pusat';
  end if;
  if v_row.claim_amount is distinct from 900000
     or v_row.claim_invoice_realization_id is distinct from v_real_id
     or v_row.actual_spent is distinct from v_spent0 + 900000 then
    raise exception 'GAGAL: claim_amount dan realisasi SKP harus mengikuti Nilai Invoice terbaru';
  end if;
  if v_row.claim_submitted_by is distinct from v_cabang then
    raise exception 'GAGAL: pemegang klaim harus tetap cabang yang mengirim';
  end if;
  if not exists (
    select 1 from public.claim_item_verifications
     where campaign_id = v_skp and item_type = 'amount'
       and status = 'pending' and note is null and decided_at is null
  ) then
    raise exception 'GAGAL: item Nilai Invoice harus kembali menunggu tanpa catatan lama';
  end if;
  select count(*) into v_n
    from public.claim_item_verifications
   where campaign_id = v_skp and item_type = 'document' and status = 'accepted';
  if v_n <> v_docs then raise exception 'GAGAL: keputusan atas dokumen tidak boleh hilang'; end if;

  select e.note into v_note
    from public.claim_events e
   where e.campaign_id = v_skp and e.action = 'invoice_updated'
     and e.actor_id = v_pusat and e.claim_amount = 900000
   order by e.created_at desc
   limit 1;
  if v_note is null
     or position('1.000.000' in v_note) = 0
     or position('900.000' in v_note) = 0
     or position('INV-093-R' in v_note) = 0 then
    raise exception 'GAGAL: riwayat harus mencatat invoice_updated dengan nilai lama dan baru (catatan: %)', v_note;
  end if;

  -- Sudah diperbaiki → tidak bisa diubah lagi sampai Finance meminta revisi lagi
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_pusat, 'INV-093-R2', 950000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: setelah diperbaiki, invoice terkunci lagi sampai revisi berikutnya'; end if;

  -- Admin sebagai jalan terakhir; hanya tanggal yang berubah
  update public.claim_item_verifications
     set status = 'revision_requested', note = 'Tanggal salah', decided_at = now()
   where campaign_id = v_skp and item_type = 'amount';
  perform public.update_claim_invoice(v_skp, v_admin, 'INV-093-R', 900000, v_today - 1);
  select * into v_real from public.realizations where id = v_real_id;
  if v_real.realization_date <> v_today - 1 then
    raise exception 'GAGAL: admin harus bisa mengubah invoice saat revisi diminta';
  end if;
  select count(*) into v_n from public.realizations where campaign_id = v_skp;
  if v_n <> 1 then raise exception 'GAGAL: tetap satu baris realisasi (ada %)', v_n; end if;
  raise notice 'B LOLOS: Ubah Invoice';

  -- ============================================================
  -- D. Bukan jalur Pusat
  -- ============================================================
  update public.claim_item_verifications
     set status = 'revision_requested', note = 'Cek lagi', decided_at = now()
   where campaign_id = v_skp and item_type = 'amount';
  update public.campaigns set pre_pusat_status = null where id = v_skp;
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_pusat, 'INV-093-X', 800000, v_today);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim yang tidak diteruskan lewat Pusat tidak boleh diubah invoicenya di sini'; end if;
  update public.campaigns set pre_pusat_status = 'approved' where id = v_skp;
  raise notice 'D LOLOS: bukan jalur Pusat ditolak';

  -- ============================================================
  -- E. Cabang: tidak bisa mengubah nominal / memanggil fungsi
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_cabang, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_cabang::text, true);
  if (select auth.uid()) is distinct from v_cabang then
    raise notice 'E DILEWATI: tidak bisa menyamar sebagai pengguna di sesi ini (auth.uid() tidak mengikuti request.jwt.claims)';
    return;
  end if;
  set local role authenticated;
  -- E1. mengubah claim_amount langsung
  v_n := 0;
  begin
    update public.campaigns set claim_amount = 5 where id = v_skp;
    get diagnostics v_n = row_count;
  exception when others then v_n := 0;
  end;
  -- E2. fungsi tidak bisa dipanggil pengguna login
  v_caught := false;
  begin
    perform public.update_claim_invoice(v_skp, v_cabang, 'INV-093-X', 800000, v_today);
  exception when others then v_caught := true;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if v_n <> 0 then raise exception 'GAGAL: cabang tidak boleh mengubah nominal klaim ber-invoice secara langsung'; end if;
  if not v_caught then raise exception 'GAGAL: fungsi Ubah Invoice tidak boleh dipanggil langsung oleh pengguna login'; end if;
  if (select claim_amount from public.campaigns where id = v_skp) is distinct from 900000 then
    raise exception 'GAGAL: percobaan langsung tidak boleh mengubah nominal';
  end if;
  raise notice 'E LOLOS: cabang tidak bisa mengubah nominal klaim ber-invoice';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Alur Klaim via Pusat Fase 6 (093)'; end $$;

rollback;
