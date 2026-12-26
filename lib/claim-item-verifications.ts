import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

// Denormalized label used everywhere the amount item needs a display name
// (claim_events.item_label, UI). There's no document_type row for it — the
// item is told apart by item_type = 'amount', not a document type FK.
export const CLAIM_AMOUNT_ITEM_LABEL = "Nominal Klaim";

/**
 * Resets one claim item back to 'pending' after a distributor fixes it
 * (re-uploads a document, or edits the claim amount) while it was
 * 'revision_requested'. Clears the finance note/actor/decided_at along with
 * it — the item is undecided again, and the original note is already
 * preserved in claim_events' history for that revision request.
 *
 * Pass an admin/service-role client —
 * this is a system side effect of a distributor action, not a finance/admin
 * decision, and the UPDATE policy on claim_item_verifications is scoped to
 * finance/admin/superadmin only.
 */
export async function resetClaimItemToPending(
  supabase: SupabaseClient<Database>,
  campaignId: string,
  match: { itemType: "document"; documentTypeId: string } | { itemType: "amount" }
): Promise<void> {
  let query = supabase
    .from("claim_item_verifications")
    .update({
      status: "pending",
      note: null,
      actor_id: null,
      decided_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("campaign_id", campaignId)
    .eq("item_type", match.itemType)
    // Extra guard on top of the caller's own check — a no-op if the item
    // isn't actually revision_requested (e.g. a race with finance deciding
    // it in the meantime), rather than clobbering a fresh decision.
    .eq("status", "revision_requested");

  query =
    match.itemType === "document"
      ? query.eq("document_type_id", match.documentTypeId)
      : query.is("document_type_id", null);

  await query;
}

/**
 * Deletes every claim_item_verifications row for a campaign — used when a
 * claim's verification cycle starts over from scratch: Batalkan Pengajuan,
 * or a new realization moving a paid campaign back to ongoing for its next
 * claim cycle. The database functions that move a claim to Finance
 * (forward_claim_to_finance / submit_claim_direct) recreate a fresh,
 * all-pending set from the SKP's claim activity.
 *
 * Pass an admin/service-role client — no DELETE policy exists on
 * claim_item_verifications (this is a system side effect, not a
 * finance/admin decision).
 */
export async function resetAllClaimItemVerifications(
  supabase: SupabaseClient<Database>,
  campaignId: string
): Promise<void> {
  await supabase.from("claim_item_verifications").delete().eq("campaign_id", campaignId);
}
