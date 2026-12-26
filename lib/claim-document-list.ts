/**
 * Daftar dokumen klaim sebuah SKP (plans/prd-aktivitas-klaim-dokumen.md, Fase 6).
 * Satu-satunya aturan yang dipakai checklist, kesiapan di daftar SKP, daftar
 * kerja petugas Pusat, peringatan sebelum kirim, dan pemeriksaan Teruskan.
 *
 *   - Klaim belum sampai Finance → dihitung dari Aktivitas Klaim SKP.
 *   - Klaim sudah sampai Finance → item verifikasi yang tersimpan, sehingga
 *     perubahan Master Data tidak mengubah klaim yang sedang diperiksa.
 *
 * Murni, tanpa I/O. Padanan di database: claim_sync_document_items (migrasi
 * 107), yang membuat item dari aktivitas saat klaim sampai ke Finance.
 */

import { CLAIM_AT_FINANCE_STATUSES, type ClaimActivityOption } from "@/lib/claim-activities";

export type ClaimDocumentRequirement = {
  documentTypeId: string;
  /** false = opsional: tampil, tetapi tidak dihitung dalam kesiapan. */
  isRequired: boolean;
};

export type ActivityDocument = {
  claim_activity_id: string;
  document_type_id: string;
  is_required: boolean;
};

export type StoredDocumentItem = {
  campaign_id: string;
  /** null = item nominal, bukan dokumen. */
  document_type_id: string | null;
  is_required: boolean;
};

export type ClaimDocumentCampaign = {
  id: string;
  status: string;
  claim_activity_id?: string | null;
  is_national?: boolean | null;
};

export function isClaimAtFinance(status: string): boolean {
  return CLAIM_AT_FINANCE_STATUSES.includes(status);
}

/** Daftar dokumen sebuah aktivitas; kosong bila SKP tidak punya aktivitas. */
export function activityDocumentList(
  claimActivityId: string | null | undefined,
  activityDocuments: ActivityDocument[]
): ClaimDocumentRequirement[] {
  if (!claimActivityId) return [];
  return activityDocuments
    .filter((d) => d.claim_activity_id === claimActivityId)
    .map((d) => ({ documentTypeId: d.document_type_id, isRequired: d.is_required }));
}

/** ID SKP → daftar dokumennya. SKP induk nasional tidak punya dokumen klaim. */
export function claimDocumentLists(input: {
  campaigns: ClaimDocumentCampaign[];
  activityDocuments: ActivityDocument[];
  /** Hanya dipakai untuk SKP yang klaimnya sudah sampai Finance. */
  items: StoredDocumentItem[];
}): Map<string, ClaimDocumentRequirement[]> {
  const stored = new Map<string, ClaimDocumentRequirement[]>();
  for (const item of input.items) {
    if (!item.document_type_id) continue;
    const list = stored.get(item.campaign_id) ?? [];
    list.push({ documentTypeId: item.document_type_id, isRequired: item.is_required });
    stored.set(item.campaign_id, list);
  }

  return new Map(
    input.campaigns.map((c) => [
      c.id,
      c.is_national
        ? []
        : isClaimAtFinance(c.status)
          ? (stored.get(c.id) ?? [])
          : activityDocumentList(c.claim_activity_id, input.activityDocuments),
    ])
  );
}

/** Jenis dokumen yang punya file tetapi tidak ada di daftar ("Dokumen lain"). */
export function documentTypesOutsideList(
  fileDocumentTypeIds: (string | null)[],
  list: ClaimDocumentRequirement[]
): string[] {
  const listed = new Set(list.map((d) => d.documentTypeId));
  return [...new Set(fileDocumentTypeIds)].filter(
    (id): id is string => id !== null && !listed.has(id)
  );
}

/**
 * Kategori SKP punya Aktivitas Klaim tetapi SKP-nya belum ditandai: daftar
 * dokumennya tidak diketahui, jadi klaimnya belum bisa dikirim. Kategori tanpa
 * aktivitas tetap bisa diklaim tanpa syarat dokumen.
 */
export function claimActivityMissing(
  choices: ClaimActivityOption[] | undefined,
  claimActivityId: string | null | undefined
): boolean {
  return !claimActivityId && (choices ?? []).length > 0;
}
