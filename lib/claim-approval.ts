import type { ClaimItemStatus } from "@/types/database";

/**
 * Item verifikasi mana yang menahan Approve Klaim (Aktivitas Klaim Fase 7,
 * plans/prd-aktivitas-klaim-dokumen.md, "Dokumen opsional").
 *
 *   - Item wajib dan nominal menahan sampai di-Accept.
 *   - Item opsional tanpa file tidak menahan; bila ada filenya, menahan sampai
 *     di-Accept seperti item lain.
 *   - Item opsional yang pernah diminta revisi menahan sampai di-Accept, ada
 *     maupun tanpa file.
 *
 * Murni, tanpa I/O. Padanan di database: claim_approval_blocked (migrasi 108).
 */

export type ApprovalItem = {
  status: ClaimItemStatus;
  /** false = dokumen opsional. Item nominal selalu true. */
  isRequired: boolean;
  /** Finance pernah meminta revisi atas item ini pada siklus klaim berjalan. */
  revisionRequestedBefore: boolean;
  /** Ada minimal satu file jenis dokumen itu di SKP. */
  hasFile: boolean;
};

export function claimItemHoldsApproval(item: ApprovalItem): boolean {
  if (item.status === "accepted") return false;
  return (
    item.isRequired ||
    item.status === "revision_requested" ||
    item.revisionRequestedBefore ||
    item.hasFile
  );
}

/**
 * Klaim siap di-Approve. Tanpa item sama sekali = belum siap: tidak ada yang
 * pernah diperiksa.
 */
export function claimApprovalReady(items: ApprovalItem[]): boolean {
  return items.length > 0 && !items.some(claimItemHoldsApproval);
}

const VAT_DOCUMENT_TYPE_NAME = "vat document";

/** Pengingat di dialog Teruskan / Submit Klaim untuk dokumen opsional yang kosong. */
export function optionalDocumentReminder(documentName: string): string {
  return documentName.trim().toLowerCase() === VAT_DOCUMENT_TYPE_NAME
    ? `${documentName} belum ada. Lanjutkan jika toko non-PKP.`
    : `${documentName} belum ada. Dokumen ini opsional, Anda tetap bisa melanjutkan.`;
}
