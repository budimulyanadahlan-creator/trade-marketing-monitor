-- Tes Alur Klaim via Pusat Fase 4 (migrasi 091). Jalankan di SQL editor
-- Supabase SETELAH migrasi 091. Semua perubahan di-rollback; gagal =
-- exception "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji (skenario yang sama dengan lib/claim-flow-route.test.ts):
--   A. Kembalikan ke Cabang — pelaku, catatan wajib, status pulih, catatan
--      tersimpan, riwayat.
--   B. Kirim ulang mengosongkan catatan Pusat.
--   C. Tarik Kembali — hanya pengirim atau admin, hanya selama Menunggu Pusat.
--   D. Status semula Berjalan dipulihkan sebagai Berjalan.
--   E. Cabang tidak bisa memindah status / mengubah catatan tanpa fungsi.
--
-- Data uji diambil dari data nyata seperti tes 090: SKP Sales/TM Disetujui
-- dengan akun cabang yang boleh bertindak dan akun Pusat yang dijadikan
-- petugas Pusat di dalam transaksi. Bagian yang datanya tidak tersedia
-- dilewati dengan notice.

begin;

do $$
begin
  if to_regprocedure('public.return_claim_to_cabang(uuid, uuid, text)') is null
     or to_regprocedure('public.withdraw_claim_from_pusat(uuid, uuid)') is null then
    raise exception 'GAGAL: migrasi 091_pusat_return_withdraw.sql belum dijalankan — jalankan dulu, baru tes ini';
  end if;
end
$$;

do $$
declare
  v_doc     uuid := (select id from public.claim_document_types
                      where lower(trim(name)) = 'surat pengantar klaim' limit 1);
  v_admin   uuid := (select id from public.users where role in ('admin', 'superadmin') and is_active limit 1);
  v_finance uuid := (select id from public.users where role = 'finance' and is_active limit 1);
  v_cabang  uuid;
  v_rekan   uuid;
  v_pusat   uuid;
  v_skp     uuid;
  v_row     public.campaigns;
  v_status  public.campaign_status;
  v_caught  boolean;
  v_n       integer;
begin
  if v_doc is null or v_admin is null then
    raise notice 'DILEWATI: butuh jenis dokumen "Surat Pengantar Klaim" dan admin aktif';
    return;
  end if;

  -- SKP biasa Disetujui + akun cabang yang boleh bertindak (bukan Pusat) +
  -- akun Pusat untuk dijadikan petugas.
  select c.id, h.id, p.id
    into v_skp, v_cabang, v_pusat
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
     and lower(trim(dep.name)) in ('sales', 'trade marketing')
   order by c.created_at desc
   limit 1;

  if v_skp is null then
    raise notice 'DILEWATI: butuh SKP Sales/TM Disetujui dengan akun cabang yang boleh bertindak dan akun Pusat di perusahaan itu / induknya';
    return;
  end if;

  -- Rekan cabang seregion (boleh bertindak, tetapi bukan pengirim) — opsional.
  select u.id into v_rekan
    from public.users u
    join public.campaigns c on c.id = v_skp
   where u.role = 'distributor' and u.is_active
     and u.distributor_id = c.distributor_id
     and u.distributor_scope is distinct from 'pusat'
     and u.region_id = c.region_id
     and u.id not in (v_cabang, v_pusat)
   limit 1;

  -- Keadaan bersih: hanya v_pusat petugas Pusat.
  delete from public.claim_document_type_uploaders where document_type_id = v_doc;
  insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
  values (v_doc, v_pusat, v_admin);

  -- Tanpa pengguna login = hak layanan.
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  -- Belum Menunggu Pusat → Kembalikan dan Tarik ditolak.
  v_caught := false;
  begin
    perform public.return_claim_to_cabang(v_skp, v_pusat, 'Faktur kurang');
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Kembalikan hanya dari Menunggu Pusat'; end if;
  v_caught := false;
  begin
    perform public.withdraw_claim_from_pusat(v_skp, v_cabang);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Tarik Kembali hanya dari Menunggu Pusat'; end if;

  perform public.send_claim_to_pusat(v_skp, v_cabang);

  -- ============================================================
  -- A. Kembalikan ke Cabang
  -- ============================================================
  -- A1. cabang pengirim bukan petugas Pusat
  v_caught := false;
  begin
    perform public.return_claim_to_cabang(v_skp, v_cabang, 'Faktur kurang');
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: cabang tidak boleh mengembalikan klaim'; end if;

  -- A2. Finance tidak boleh mengembalikan
  if v_finance is not null then
    v_caught := false;
    begin
      perform public.return_claim_to_cabang(v_skp, v_finance, 'Faktur kurang');
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: Finance tidak boleh mengembalikan klaim'; end if;
  end if;

  -- A3. catatan kosong / hanya spasi / terlalu panjang
  v_caught := false;
  begin
    perform public.return_claim_to_cabang(v_skp, v_pusat, null);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: Kembalikan tanpa catatan harus ditolak'; end if;
  v_caught := false;
  begin
    perform public.return_claim_to_cabang(v_skp, v_pusat, '    ');
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: catatan berisi spasi saja harus ditolak'; end if;
  v_caught := false;
  begin
    perform public.return_claim_to_cabang(v_skp, v_pusat, repeat('x', 1001));
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: catatan lebih dari 1.000 karakter harus ditolak'; end if;

  if (select status from public.campaigns where id = v_skp) <> 'pusat_review' then
    raise exception 'GAGAL: penolakan tidak boleh mengubah status';
  end if;

  -- A4. petugas Pusat mengembalikan dengan catatan
  v_status := public.return_claim_to_cabang(v_skp, v_pusat, '  Faktur Pajak belum ada  ');
  select * into v_row from public.campaigns where id = v_skp;
  if v_status <> 'approved' or v_row.status <> 'approved' then
    raise exception 'GAGAL: status harus pulih ke Disetujui setelah dikembalikan';
  end if;
  if v_row.pusat_return_note is distinct from 'Faktur Pajak belum ada' then
    raise exception 'GAGAL: catatan Pusat harus tersimpan (dirapikan dari spasi di tepinya)';
  end if;
  if v_row.pre_pusat_status is not null then
    raise exception 'GAGAL: pre_pusat_status harus dikosongkan setelah dikembalikan';
  end if;
  if v_row.claim_submitted_by is distinct from v_cabang then
    raise exception 'GAGAL: pengirim klaim harus tetap tercatat setelah dikembalikan';
  end if;
  if not exists (
    select 1 from public.claim_events e
     where e.campaign_id = v_skp and e.action = 'returned_to_cabang'
       and e.actor_id = v_pusat and e.note = 'Faktur Pajak belum ada'
  ) then
    raise exception 'GAGAL: riwayat klaim harus mencatat returned_to_cabang beserta catatannya';
  end if;

  -- A5. sudah dikembalikan → tidak bisa dikembalikan lagi
  v_caught := false;
  begin
    perform public.return_claim_to_cabang(v_skp, v_pusat, 'Lagi');
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim yang sudah dikembalikan tidak boleh dikembalikan lagi'; end if;
  raise notice 'A LOLOS: Kembalikan ke Cabang';

  -- ============================================================
  -- B. Kirim ulang mengosongkan catatan Pusat
  -- ============================================================
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  select * into v_row from public.campaigns where id = v_skp;
  if v_row.status <> 'pusat_review' or v_row.pusat_return_note is not null
     or v_row.pre_pusat_status is distinct from 'approved' then
    raise exception 'GAGAL: kirim ulang harus mengosongkan catatan Pusat dan mencatat status asal lagi';
  end if;
  raise notice 'B LOLOS: catatan Pusat hilang setelah dikirim ulang';

  -- ============================================================
  -- C. Tarik Kembali
  -- ============================================================
  -- C1. petugas Pusat (bukan pengirim) tidak menarik — ia memakai Kembalikan
  v_caught := false;
  begin
    perform public.withdraw_claim_from_pusat(v_skp, v_pusat);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: petugas Pusat yang bukan pengirim tidak boleh menarik klaim'; end if;

  -- C2. rekan cabang seregion bukan pengirim
  if v_rekan is not null then
    v_caught := false;
    begin
      perform public.withdraw_claim_from_pusat(v_skp, v_rekan);
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: rekan cabang yang bukan pengirim tidak boleh menarik klaim'; end if;
  else
    raise notice 'C2 DILEWATI: tidak ada rekan cabang seregion untuk SKP uji';
  end if;

  -- C3. Finance tidak boleh menarik
  if v_finance is not null then
    v_caught := false;
    begin
      perform public.withdraw_claim_from_pusat(v_skp, v_finance);
    exception when others then v_caught := true;
    end;
    if not v_caught then raise exception 'GAGAL: Finance tidak boleh menarik klaim'; end if;
  end if;

  -- C4. pengirim menarik klaimnya
  v_status := public.withdraw_claim_from_pusat(v_skp, v_cabang);
  select * into v_row from public.campaigns where id = v_skp;
  if v_status <> 'approved' or v_row.status <> 'approved' then
    raise exception 'GAGAL: status harus pulih ke Disetujui setelah ditarik';
  end if;
  if v_row.pre_pusat_status is not null or v_row.pusat_return_note is not null then
    raise exception 'GAGAL: setelah ditarik, status asal dan catatan Pusat harus kosong';
  end if;
  if not exists (
    select 1 from public.claim_events e
     where e.campaign_id = v_skp and e.action = 'withdrawn'
       and e.actor_id = v_cabang and e.note is not null
  ) then
    raise exception 'GAGAL: riwayat klaim harus mencatat withdrawn beserta pelaku dan tahap asalnya';
  end if;

  -- C5. sudah ditarik → tidak bisa ditarik lagi
  v_caught := false;
  begin
    perform public.withdraw_claim_from_pusat(v_skp, v_cabang);
  exception when others then v_caught := true;
  end;
  if not v_caught then raise exception 'GAGAL: klaim yang sudah ditarik tidak boleh ditarik lagi'; end if;

  -- C6. admin menarik klaim mana pun
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  perform public.withdraw_claim_from_pusat(v_skp, v_admin);
  if (select status from public.campaigns where id = v_skp) <> 'approved' then
    raise exception 'GAGAL: admin harus bisa menarik klaim yang menunggu Pusat';
  end if;
  raise notice 'C LOLOS: Tarik Kembali';

  -- ============================================================
  -- D. Status semula Berjalan dipulihkan sebagai Berjalan
  -- ============================================================
  update public.campaigns set status = 'ongoing' where id = v_skp;
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  perform public.return_claim_to_cabang(v_skp, v_admin, 'Dikembalikan admin');
  if (select status from public.campaigns where id = v_skp) <> 'ongoing' then
    raise exception 'GAGAL: klaim yang dikirim dari Berjalan harus pulih ke Berjalan';
  end if;
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  perform public.withdraw_claim_from_pusat(v_skp, v_cabang);
  if (select status from public.campaigns where id = v_skp) <> 'ongoing' then
    raise exception 'GAGAL: klaim yang ditarik harus pulih ke Berjalan';
  end if;
  raise notice 'D LOLOS: status semula dipulihkan apa adanya';

  -- ============================================================
  -- E. Tanpa fungsi: cabang tidak bisa memindah status / mengubah catatan
  -- ============================================================
  perform public.send_claim_to_pusat(v_skp, v_cabang);
  perform set_config('request.jwt.claims', json_build_object('sub', v_cabang, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_cabang::text, true);
  if (select auth.uid()) is distinct from v_cabang then
    raise notice 'E DILEWATI: tidak bisa menyamar sebagai pengguna di sesi ini (auth.uid() tidak mengikuti request.jwt.claims)';
    return;
  end if;
  set local role authenticated;
  v_n := 0;
  begin
    update public.campaigns set status = 'ongoing' where id = v_skp;
    get diagnostics v_n = row_count;
  exception when others then v_n := 0;
  end;
  if v_n <> 0 then
    reset role;
    raise exception 'GAGAL: cabang tidak boleh memindah status dari Menunggu Pusat tanpa fungsi';
  end if;
  v_n := 0;
  begin
    update public.campaigns set pusat_return_note = 'diubah cabang' where id = v_skp;
    get diagnostics v_n = row_count;
  exception when others then v_n := 0;
  end;
  v_caught := false;
  begin
    perform public.withdraw_claim_from_pusat(v_skp, v_cabang);
  exception when others then v_caught := true;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if v_n <> 0 then raise exception 'GAGAL: cabang tidak boleh mengubah catatan Pusat langsung'; end if;
  if not v_caught then raise exception 'GAGAL: fungsi Tarik Kembali tidak boleh dipanggil langsung oleh pengguna login'; end if;
  if (select status from public.campaigns where id = v_skp) <> 'pusat_review' then
    raise exception 'GAGAL: percobaan langsung tidak boleh mengubah status';
  end if;
  raise notice 'E LOLOS: perpindahan hanya lewat fungsi berhak layanan';
end
$$;

do $$ begin raise notice 'SEMUA LOLOS: Alur Klaim via Pusat Fase 4 (091)'; end $$;

rollback;
