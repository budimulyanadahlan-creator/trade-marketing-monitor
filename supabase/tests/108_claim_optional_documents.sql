-- Tes Aktivitas Klaim Fase 7 (migrasi 108). Jalankan di SQL editor Supabase
-- SETELAH migrasi 108. Semua perubahan di-rollback; gagal = exception
-- "GAGAL: ...", sukses = notice "SEMUA LOLOS".
--
-- Menguji: dokumen opsional kosong tidak menahan Approve Klaim, yang ada
-- filenya atau pernah diminta revisi menahan sampai di-Accept, item wajib dan
-- klaim tanpa item tetap menahan, sifat item tidak ikut Master Data, penanda
-- revisi pada penerusan ulang dan siklus baru, serta jalan pintas admin.

begin;

do $$
begin
  if to_regprocedure('public.claim_approval_blocked(uuid)') is null then
    raise exception 'GAGAL: migrasi 108_claim_optional_documents.sql belum dijalankan — jalankan migrasi itu dulu, baru tes ini';
  end if;
end
$$;

-- Mencoba Approve Klaim lalu membatalkannya. Hasil: null = diterima, selain
-- itu pesan penolakannya.
create function pg_temp.tes108_approve(p_id uuid) returns text
language plpgsql as $$
begin
  update public.campaigns set status = 'claim_verified' where id = p_id;
  raise exception 'TES108_DITERIMA';
exception when others then
  return nullif(sqlerrm, 'TES108_DITERIMA');
end;
$$;

do $$
declare
  c_blocked  constant text := 'Approve Klaim hanya dapat dilakukan setelah semua item%';
  v_today    date := (now() at time zone 'Asia/Jakarta')::date;
  v_admin    uuid;
  v_creator  uuid;
  v_dept     uuid;
  v_region   uuid;
  v_brand    uuid;
  v_pusat    public.users;
  v_surat    uuid := (select id from public.claim_document_types
                       where lower(trim(name)) = 'surat pengantar klaim' limit 1);
  v_wajib    uuid;
  v_vat      uuid;
  v_act      uuid;
  v_cat      uuid;
  v_skp      uuid;
  v_kosong   uuid;
  v_file     uuid;
  v_row      public.claim_item_verifications;
  v_msg      text;
begin
  select id into v_admin from public.users
   where role::text in ('admin', 'superadmin') and is_active order by id limit 1;
  select u.id, u.department_id, u.region_id into v_creator, v_dept, v_region
    from public.users u
    join public.departments d on d.id = u.department_id and lower(trim(d.name)) = 'sales'
   where u.role = 'user' and u.is_active and u.region_id is not null
   order by u.id limit 1;
  select u.* into v_pusat from public.users u
   where u.role::text = 'distributor' and u.is_active
     and u.distributor_id is not null and u.distributor_scope = 'pusat'
   order by u.id limit 1;
  select id into v_brand from public.brands limit 1;
  if v_admin is null or v_creator is null or v_pusat.id is null or v_surat is null then
    raise exception 'GAGAL: butuh akun admin, Sales, dan Pusat distributor aktif serta jenis dokumen Surat Pengantar Klaim untuk diuji';
  end if;

  -- Tanpa pengguna login = hak layanan (cara aplikasi memanggil fungsi klaim).
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  delete from public.claim_document_type_uploaders where document_type_id = v_surat;
  insert into public.claim_document_type_uploaders (document_type_id, user_id, created_by)
  values (v_surat, v_pusat.id, v_admin);

  insert into public.claim_document_types (name, sort_order) values ('TES 108 Wajib', 991) returning id into v_wajib;
  insert into public.claim_document_types (name, sort_order) values ('TES 108 VAT', 992) returning id into v_vat;
  insert into public.claim_activities (name, sort_order) values ('TES 108', 991) returning id into v_act;
  insert into public.promotion_categories (name, type, account_code)
    select 'TES 108 Kategori', type, 'TES' from public.promotion_categories limit 1 returning id into v_cat;
  insert into public.claim_activity_categories (promotion_category_id, claim_activity_id) values (v_cat, v_act);
  insert into public.claim_activity_documents (claim_activity_id, document_type_id, is_required) values
    (v_act, v_wajib, true), (v_act, v_vat, false);

  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, promotion_category_id, claim_activity_id,
    requested_budget, status, created_by, skp_number
  ) values (
    'TES 108 utama', v_dept, v_brand, v_region, v_pusat.distributor_id, v_cat, v_act,
    5000000, 'approved', v_creator, 'TES-108-1'
  ) returning id into v_skp;
  insert into public.campaigns (
    name, department_id, brand_id, region_id, distributor_id, promotion_category_id, claim_activity_id,
    requested_budget, status, created_by, skp_number
  ) values (
    'TES 108 tanpa item', v_dept, v_brand, v_region, v_pusat.distributor_id, v_cat, v_act,
    5000000, 'approved', v_creator, 'TES-108-2'
  ) returning id into v_kosong;

  -- ============================================================
  -- 1. Opsional kosong: Teruskan dan Approve tidak tertahan
  -- ============================================================
  perform public.send_claim_to_pusat(v_skp, v_admin);
  perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-108', 1000, v_today);

  if coalesce(pg_temp.tes108_approve(v_skp), '') not like c_blocked then
    raise exception 'GAGAL: Approve harus ditolak selama item wajib belum di-Accept';
  end if;
  update public.claim_item_verifications set status = 'accepted'
   where campaign_id = v_skp and item_type = 'document' and is_required;
  if coalesce(pg_temp.tes108_approve(v_skp), '') not like c_blocked then
    raise exception 'GAGAL: Approve harus ditolak selama item nominal belum di-Accept';
  end if;
  update public.claim_item_verifications set status = 'accepted'
   where campaign_id = v_skp and item_type = 'amount';
  v_msg := pg_temp.tes108_approve(v_skp);
  if v_msg is not null then
    raise exception 'GAGAL: dokumen opsional tanpa file tidak boleh menahan Approve (%)', v_msg;
  end if;
  raise notice 'LOLOS: dokumen opsional kosong tidak menahan, item wajib dan nominal menahan';

  -- ============================================================
  -- 2. Sifat item tidak ikut perubahan Master Data
  -- ============================================================
  update public.claim_activity_documents set is_required = not is_required where claim_activity_id = v_act;
  if exists (select 1 from public.claim_item_verifications
              where campaign_id = v_skp and document_type_id = v_vat and is_required)
     or exists (select 1 from public.claim_item_verifications
                 where campaign_id = v_skp and document_type_id = v_wajib and not is_required)
     or pg_temp.tes108_approve(v_skp) is not null then
    raise exception 'GAGAL: sifat wajib/opsional klaim di Finance tidak boleh berubah saat Master Data diubah';
  end if;
  update public.claim_activity_documents set is_required = not is_required where claim_activity_id = v_act;
  raise notice 'LOLOS: perubahan Master Data tidak mengubah klaim di Finance';

  -- ============================================================
  -- 3. Opsional yang ada filenya harus di-Accept
  -- ============================================================
  insert into public.campaign_files (campaign_id, file_name, file_url, file_type, file_size, uploaded_by, document_type_id)
  values (v_skp, 'vat.pdf', 'tes/108-vat.pdf', 'application/pdf', 1, v_pusat.id, v_vat)
  returning id into v_file;
  if coalesce(pg_temp.tes108_approve(v_skp), '') not like c_blocked then
    raise exception 'GAGAL: dokumen opsional yang ada filenya harus menahan sampai di-Accept';
  end if;
  update public.claim_item_verifications set status = 'accepted'
   where campaign_id = v_skp and document_type_id = v_vat;
  if pg_temp.tes108_approve(v_skp) is not null then
    raise exception 'GAGAL: dokumen opsional yang sudah di-Accept tidak boleh menahan';
  end if;
  update public.claim_item_verifications set status = 'pending'
   where campaign_id = v_skp and document_type_id = v_vat;
  delete from public.campaign_files where id = v_file;
  if pg_temp.tes108_approve(v_skp) is not null then
    raise exception 'GAGAL: tanpa file dan tanpa permintaan revisi, dokumen opsional tidak boleh menahan';
  end if;
  raise notice 'LOLOS: dokumen opsional yang ada filenya harus di-Accept';

  -- ============================================================
  -- 4. Opsional yang diminta revisi menahan sampai di-Accept
  -- ============================================================
  update public.claim_item_verifications set status = 'revision_requested', note = 'toko PKP'
   where campaign_id = v_skp and document_type_id = v_vat;
  if coalesce(pg_temp.tes108_approve(v_skp), '') not like c_blocked then
    raise exception 'GAGAL: dokumen opsional yang diminta revisi harus menahan';
  end if;
  -- File perbaikan diunggah (item kembali menunggu) lalu dihapus lagi
  update public.claim_item_verifications set status = 'pending', note = null
   where campaign_id = v_skp and document_type_id = v_vat;
  if coalesce(pg_temp.tes108_approve(v_skp), '') not like c_blocked then
    raise exception 'GAGAL: dokumen opsional yang pernah diminta revisi harus tetap menahan tanpa file';
  end if;

  -- Ditarik ke Pusat lalu diteruskan lagi: penanda bertahan
  perform public.pull_claim_back_to_pusat(v_skp, v_pusat.id);
  perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-108', 1000, v_today);
  if coalesce(pg_temp.tes108_approve(v_skp), '') not like c_blocked then
    raise exception 'GAGAL: permintaan revisi harus tetap berlaku setelah klaim diteruskan ulang';
  end if;

  -- Di-Accept tanpa file (toko terkonfirmasi non-PKP)
  update public.claim_item_verifications set status = 'accepted'
   where campaign_id = v_skp and document_type_id = v_vat;
  v_msg := pg_temp.tes108_approve(v_skp);
  if v_msg is not null then
    raise exception 'GAGAL: dokumen opsional yang di-Accept tanpa file tidak boleh menahan (%)', v_msg;
  end if;
  raise notice 'LOLOS: permintaan revisi atas dokumen opsional menahan sampai di-Accept';

  -- ============================================================
  -- 5. Siklus baru setelah Dibayar: penanda mulai dari nol
  -- ============================================================
  update public.campaigns set status = 'paid', paid_at = now() where id = v_skp;
  perform public.send_claim_to_pusat(v_skp, v_admin);
  perform public.forward_claim_to_finance(v_skp, v_pusat.id, 'INV-108-2', 2000, v_today);
  select * into v_row from public.claim_item_verifications
   where campaign_id = v_skp and document_type_id = v_vat;
  if v_row.status is distinct from 'pending' or v_row.is_required is distinct from false
     or v_row.revision_requested_before is distinct from false then
    raise exception 'GAGAL: siklus baru harus memulai item opsional tanpa penanda revisi';
  end if;
  raise notice 'LOLOS: siklus baru memulai penanda dari nol';

  -- ============================================================
  -- 6. Klaim tanpa item: Approve ditolak, jalan pintas admin tetap ada
  -- ============================================================
  update public.campaigns
     set status = 'claim_submitted', claim_amount = 1000, claim_submitted_at = now()
   where id = v_kosong;
  if coalesce(pg_temp.tes108_approve(v_kosong), '') not like c_blocked then
    raise exception 'GAGAL: klaim tanpa item verifikasi tidak boleh di-Approve';
  end if;
  update public.campaigns set status = 'paid', paid_at = now() where id = v_kosong;
  if (select status from public.campaigns where id = v_kosong) <> 'paid' then
    raise exception 'GAGAL: Tandai Dibayar langsung dari Klaim Diajukan (admin) tidak boleh ikut tertahan';
  end if;
  raise notice 'LOLOS: klaim tanpa item';

  -- ============================================================
  -- 7. Hak akses
  -- ============================================================
  if has_function_privilege('authenticated', 'public.claim_approval_blocked(uuid)', 'execute')
     or has_function_privilege('anon', 'public.claim_approval_blocked(uuid)', 'execute') then
    raise exception 'GAGAL: claim_approval_blocked hanya boleh dipanggil hak layanan';
  end if;
  raise notice 'LOLOS: hak akses fungsi';

  raise notice 'SEMUA LOLOS';
end
$$;

rollback;
