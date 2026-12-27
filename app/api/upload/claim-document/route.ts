import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { compressImageIfNeeded } from "@/lib/image-compress";
import { markChecklistFulfilled } from "@/lib/claim-checklist-sync";
import { resetClaimItemToPending } from "@/lib/claim-item-verifications";
import {
  DISTRIBUTOR_GUARD_MESSAGES,
  claimHolderActionError,
  distributorActionDenial,
} from "@/lib/distributor-campaign-guard";
import {
  effectiveSpecialUploaderIds,
  specialDocumentUploadError,
  specialDocumentWindowError,
  specialUploaderReachError,
} from "@/lib/claim-document-uploaders";
import { fetchAppointedUploadersByDocType } from "@/lib/claim-document-uploaders-data";
import { pusatCompletionOpen, pusatReviewBranchLockError } from "@/lib/claim-flow-route";
import { fetchMayPusatComplete } from "@/lib/claim-flow-route-data";
import { nationalParentActivityError } from "@/lib/national-skp";
import { UPLOAD_MAX_LABEL, UPLOAD_MAX_SIZE } from "@/lib/upload-limits";
import type { CampaignStatus } from "@/types/database";

const ALLOWED_TYPES = ["application/pdf", "image/jpeg", "image/jpg", "image/png"];
const EDITABLE_STATUSES: CampaignStatus[] = ["approved", "ongoing"];
const DISTRIBUTOR_ONLY_ERROR = "Hanya distributor yang dapat mengupload dokumen klaim";

// Upload a claim document for one checklist item. Distributor-only —
// mirrors CHECKLIST_EDITABLE_STATUSES in app/actions/claim-checklist.ts.
//
// Pengunggah Khusus Fase 2: jenis dokumen yang punya pengunggah khusus
// efektif pada SKP ini "terkunci" — hanya akun yang ditunjuk yang boleh
// mengunggahnya, plus admin/superadmin sebagai jalan terakhir (satu-satunya
// kasus non-distributor boleh memakai endpoint ini).
//
// Fase 3: pengunggah khusus efektif menjangkau SKP anak perusahaan dan klaim
// turunan SKP Nasional milik akun lain, walau akses SKP-nya hanya lihat.
// Tulisannya tetap lewat klien akun itu sendiri — policy RLS migrasi 084
// yang membukakan jalan untuk file dan checklist dokumen terkuncinya.
//
// Fase 4: untuk item terkunci, jendela statusnya Disetujui / Berjalan, dan
// Klaim Diajukan selama item verifikasinya belum Accept (migrasi 085). Item
// tidak terkunci tetap memakai aturan lama (pemegang klaim, saat revisi).
//
// Aktivitas Klaim Fase 9: jenis dokumen bertanda "boleh dilengkapi Pusat" juga
// terbuka bagi petugas Pusat efektif SKP itu selama Menunggu Pusat, dan saat
// itemnya diminta revisi (policy migrasi 110).
export async function POST(request: NextRequest) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from("users")
    .select("role, is_active, distributor_id, distributor_scope, region_id")
    .eq("id", user.id)
    .single();

  if (!profile?.is_active) {
    return NextResponse.json({ error: "Akun tidak aktif" }, { status: 403 });
  }
  const isAdmin = profile.role === "admin" || profile.role === "superadmin";
  if (profile.role !== "distributor" && !isAdmin) {
    return NextResponse.json({ error: DISTRIBUTOR_ONLY_ERROR }, { status: 403 });
  }

  const formData = await request.formData();
  const file = formData.get("file") as File | null;
  const campaignId = formData.get("campaign_id") as string | null;
  const documentTypeId = formData.get("document_type_id") as string | null;

  if (!file) {
    return NextResponse.json({ error: "File tidak ditemukan" }, { status: 400 });
  }
  if (!campaignId) {
    return NextResponse.json({ error: "Campaign ID diperlukan" }, { status: 400 });
  }
  if (!documentTypeId) {
    return NextResponse.json({ error: "Jenis dokumen klaim diperlukan" }, { status: 400 });
  }

  if (!ALLOWED_TYPES.includes(file.type)) {
    return NextResponse.json(
      { error: "Format file tidak didukung. Gunakan PDF, JPG, atau PNG." },
      { status: 400 }
    );
  }

  // Sama dengan batas Vercel: file yang lebih besar tidak akan pernah sampai
  // ke sini di production, jadi tolak sebelum kompresi dengan pesan jelas.
  if (file.size > UPLOAD_MAX_SIZE) {
    return NextResponse.json({ error: `Ukuran file maksimal ${UPLOAD_MAX_LABEL}.` }, { status: 400 });
  }

  // RLS (campaigns_select_distributor) gates this to campaigns the
  // distributor is allowed to see at all; status is checked explicitly
  // below since the select policy also allows paid/completed for viewing.
  const { data: campaign } = await supabase
    .from("campaigns")
    .select(
      "id, status, distributor_id, region_id, claim_submitted_by, is_national, parent_campaign_id, claim_owner_id, distributor:distributors(parent_distributor_id)"
    )
    .eq("id", campaignId)
    .single();

  if (!campaign) {
    return NextResponse.json(
      { error: "SKP tidak ditemukan atau Anda tidak memiliki akses." },
      { status: 403 }
    );
  }

  // SKP induk nasional tidak menerima dokumen klaim — diunggah di klaim turunan.
  const nationalError = nationalParentActivityError(campaign);
  if (nationalError) {
    return NextResponse.json({ error: nationalError }, { status: 403 });
  }

  const distributorParentId =
    (campaign as unknown as { distributor?: { parent_distributor_id: string | null } | null })
      .distributor?.parent_distributor_id ?? null;

  // Item terkunci: hanya pengunggah khusus efektif (atau admin). Daftar
  // efektif kosong → aturan lama, dan admin kembali tidak punya akses.
  const adminClient = createAdminClient();
  const appointed = await fetchAppointedUploadersByDocType(adminClient, [documentTypeId]);
  const effectiveUploaderIds = effectiveSpecialUploaderIds(
    { distributor_id: campaign.distributor_id ?? null, distributor_parent_id: distributorParentId },
    appointed.get(documentTypeId) ?? []
  );

  // Hanya dicari pada status yang bisa membukanya; di status lain petugas
  // Pusat mengikuti aturan akses biasa.
  const isPusatCompleter =
    profile.role === "distributor" &&
    effectiveUploaderIds.length === 0 &&
    (campaign.status === "pusat_review" || campaign.status === "claim_submitted") &&
    (await fetchMayPusatComplete(adminClient, {
      actorId: user.id,
      documentTypeId,
      campaign: {
        distributor_id: campaign.distributor_id ?? null,
        distributor_parent_id: distributorParentId,
      },
    }));

  // Akses SKP. Aturan biasa: harus boleh bertindak. Pengunggah Khusus Fase 3:
  // pengunggah khusus efektif dokumen INI juga menjangkau SKP yang hanya bisa
  // ia lihat (anak perusahaan, klaim turunan milik akun lain) — untuk dokumen
  // lain di SKP yang sama ia tetap ditolak.
  const denial = distributorActionDenial(
    {
      distributor_id: campaign.distributor_id ?? null,
      region_id: campaign.region_id ?? null,
      distributor_parent_id: distributorParentId,
      parent_campaign_id: campaign.parent_campaign_id ?? null,
      claim_owner_id: campaign.claim_owner_id ?? null,
      status: campaign.status,
    },
    {
      id: user.id,
      role: profile.role,
      distributor_id: profile.distributor_id ?? null,
      distributor_scope: profile.distributor_scope ?? null,
      region_id: profile.region_id ?? null,
    }
  );
  const isSpecialUploader = !isAdmin && effectiveUploaderIds.includes(user.id);
  const accessError = isSpecialUploader || isPusatCompleter
    ? specialUploaderReachError(denial, {
        parent_campaign_id: campaign.parent_campaign_id ?? null,
        status: campaign.status,
      })
    : denial
      ? DISTRIBUTOR_GUARD_MESSAGES[denial]
      : null;
  if (accessError) {
    return NextResponse.json({ error: accessError }, { status: 403 });
  }

  if (isAdmin && effectiveUploaderIds.length === 0) {
    return NextResponse.json({ error: DISTRIBUTOR_ONLY_ERROR }, { status: 403 });
  }
  const specialError = specialDocumentUploadError(
    { id: user.id, role: profile.role },
    effectiveUploaderIds
  );
  if (specialError) {
    return NextResponse.json({ error: specialError }, { status: 403 });
  }
  // Admin tidak punya policy RLS tulis untuk file/checklist klaim; setelah
  // lolos pengaman di atas, tulisannya lewat klien sistem.
  const writeClient = isAdmin ? adminClient : supabase;

  // Phase 3 (Loop Revisi): once a claim is submitted, re-upload is only
  // allowed for the one item finance sent back for revision — everything
  // else (accepted or still-pending items) stays locked until Approve or
  // Batalkan Pengajuan.
  const isClaimSubmitted = campaign.status === "claim_submitted";
  // Pengunggah Khusus Fase 4: siapa pun yang lolos sampai sini untuk item
  // TERKUNCI adalah pengunggah khusus efektif atau admin. Mereka memakai
  // jendela status sendiri — sesudah klaim diajukan tetap boleh selama item
  // belum Accept, tanpa kunci pemegang klaim.
  const isLockedItem = effectiveUploaderIds.length > 0;
  // true = upload ini memperbaiki item yang diminta revisi → kembali pending.
  let isRevisionUpload = false;

  if (isLockedItem) {
    let itemStatus: string | null = null;
    if (isClaimSubmitted) {
      const { data: item } = await supabase
        .from("claim_item_verifications")
        .select("id, status")
        .eq("campaign_id", campaignId)
        .eq("item_type", "document")
        .eq("document_type_id", documentTypeId)
        .maybeSingle();
      itemStatus = item?.status ?? null;
    }
    const windowError = specialDocumentWindowError(campaign.status, itemStatus);
    if (windowError) {
      return NextResponse.json({ error: windowError }, { status: 400 });
    }
    isRevisionUpload = isClaimSubmitted && itemStatus === "revision_requested";
  } else if (isPusatCompleter && pusatCompletionOpen(campaign.status, null)) {
    // Menunggu Pusat: petugas Pusat melengkapi dokumen cabang yang bertanda.
  } else if (!EDITABLE_STATUSES.includes(campaign.status as CampaignStatus) && !isClaimSubmitted) {
    return NextResponse.json(
      {
        // Alur Klaim via Pusat Fase 2: selama Menunggu Pusat dokumen cabang
        // terkunci (RLS campaign_files_insert_distributor juga menolaknya).
        error:
          pusatReviewBranchLockError(campaign.status) ??
          "Dokumen klaim hanya dapat diupload saat SKP berstatus Approved atau Ongoing",
      },
      { status: 400 }
    );
  } else if (isClaimSubmitted) {
    isRevisionUpload = true;
    // Fase 9: upload revisi hanya untuk pemegang klaim — dan petugas Pusat
    // untuk dokumen yang boleh ia lengkapi.
    const holderError = isPusatCompleter
      ? null
      : claimHolderActionError(
          { id: user.id, role: profile.role },
          { status: campaign.status, claim_submitted_by: campaign.claim_submitted_by ?? null }
        );
    if (holderError) {
      return NextResponse.json({ error: holderError }, { status: 403 });
    }

    const { data: item } = await supabase
      .from("claim_item_verifications")
      .select("id, status")
      .eq("campaign_id", campaignId)
      .eq("item_type", "document")
      .eq("document_type_id", documentTypeId)
      .maybeSingle();

    if (!item || item.status !== "revision_requested") {
      return NextResponse.json(
        {
          error:
            "Dokumen ini hanya dapat diupload ulang saat finance memintanya direvisi",
        },
        { status: 400 }
      );
    }
  }

  const { data: docType } = await supabase
    .from("claim_document_types")
    .select("id")
    .eq("id", documentTypeId)
    .single();

  if (!docType) {
    return NextResponse.json({ error: "Jenis dokumen klaim tidak ditemukan" }, { status: 400 });
  }

  const arrayBuffer = await file.arrayBuffer();
  const originalBuffer = Buffer.from(arrayBuffer);

  let processed;
  try {
    processed = await compressImageIfNeeded(originalBuffer, file.type);
  } catch {
    return NextResponse.json({ error: "Gagal memproses gambar" }, { status: 500 });
  }

  if (processed.buffer.length > UPLOAD_MAX_SIZE) {
    return NextResponse.json({ error: `Ukuran file maksimal ${UPLOAD_MAX_LABEL}.` }, { status: 400 });
  }

  const safeFileName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_+/g, "_");
  // Re-encoded images always land on disk as .jpg, regardless of original extension.
  const storageFileName =
    processed.contentType === "image/jpeg" && file.type !== "image/jpeg"
      ? safeFileName.replace(/\.[^.]+$/, "") + ".jpg"
      : safeFileName;
  const storagePath = `${campaignId}/claim/${documentTypeId}/${Date.now()}-${storageFileName}`;

  const { error: uploadError } = await adminClient.storage
    .from("campaign-documents")
    .upload(storagePath, processed.buffer, {
      contentType: processed.contentType,
      upsert: false,
    });

  if (uploadError) {
    return NextResponse.json({ error: uploadError.message }, { status: 500 });
  }

  const { data: fileRecord, error: dbError } = await writeClient
    .from("campaign_files")
    .insert({
      campaign_id: campaignId,
      file_name: file.name,
      file_url: storagePath,
      file_type: processed.contentType,
      file_size: processed.buffer.length,
      uploaded_by: user.id,
      document_type_id: documentTypeId,
    })
    .select()
    .single();

  if (dbError) {
    // Clean up the uploaded file if DB insert fails
    await adminClient.storage.from("campaign-documents").remove([storagePath]);
    return NextResponse.json({ error: dbError.message }, { status: 500 });
  }

  // Auto-check the checklist item. Best-effort: the file itself is already
  // saved, so a checklist sync failure shouldn't fail the whole upload.
  await markChecklistFulfilled(writeClient, {
    campaignId,
    actorId: user.id,
    documentTypeId,
  });

  // The distributor just fixed a revision-requested item — send it back to
  // "menunggu verifikasi". Best-effort and via the admin client: the file is
  // already saved, and the UPDATE policy on claim_item_verifications is
  // scoped to finance/admin/superadmin (this is a system side effect of the
  // distributor's fix, not a finance decision).
  if (isRevisionUpload) {
    try {
      await resetClaimItemToPending(adminClient, campaignId, {
        itemType: "document",
        documentTypeId,
      });
    } catch (resetErr) {
      console.error("[claim-document upload] resetClaimItemToPending error:", resetErr);
    }
  }

  return NextResponse.json({ file: fileRecord });
}
