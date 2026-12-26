-- Tes Alur Klaim via Pusat Fase 2 (migrasi 088 + 089). Jalankan di SQL editor
-- Supabase SETELAH migrasi 089. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji (skenario yang sama dengan lib/claim-flow-route.test.ts):
--   A. Kirim ke Pusat — siapa yang boleh, dari status apa, dan apa yang
--      tercatat (status asal, pemegang klaim, riwayat).
--   B. Selama Menunggu Pusat — cabang tetap melihat SKP, tetapi tidak bisa
--      mengunggah / menghapus dokumen klaim dan tidak bisa memindah status.
--   C. Petugas Pusat — tetap bisa mengunggah dokumen terkuncinya.
--   D. Tanpa petugas Pusat efektif — pengiriman ditolak.
--
-- Data uji diambil dari data nyata: satu akun distributor aktif yang boleh
-- bertindak atas sebuah SKP Sales/TM Disetujui/Berjalan, dan satu akun Pusat
-- aktif perusahaan itu (atau induknya) yang dijadikan petugas Pusat di dalam
-- transaksi. Bagian yang datanya tidak tersedia dilewati dengan notice.

begin;

do $$
begin
  if to_regprocedure('public.send_claim_to_pusat(uuid, uuid)') is null then
    raise exception 'GAGAL: migrasi 089_pusat_review_send.sql belum dijalankan — jalankan 088 lalu 089 dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  v_doc     uuid := (select id from public.claim_document_types
                      where lower(trim(name)) = 'surat pengantar klaim' limit 1);
  v_doc2    uuid;   -- jenis dokumen lain (tidak terkunci)
  v_admin   uuid := (select id from public.users where role in ('admin', 'superadmin') and is_active limit 1);
  v_finance uuid := (select id from public.users where role = 'finance' and is_active limit 1);
  v_cabang  uuid;   -- akun yang boleh bertindak atas SKP uji
  v_pusat   uuid;   -- akun Pusat yang ditunjuk sebagai petugas Pusat
  v_skp     uuid;
  v_status0 public.campaign_status;
  v_row     public.campaigns;
  v_file    uuid;
  v_caught  boolean;
  v_n       integer;
begin
  if v_doc is null or v_admin is null then
    raise notice 'DILEWATI: butuh jenis dokumen "Surat Pengantar Klaim" dan admin aktif';
    return;
  end if;
  select id into v_doc2 from public.claim_document_types where id <> v_doc order by sort_order, id limit 1;

  -- SKP biasa Disetujui/Berjalan + akun cabang/pusat yang boleh bertindak +
  -- akun Pusat lain (perusahaan SKP atau induknya) untuk dijadikan petugas.
  select c.id, c.status, h.id, p.id
    into v_skp, v_status0, v_cabang, v_pusat
    from public.campaigns c
    join public.departments dep on dep.id = c.department_id
    join public.distributors d on d.id = c.distributor_id
    join public.users h
      on h.role = 'distributor' and h.is_active
     and h.distributor_id = c.distributor_id
     and (h.distributor_scope = 'pusat' or h.region_id = c.region_id)
    join public.users p
      on p.role = 'distributor' and p.is_active and p.distributor_scope = 'pusat'
     and p.distributor_id in (c.distributor_id, d.parent_distributor_id)
     and p.id <> h.id
   where c.status in ('approved', 'ongoing')
     and c.is_national is not true
     and c.parent_campaign_id is null
     and lower(trim(dep.name)) in ('sales', 'trade marketing')
   order by (h.distributor_scope = 'pusat'), c.created_at desc
   limit 1;

  if v_skp is null then
    raise notice 'DILEWATI: butuh SKP Sales/TM Disetujui/Berjalan dengan akun distributor yang boleh bertindak dan akun Pusat lain di perusahaan itu / induknya';
    return;
  end if;

  -- Keadaan bersih: v_pusat satu-satunya pengunggah khusus, hanya untuk Surat
  -- Pengantar Klaim.
  delete from public.claim_document_type_uploaders where user_id is not null;
  delete from public.campaign_files where campaign_id = v_skp and document_type_id is not null;

  -- ============================================================
  -- D. Tanpa petugas Pusat efektif
  -- ============================================================
  if exists (select 1 from public.claim_pusat_officer_ids(v_skp)) then
    raise exception 'GAGAL: tanpa penunjukan, claim_pusat_officer_ids harus kosong';
  end if;
  v_caught := false;
  begin
    perform public.send_claim_to_pusat(v_skp, v_cabang);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Kirim ke Pusat tanpa petugas Pusat efektif harus ditolak'; end if;
  raise notice 'D LOLOS: tanpa petugas Pusat efektif, pengiriman ditolak';

  insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
  values (v_doc, v_pusat, v_admin);

  if not exists (select 1 from public.claim_pusat_officer_ids(v_skp) as ids(id) where ids.id = v_pusat) then
    raise exception 'GAGAL: akun Pusat yang ditunjuk harus menjadi petugas Pusat efektif SKP uji';
  end if;

  -- File dokumen cabang yang sudah ada sebelum dikirim (untuk uji hapus).
  if v_doc2 is not null then
    insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
    values (v_skp, 'cabang.pdf', 'tes/089-cabang.pdf', 'application/pdf', 1, v_cabang, v_doc2)
    returning id into v_file;
  end if;

  -- ============================================================
  -- A. Kirim ke Pusat
  -- ============================================================

  -- A1. Finance tidak boleh mengirim
  if v_finance is not null then
    v_caught := false;
    begin
      perform public.send_claim_to_pusat(v_skp, v_finance);
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: Finance tidak boleh mengirim klaim ke Pusat'; end if;
  end if;

  -- A2. cabang tidak bisa memindah status langsung (tanpa fungsi)
  perform set_config('request.jwt.claims', json_build_object('sub', v_cabang, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_cabang::text, true);
  if (select auth.uid()) is distinct from v_cabang then
    raise notice 'DILEWATI: tidak bisa menyamar sebagai pengguna di sesi ini (auth.uid() tidak mengikuti request.jwt.claims)';
    return;
  end if;
  set local role authenticated;
  v_n := 0;
  begin
    update public.campaigns set status = 'pusat_review', claim_submitted_by = v_cabang where id = v_skp;
    get diagnostics v_n = row_count;
  exception when others then v_n := 0;
  end;
  reset role;
  if v_n <> 0 then raise exception 'GAGAL: cabang tidak boleh memindah SKP ke Menunggu Pusat tanpa fungsi send_claim_to_pusat'; end if;

  -- A3. lewat fungsi (hak layanan: tanpa pengguna login)
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform public.send_claim_to_pusat(v_skp, v_cabang);

  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'pusat_review' then raise exception 'GAGAL: status harus Menunggu Pusat setelah dikirim'; end if;
  if v_row.pre_pusat_status is distinct from v_status0 then
    raise exception 'GAGAL: pre_pusat_status harus % (status asal), ternyata %', v_status0, v_row.pre_pusat_status;
  end if;
  if v_row.claim_submitted_by is distinct from v_cabang then
    raise exception 'GAGAL: pengirim harus tercatat sebagai pemegang klaim';
  end if;
  if not exists (
    select 1 from public.claim_events e
     where e.campaign_id = v_skp and e.action = 'sent_to_pusat' and e.actor_id = v_cabang
  ) then
    raise exception 'GAGAL: riwayat klaim harus mencatat sent_to_pusat';
  end if;

  -- A4. kirim kedua kali ditolak
  v_caught := false;
  begin
    perform public.send_claim_to_pusat(v_skp, v_cabang);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim yang sudah Menunggu Pusat tidak boleh dikirim lagi'; end if;

  raise notice 'A LOLOS: Kirim ke Pusat';

  -- ============================================================
  -- B. Cabang selama Menunggu Pusat
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_cabang, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_cabang::text, true);
  set local role authenticated;

  -- B1. SKP tetap terlihat
  select count(*) into v_n from public.campaigns where id = v_skp;
  if v_n <> 1 then reset role; raise exception 'GAGAL: cabang harus tetap melihat SKP berstatus Menunggu Pusat'; end if;

  if v_doc2 is not null then
    -- B2. upload dokumen cabang ditolak
    v_caught := false;
    begin
      insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
      values (v_skp, 'tes.pdf', 'tes/089-b2.pdf', 'application/pdf', 1, v_cabang, v_doc2);
    exception when insufficient_privilege then v_caught := true;
    end;
    if not v_caught then reset role; raise exception 'GAGAL: cabang tidak boleh mengunggah dokumen klaim selama Menunggu Pusat'; end if;

    -- B3. hapus file sendiri ditolak (0 baris)
    delete from public.campaign_files where id = v_file;
    get diagnostics v_n = row_count;
    if v_n <> 0 then reset role; raise exception 'GAGAL: cabang tidak boleh menghapus dokumen klaimnya selama Menunggu Pusat'; end if;
  end if;

  -- B4. cabang tidak bisa memindah status keluar dari Menunggu Pusat
  v_n := 0;
  begin
    update public.campaigns set status = 'ongoing' where id = v_skp;
    get diagnostics v_n = row_count;
  exception when others then v_n := 0;
  end;
  if v_n <> 0 then reset role; raise exception 'GAGAL: cabang tidak boleh memindah SKP keluar dari Menunggu Pusat'; end if;
  reset role;

  -- B5. Finance juga tidak (policy campaigns_update-nya tidak membatasi status)
  if v_finance is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', v_finance, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_finance::text, true);
    set local role authenticated;
    v_n := 0;
    begin
      update public.campaigns set status = 'claim_submitted' where id = v_skp;
      get diagnostics v_n = row_count;
    exception when others then v_n := 0;
    end;
    reset role;
    if v_n <> 0 then raise exception 'GAGAL: Finance tidak boleh memindah SKP keluar dari Menunggu Pusat'; end if;
  end if;

  raise notice 'B LOLOS: cabang terkunci selama Menunggu Pusat';

  -- ============================================================
  -- C. Petugas Pusat
  -- ============================================================
  perform set_config('request.jwt.claims', json_build_object('sub', v_pusat, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_pusat::text, true);
  set local role authenticated;

  if not public.claim_document_special_upload_open(v_skp, v_doc) then
    reset role; raise exception 'GAGAL: jendela Surat Pengantar Klaim harus terbuka bagi petugas Pusat selama Menunggu Pusat';
  end if;
  begin
    insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
    values (v_skp, 'surat.pdf', 'tes/089-c.pdf', 'application/pdf', 1, v_pusat, v_doc)
    returning id into v_file;
  exception when insufficient_privilege then
    reset role; raise exception 'GAGAL: petugas Pusat harus bisa mengunggah Surat Pengantar Klaim selama Menunggu Pusat';
  end;
  delete from public.campaign_files where id = v_file;
  get diagnostics v_n = row_count;
  if v_n <> 1 then reset role; raise exception 'GAGAL: petugas Pusat harus bisa menghapus Surat Pengantar Klaim miliknya selama Menunggu Pusat'; end if;

  reset role;
  raise notice 'C LOLOS: petugas Pusat tetap bisa mengunggah dokumen terkuncinya';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Alur Klaim via Pusat Fase 2 (089)'; end $$;

rollback;
