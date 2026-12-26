/**
 * Kesiapan dokumen klaim per SKP: berapa dokumen WAJIB yang sudah terpenuhi
 * (distributor_claim_checklists), dihitung per jenis dokumen. Dokumen opsional
 * tidak dihitung. Daftar dokumennya dari lib/claim-document-list.ts.
 *
 * Pure aggregation, no I/O — callers batch-fetch the rows and pass them in,
 * so this stays cheap to run over an entire campaigns list without N+1
 * queries.
 */

import type { ClaimDocumentRequirement } from "@/lib/claim-document-list";

export type ChecklistReadiness = { required: number; fulfilled: number };

export function computeChecklistReadinessByCampaignId(input: {
  documentLists: Map<string, ClaimDocumentRequirement[]>;
  checklists: { campaign_id: string; document_type_id: string; is_fulfilled: boolean }[];
}): Record<string, ChecklistReadiness> {
  const key = (campaignId: string, docTypeId: string) => `${campaignId}|${docTypeId}`;
  const fulfilled = new Set(
    input.checklists
      .filter((row) => row.is_fulfilled)
      .map((row) => key(row.campaign_id, row.document_type_id))
  );

  const result: Record<string, ChecklistReadiness> = {};
  for (const [campaignId, list] of input.documentLists) {
    const required = list.filter((d) => d.isRequired);
    result[campaignId] = {
      required: required.length,
      fulfilled: required.filter((d) => fulfilled.has(key(campaignId, d.documentTypeId))).length,
    };
  }
  return result;
}
