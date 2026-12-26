import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import type { AppointedUploader, SpecialUploaderCampaign } from "@/lib/claim-document-uploaders";
import { fetchAppointedUploadersByDocType } from "@/lib/claim-document-uploaders-data";
import {
  PUSAT_DOCUMENT_TYPE_NAME,
  isPusatDocumentTypeName,
  pusatOfficerIds,
  pusatRouteOutcomeRecipientIds,
} from "@/lib/claim-flow-route";
import {
  CLAIM_ACTIVITY_OPTIONS_SELECT,
  claimActivityOptionsByCategory,
  type ClaimActivityCategoryJoin,
} from "@/lib/claim-activities";
import { claimActivityMissing } from "@/lib/claim-document-list";
import { getDistributorNotificationRecipients } from "@/lib/distributor-notification-recipients";

/**
 * Pengambilan data untuk rute alur klaim (Alur Klaim via Pusat). Aturannya
 * sendiri ada di lib/claim-flow-route.ts — file ini hanya I/O.
 *
 * Semua fungsi dipanggil dengan klien service-role: ini pencarian otorisasi
 * sisi server, dan akun distributor tidak selalu boleh membaca baris akun
 * lain lewat RLS.
 */

type Admin = SupabaseClient<Database>;

/**
 * Akun yang ditunjuk sebagai pengunggah khusus jenis dokumen Surat Pengantar
 * Klaim (dicari lewat nama jenis dokumen, tanpa ID yang ditanam). Kosong bila
 * jenis dokumen itu tidak ada atau belum ada penunjukan.
 */
export async function fetchPusatAppointedUploaders(admin: Admin): Promise<AppointedUploader[]> {
  const { data: docTypes, error } = await admin
    .from("claim_document_types")
    .select("id, name")
    .ilike("name", `%${PUSAT_DOCUMENT_TYPE_NAME}%`);
  if (error) throw new Error(error.message);

  const ids = (docTypes ?? []).filter((d) => isPusatDocumentTypeName(d.name)).map((d) => d.id);
  if (ids.length === 0) return [];

  const byDocType = await fetchAppointedUploadersByDocType(admin, ids);
  const seen = new Set<string>();
  const result: AppointedUploader[] = [];
  for (const list of byDocType.values()) {
    for (const a of list) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      result.push(a);
    }
  }
  return result;
}

/** ID akun petugas Pusat efektif sebuah SKP (kosong = jalur langsung). */
export async function fetchPusatOfficerIds(
  admin: Admin,
  campaign: SpecialUploaderCampaign
): Promise<string[]> {
  if (!campaign.distributor_id) return [];
  return pusatOfficerIds(campaign, await fetchPusatAppointedUploaders(admin));
}

/**
 * SKP ini wajib beraktivitas klaim tetapi masih kosong, sehingga daftar
 * dokumennya tidak diketahui dan klaimnya belum bisa dikirim.
 */
export async function fetchClaimActivityMissing(
  admin: Admin,
  campaign: { promotion_category_id: string | null; claim_activity_id: string | null }
): Promise<boolean> {
  if (campaign.claim_activity_id || !campaign.promotion_category_id) return false;
  const { data, error } = await admin
    .from("claim_activity_categories")
    .select(CLAIM_ACTIVITY_OPTIONS_SELECT)
    .eq("promotion_category_id", campaign.promotion_category_id);
  if (error) throw new Error(error.message);
  const options = claimActivityOptionsByCategory(data as unknown as ClaimActivityCategoryJoin[]);
  return claimActivityMissing(options[campaign.promotion_category_id], null);
}

/** Dokumen WAJIB sebuah aktivitas klaim, beserta nama dan urutannya. */
async function fetchRequiredActivityDocuments(
  admin: Admin,
  claimActivityId: string
): Promise<{ documentTypeId: string; name: string; sortOrder: number }[]> {
  const { data, error } = await admin
    .from("claim_activity_documents")
    .select("document_type_id, claim_document_types(name, sort_order)")
    .eq("claim_activity_id", claimActivityId)
    .eq("is_required", true);
  if (error) throw new Error(error.message);
  return (data ?? []).map((d) => {
    const dt = d.claim_document_types as unknown as { name: string; sort_order: number } | null;
    return {
      documentTypeId: d.document_type_id,
      name: dt?.name ?? "",
      sortOrder: dt?.sort_order ?? 999,
    };
  });
}

/**
 * Nama dokumen wajib Aktivitas Klaim SKP yang belum punya file sama sekali,
 * urut sesuai urutan jenis dokumen. Untuk isi notifikasi — bukan pengaman.
 * Dipakai saat klaim baru dikirim / diteruskan, jadi daftarnya selalu dari
 * aktivitas (item verifikasi yang baru dibuat sama isinya).
 */
export async function fetchMissingClaimDocumentNames(
  admin: Admin,
  campaignId: string,
  claimActivityId: string | null
): Promise<string[]> {
  if (!claimActivityId) return [];

  const [documents, { data: files, error: fileErr }] = await Promise.all([
    fetchRequiredActivityDocuments(admin, claimActivityId),
    admin
      .from("campaign_files")
      .select("document_type_id")
      .eq("campaign_id", campaignId)
      .not("document_type_id", "is", null),
  ]);
  if (fileErr) throw new Error(fileErr.message);

  const withFile = new Set((files ?? []).map((f) => f.document_type_id));
  return documents
    .filter((d) => !withFile.has(d.documentTypeId))
    // Surat Pengantar Klaim adalah tugas petugas Pusat sendiri, bukan
    // kekurangan kiriman cabang.
    .filter((d) => d.name && !isPusatDocumentTypeName(d.name))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((d) => d.name);
}

/**
 * Keadaan Surat Pengantar Klaim pada sebuah SKP: `required` bila Aktivitas
 * Klaimnya mewajibkan dokumen itu, `fileCount` = jumlah
 * file yang sudah diunggah untuk jenis dokumen itu. Bahan forwardToFinanceError.
 */
export async function fetchPusatDocumentStatus(
  admin: Admin,
  campaignId: string,
  claimActivityId: string | null
): Promise<{ required: boolean; fileCount: number }> {
  if (!claimActivityId) return { required: false, fileCount: 0 };

  const docTypeIds = (await fetchRequiredActivityDocuments(admin, claimActivityId))
    .filter((d) => isPusatDocumentTypeName(d.name))
    .map((d) => d.documentTypeId);
  if (docTypeIds.length === 0) return { required: false, fileCount: 0 };

  const { count, error: fileErr } = await admin
    .from("campaign_files")
    .select("id", { count: "exact", head: true })
    .eq("campaign_id", campaignId)
    .in("document_type_id", docTypeIds);
  if (fileErr) throw new Error(fileErr.message);

  return { required: true, fileCount: count ?? 0 };
}

/** ID semua akun Finance aktif — penerima notifikasi klaim yang sampai ke Finance. */
export async function fetchActiveFinanceIds(admin: Admin): Promise<string[]> {
  const { data, error } = await admin
    .from("users")
    .select("id")
    .eq("role", "finance")
    .eq("is_active", true);
  if (error) throw new Error(error.message);
  return (data ?? []).map((u) => u.id);
}

export type UserRecipient = { id: string; email: string; name: string };

/** Alamat email + nama akun aktif untuk daftar ID (akun tanpa email dilewati). */
export async function fetchUserRecipients(admin: Admin, userIds: string[]): Promise<UserRecipient[]> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return [];

  const [{ data: profiles }, { data: authData }] = await Promise.all([
    admin.from("users").select("id, full_name, is_active").in("id", ids),
    admin.auth.admin.listUsers({ perPage: 1000 }),
  ]);
  const active = new Map(
    (profiles ?? []).filter((p) => p.is_active).map((p) => [p.id, p.full_name as string])
  );
  return (authData?.users ?? [])
    .filter((u) => active.has(u.id) && u.email)
    .map((u) => ({ id: u.id, email: u.email!, name: active.get(u.id) ?? u.email! }));
}

/**
 * Penerima kabar "klaim disetujui" dan "klaim dibayar" (Fase 9).
 *
 *   - Klaim jalur Pusat yang petugasnya masih ada → cabang pemegang klaim +
 *     petugas Pusat (pusatRouteOutcomeRecipientIds).
 *   - Selain itu (jalur langsung, Klaim Diajukan lama, penunjukan petugas sudah
 *     dicabut) → aturan lama: pemegang klaim + akun Pusat perusahaan SKP dan
 *     induknya.
 *
 * Tanda jalur Pusat (`pre_pusat_status`) tetap terisi sampai Dibayar. Kosong
 * bila SKP tidak punya distributor.
 */
export async function fetchClaimOutcomeRecipients(
  admin: Admin,
  campaignId: string
): Promise<UserRecipient[]> {
  const { data: campaign, error } = await admin
    .from("campaigns")
    .select(
      "distributor_id, pre_pusat_status, claim_submitted_by, claim_owner_id, distributor:distributors(parent_distributor_id)"
    )
    .eq("id", campaignId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!campaign?.distributor_id) return [];

  const distributor = campaign.distributor as { parent_distributor_id?: string | null } | null;
  const officerIds = campaign.pre_pusat_status
    ? await fetchPusatOfficerIds(admin, {
        distributor_id: campaign.distributor_id,
        distributor_parent_id: distributor?.parent_distributor_id ?? null,
      })
    : [];

  if (officerIds.length === 0) {
    return getDistributorNotificationRecipients(admin, campaignId, "after_claim");
  }
  return fetchUserRecipients(
    admin,
    pusatRouteOutcomeRecipientIds({
      holderId: campaign.claim_owner_id ?? campaign.claim_submitted_by ?? null,
      officerIds,
    })
  );
}
