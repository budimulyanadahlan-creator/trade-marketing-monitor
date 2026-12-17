// Siapa yang boleh mengedit / mengajukan ulang SKP berstatus draft atau
// ditolak.
//
// Awalnya hanya pembuat SKP (3edb911). Keluhan ASM East Java-Bali
// (2026-12-17): SKP yang dibuat ASS di region yang sama ditolak, dan ASM tidak
// bisa merevisinya. Keputusan user: akun Sales (role "user", departemen Sales)
// di region yang sama boleh saling mengedit draft/rejected. Aturan yang sama
// ditegakkan di database oleh fungsi is_sales_region_peer (migrasi 086).

export const DRAFT_EDITABLE_STATUSES = ["draft", "rejected"] as const;

export interface DraftEditCampaign {
  status: string;
  created_by: string | null;
  region_id: string | null;
}

export interface DraftEditActor {
  id: string;
  role: string;
  region_id: string | null;
  /** Nama departemen akun (huruf besar/kecil diabaikan). */
  department_name: string | null;
}

/** Akun Sales (role user) yang region-nya sama dengan region SKP. */
export function isSalesRegionPeer(
  campaign: Pick<DraftEditCampaign, "region_id">,
  actor: DraftEditActor
): boolean {
  return (
    actor.role === "user" &&
    actor.department_name?.trim().toLowerCase() === "sales" &&
    !!actor.region_id &&
    actor.region_id === campaign.region_id
  );
}

export function canEditCampaignDraft(
  campaign: DraftEditCampaign,
  actor: DraftEditActor
): boolean {
  if (!(DRAFT_EDITABLE_STATUSES as readonly string[]).includes(campaign.status)) {
    return false;
  }
  return campaign.created_by === actor.id || isSalesRegionPeer(campaign, actor);
}

export const NOT_EDITOR_ERROR =
  "SKP ini dibuat oleh akun lain di luar region Anda, jadi Anda tidak bisa mengedit atau mengajukannya.";
