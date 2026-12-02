import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, UserRole } from "@/types/database";
import type { AppointedUploader } from "@/lib/claim-document-uploaders";
import { specialUploadersAwaitedOnSubmit } from "@/lib/claim-document-worklist";

type UploaderJoinRow = {
  document_type_id: string;
  user: { id: string; role: UserRole; is_active: boolean; distributor_id: string | null } | null;
};

/**
 * Akun yang ditunjuk sebagai pengunggah khusus, dikelompokkan per jenis
 * dokumen klaim. Tanpa `documentTypeIds` → semua penunjukan (tabelnya kecil).
 *
 * Panggil dengan klien service-role: ini pencarian otorisasi sisi server, dan
 * akun distributor tidak selalu boleh membaca baris akun lain lewat RLS.
 * Aturannya sendiri ada di lib/claim-document-uploaders.ts
 * (effectiveSpecialUploaderIds).
 */
export async function fetchAppointedUploadersByDocType(
  admin: SupabaseClient<Database>,
  documentTypeIds?: string[]
): Promise<Map<string, AppointedUploader[]>> {
  const byDocType = new Map<string, AppointedUploader[]>();
  if (documentTypeIds && documentTypeIds.length === 0) return byDocType;

  let query = admin
    .from("claim_document_type_uploaders")
    .select(
      "document_type_id, user:users!claim_document_type_uploaders_user_id_fkey(id, role, is_active, distributor_id)"
    );
  if (documentTypeIds) query = query.in("document_type_id", documentTypeIds);

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  for (const row of (data ?? []) as unknown as UploaderJoinRow[]) {
    if (!row.user) continue;
    const list = byDocType.get(row.document_type_id) ?? [];
    list.push({
      id: row.user.id,
      role: row.user.role,
      is_active: row.user.is_active,
      distributor_id: row.user.distributor_id ?? null,
    });
    byDocType.set(row.document_type_id, list);
  }
  return byDocType;
}

/**
 * Pengunggah khusus yang ditunggu pada sebuah SKP yang baru diajukan
 * klaimnya: ID akun → nama jenis dokumen yang belum ada filenya. Map kosong
 * bila tidak ada yang ditunggu. Aturannya di
 * lib/claim-document-worklist.ts (specialUploadersAwaitedOnSubmit).
 *
 * Panggil dengan klien service-role (lihat fetchAppointedUploadersByDocType).
 */
export async function fetchSpecialUploadersAwaitedOnSubmit(
  admin: SupabaseClient<Database>,
  campaignId: string
): Promise<Map<string, string[]>> {
  const empty = new Map<string, string[]>();

  const appointedByDocType = await fetchAppointedUploadersByDocType(admin);
  if (appointedByDocType.size === 0) return empty;
  const docTypeIds = [...appointedByDocType.keys()];

  const { data: campaign, error: campaignErr } = await admin
    .from("campaigns")
    .select(
      "id, status, is_national, parent_campaign_id, distributor_id, promotion_category_id, distributor:distributors(parent_distributor_id)"
    )
    .eq("id", campaignId)
    .maybeSingle();
  if (campaignErr) throw new Error(campaignErr.message);
  if (!campaign?.promotion_category_id) return empty;

  const [{ data: requirements, error: reqErr }, { data: files, error: fileErr }, { data: docTypes }] =
    await Promise.all([
      admin
        .from("claim_requirements")
        .select("promotion_category_id, document_type_id")
        .eq("promotion_category_id", campaign.promotion_category_id)
        .in("document_type_id", docTypeIds),
      admin
        .from("campaign_files")
        .select("campaign_id, document_type_id")
        .eq("campaign_id", campaignId)
        .in("document_type_id", docTypeIds),
      admin.from("claim_document_types").select("id, name").in("id", docTypeIds),
    ]);
  // Gagal baca file → jangan mengirim pemberitahuan yang mungkin salah.
  if (reqErr) throw new Error(reqErr.message);
  if (fileErr) throw new Error(fileErr.message);

  const awaited = specialUploadersAwaitedOnSubmit({
    campaign: {
      id: campaign.id,
      status: campaign.status,
      is_national: campaign.is_national,
      parent_campaign_id: campaign.parent_campaign_id ?? null,
      distributor_id: campaign.distributor_id ?? null,
      distributor_parent_id:
        (campaign.distributor as { parent_distributor_id?: string | null } | null)
          ?.parent_distributor_id ?? null,
      promotion_category_id: campaign.promotion_category_id,
    },
    appointedByDocType,
    requirements: requirements ?? [],
    files: files ?? [],
  });

  const nameById = new Map((docTypes ?? []).map((d) => [d.id, d.name]));
  return new Map(
    [...awaited].map(([userId, ids]) => [userId, ids.map((id) => nameById.get(id) ?? "Dokumen klaim")])
  );
}
