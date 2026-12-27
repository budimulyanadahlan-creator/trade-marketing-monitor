import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { syncChecklistAfterFileDelete } from "@/lib/claim-checklist-sync";
import { CLAIM_HOLDER_MESSAGES, claimFileDeleteError } from "@/lib/distributor-campaign-guard";
import {
  effectiveSpecialUploaderIds,
  specialDocumentDeleteOverride,
  specialDocumentWindowError,
} from "@/lib/claim-document-uploaders";
import { fetchAppointedUploadersByDocType } from "@/lib/claim-document-uploaders-data";
import { pusatCompletionOpen, pusatReviewBranchLockError } from "@/lib/claim-flow-route";
import { fetchMayPusatComplete } from "@/lib/claim-flow-route-data";
import { UPLOAD_MAX_LABEL, UPLOAD_MAX_SIZE } from "@/lib/upload-limits";
import { storagePathFromFileUrl } from "@/lib/storage-path";
import type { CampaignStatus } from "@/types/database";
import { canEditCampaignDraft, type DraftEditActor } from "@/lib/campaign-edit-access";

const ALLOWED_TYPES = ["application/pdf", "image/jpeg", "image/jpg", "image/png"];
// Mirrors EDITABLE_STATUSES in app/api/upload/claim-document/route.ts —
// claim documents can't be removed once the claim they belong to is
// submitted (locked until cancelled in Phase 3, or paid).
const CLAIM_DOCUMENT_EDITABLE_STATUSES: CampaignStatus[] = ["approved", "ongoing"];

type ServerClient = Awaited<ReturnType<typeof createClient>>;

/** Profil akun untuk aturan edit SKP draft/ditolak (lib/campaign-edit-access). */
async function loadDraftEditActor(supabase: ServerClient, userId: string): Promise<DraftEditActor> {
  const { data } = await supabase
    .from("users")
    .select("role, region_id, department:departments(name)")
    .eq("id", userId)
    .single();
  const row = data as
    | { role: string; region_id: string | null; department: { name: string } | { name: string }[] | null }
    | null;
  const dept = row?.department;
  return {
    id: userId,
    role: row?.role ?? "",
    region_id: row?.region_id ?? null,
    department_name: Array.isArray(dept) ? dept[0]?.name ?? null : dept?.name ?? null,
  };
}

/**
 * Rekan Sales satu region (atau pembuat) selama SKP draft/ditolak. Untuk
 * unggah, pembuat tetap boleh di status apa pun seperti sebelumnya
 * (creatorAnyStatus); hapus lampiran akun lain hanya selama draft/ditolak.
 */
async function canEditSkpAttachments(
  supabase: ServerClient,
  userId: string,
  campaignId: string,
  { creatorAnyStatus }: { creatorAnyStatus: boolean }
): Promise<boolean> {
  const { data: campaign } = await supabase
    .from("campaigns")
    .select("status, created_by, region_id")
    .eq("id", campaignId)
    .maybeSingle();
  if (!campaign) return false;
  if (creatorAnyStatus && campaign.created_by === userId) return true;
  return canEditCampaignDraft(campaign, await loadDraftEditActor(supabase, userId));
}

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
    .select("is_active")
    .eq("id", user.id)
    .single();

  if (!profile?.is_active) {
    return NextResponse.json({ error: "Akun tidak aktif" }, { status: 403 });
  }

  const formData = await request.formData();
  const file = formData.get("file") as File | null;
  const campaignId = formData.get("campaign_id") as string | null;

  if (!file) {
    return NextResponse.json({ error: "File tidak ditemukan" }, { status: 400 });
  }
  if (!campaignId) {
    return NextResponse.json({ error: "Campaign ID diperlukan" }, { status: 400 });
  }

  if (!ALLOWED_TYPES.includes(file.type)) {
    return NextResponse.json(
      { error: "Format file tidak didukung. Gunakan PDF, JPG, atau PNG." },
      { status: 400 }
    );
  }

  if (file.size > UPLOAD_MAX_SIZE) {
    return NextResponse.json({ error: `Ukuran file maksimal ${UPLOAD_MAX_LABEL}.` }, { status: 400 });
  }

  // Pembuat SKP, atau rekan Sales satu region selama SKP draft/ditolak.
  if (!(await canEditSkpAttachments(supabase, user.id, campaignId, { creatorAnyStatus: true }))) {
    return NextResponse.json(
      {
        error:
          "SKP ini dibuat oleh akun lain di luar region Anda, jadi Anda tidak bisa mengunggah dokumen SKP.",
      },
      { status: 403 }
    );
  }

  const adminClient = createAdminClient();
  const safeFileName = file.name
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_+/g, "_");
  const storagePath = `${user.id}/${campaignId}/${Date.now()}-${safeFileName}`;

  const arrayBuffer = await file.arrayBuffer();
  const buffer = new Uint8Array(arrayBuffer);

  const { error: uploadError } = await adminClient.storage
    .from("campaign-documents")
    .upload(storagePath, buffer, {
      contentType: file.type,
      upsert: false,
    });

  if (uploadError) {
    return NextResponse.json({ error: uploadError.message }, { status: 500 });
  }

  // Record file metadata
  const { data: fileRecord, error: dbError } = await supabase
    .from("campaign_files")
    .insert({
      campaign_id: campaignId,
      file_name: file.name,
      file_url: storagePath,
      file_type: file.type,
      file_size: file.size,
      uploaded_by: user.id,
      document_type_id: null,
    })
    .select()
    .single();

  if (dbError) {
    // Clean up the uploaded file if DB insert fails
    await adminClient.storage
      .from("campaign-documents")
      .remove([storagePath]);
    return NextResponse.json({ error: dbError.message }, { status: 500 });
  }

  return NextResponse.json({ file: fileRecord });
}

export async function DELETE(request: NextRequest) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { fileId } = await request.json();
  if (!fileId) {
    return NextResponse.json({ error: "File ID diperlukan" }, { status: 400 });
  }

  const { data: fileRecord } = await supabase
    .from("campaign_files")
    .select("file_url, uploaded_by, campaign_id, document_type_id")
    .eq("id", fileId)
    .single();

  if (!fileRecord) {
    return NextResponse.json({ error: "File tidak ditemukan" }, { status: 404 });
  }

  const adminClient = createAdminClient();
  const isOwnFile = fileRecord.uploaded_by === user.id;
  let actorIsAdmin = false;

  if (fileRecord.document_type_id) {
    const [{ data: campaign }, { data: profile }] = await Promise.all([
      supabase
        .from("campaigns")
        .select("status, claim_submitted_by, distributor_id, distributor:distributors(parent_distributor_id)")
        .eq("id", fileRecord.campaign_id)
        .single(),
      supabase.from("users").select("role").eq("id", user.id).single(),
    ]);
    const actor = { id: user.id, role: profile?.role ?? "distributor" };
    actorIsAdmin = actor.role === "admin" || actor.role === "superadmin";

    // Pengunggah Khusus Fase 2: admin/superadmin boleh menghapus file item
    // TERKUNCI milik akun lain (jalan terakhir). Selain itu aturan lama:
    // hanya pengunggahnya sendiri.
    let effectiveUploaderIds: string[] = [];
    const uploaderCampaign = {
      distributor_id: campaign?.distributor_id ?? null,
      distributor_parent_id:
        (campaign as unknown as { distributor?: { parent_distributor_id: string | null } | null } | null)
          ?.distributor?.parent_distributor_id ?? null,
    };
    if (campaign) {
      const appointed = await fetchAppointedUploadersByDocType(adminClient, [
        fileRecord.document_type_id,
      ]);
      effectiveUploaderIds = effectiveSpecialUploaderIds(
        uploaderCampaign,
        appointed.get(fileRecord.document_type_id) ?? []
      );
    }
    const adminOverride =
      !isOwnFile && specialDocumentDeleteOverride(actor, effectiveUploaderIds);

    // File hanya bisa dihapus oleh pengunggahnya (Fase 9 — rekan satu
    // perusahaan bisa melihat file ini lewat RLS, jadi beri alasan yang jelas).
    if (!isOwnFile && !adminOverride) {
      return NextResponse.json({ error: CLAIM_HOLDER_MESSAGES.notUploader }, { status: 403 });
    }

    if (!campaign) {
      return NextResponse.json({ error: "SKP tidak ditemukan" }, { status: 404 });
    }

    // Pengunggah Khusus Fase 4: pengunggah khusus efektif (file miliknya) dan
    // admin memakai jendela status item terkunci — sesudah klaim diajukan
    // tetap boleh selama item belum Accept, tanpa kunci pemegang klaim. File
    // lama unggahan akun lain (cabang) tetap mengikuti aturan hapus lama.
    const usesSpecialWindow =
      effectiveUploaderIds.length > 0 &&
      (actorIsAdmin || effectiveUploaderIds.includes(user.id));

    // Aktivitas Klaim Fase 9: petugas Pusat menghapus file yang ia tambahkan
    // sendiri ke dokumen cabang bertanda "boleh dilengkapi Pusat", dengan
    // jendela status yang sama dengan mengunggahnya.
    const isPusatCompleter =
      isOwnFile &&
      actor.role === "distributor" &&
      effectiveUploaderIds.length === 0 &&
      (campaign.status === "pusat_review" || campaign.status === "claim_submitted") &&
      (await fetchMayPusatComplete(adminClient, {
        actorId: user.id,
        documentTypeId: fileRecord.document_type_id,
        campaign: uploaderCampaign,
      }));

    let itemStatus: string | null = null;
    if (usesSpecialWindow || isPusatCompleter) {
      if (campaign.status === "claim_submitted") {
        const { data: item } = await supabase
          .from("claim_item_verifications")
          .select("id, status")
          .eq("campaign_id", fileRecord.campaign_id)
          .eq("item_type", "document")
          .eq("document_type_id", fileRecord.document_type_id)
          .maybeSingle();
        itemStatus = item?.status ?? null;
      }
    }

    if (usesSpecialWindow) {
      const windowError = specialDocumentWindowError(campaign.status, itemStatus);
      if (windowError) {
        return NextResponse.json({ error: windowError }, { status: 400 });
      }
    } else if (!(isPusatCompleter && pusatCompletionOpen(campaign.status, itemStatus))) {
      // Selama klaim diajukan, pengunggah harus pemegang klaim.
      const deleteError = claimFileDeleteError(
        actor,
        { uploaded_by: fileRecord.uploaded_by },
        { status: campaign.status, claim_submitted_by: campaign.claim_submitted_by ?? null }
      );
      if (deleteError) {
        return NextResponse.json({ error: deleteError }, { status: 403 });
      }

      if (!CLAIM_DOCUMENT_EDITABLE_STATUSES.includes(campaign.status as CampaignStatus)) {
        return NextResponse.json(
          {
            // Alur Klaim via Pusat Fase 2: selama Menunggu Pusat dokumen
            // cabang terkunci (policy campaign_files_delete, migrasi 089).
            error:
              pusatReviewBranchLockError(campaign.status) ??
              "Dokumen klaim hanya dapat dihapus saat SKP berstatus Approved atau Ongoing",
          },
          { status: 400 }
        );
      }
    }
  } else if (
    !isOwnFile &&
    !(await canEditSkpAttachments(supabase, user.id, fileRecord.campaign_id, {
      creatorAnyStatus: false,
    }))
  ) {
    // Lampiran SKP biasa: pengunggahnya, atau siapa pun yang boleh mengedit
    // SKP itu (pembuat / rekan Sales satu region selama draft/ditolak).
    return NextResponse.json({ error: CLAIM_HOLDER_MESSAGES.notUploader }, { status: 403 });
  }

  await adminClient.storage
    .from("campaign-documents")
    .remove([storagePathFromFileUrl(fileRecord.file_url, "campaign-documents")]);

  await supabase.from("campaign_files").delete().eq("id", fileId);

  // Claim document (has document_type_id): if this was the last file of
  // that document type on the SKP (from any uploader), reset the shared
  // checklist item back to unfulfilled.
  // Admin tidak punya policy RLS tulis checklist → lewat klien sistem.
  if (fileRecord.document_type_id) {
    await syncChecklistAfterFileDelete(actorIsAdmin ? adminClient : supabase, {
      campaignId: fileRecord.campaign_id,
      actorId: user.id,
      documentTypeId: fileRecord.document_type_id,
    });
  }

  return NextResponse.json({ success: true });
}

export async function GET(request: NextRequest) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const fileId = searchParams.get("file_id");

  if (!fileId) {
    return NextResponse.json({ error: "File ID diperlukan" }, { status: 400 });
  }

  const { data: fileRecord } = await supabase
    .from("campaign_files")
    .select("file_url, file_name")
    .eq("id", fileId)
    .single();

  if (!fileRecord) {
    return NextResponse.json({ error: "File tidak ditemukan" }, { status: 404 });
  }

  const adminClient = createAdminClient();
  const { data: signedUrl, error } = await adminClient.storage
    .from("campaign-documents")
    .createSignedUrl(storagePathFromFileUrl(fileRecord.file_url, "campaign-documents"), 60 * 5); // 5 minutes

  if (error || !signedUrl) {
    return NextResponse.json({ error: "Gagal membuat signed URL" }, { status: 500 });
  }

  return NextResponse.json({ url: signedUrl.signedUrl, name: fileRecord.file_name });
}
