"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { sendClaimSentToPusatEmail } from "@/lib/email";
import { distributorClaimActionError } from "@/lib/distributor-campaign-guard";
import { sendToPusatError } from "@/lib/claim-flow-route";
import {
  fetchMissingClaimDocumentNames,
  fetchPusatOfficerIds,
  fetchUserRecipients,
} from "@/lib/claim-flow-route-data";
import { buildClaimSentToPusatNotification, insertNotifications } from "@/lib/notifications";
import type { DistributorScope } from "@/types/database";

/**
 * Aksi alur klaim via Pusat (plans/plan-alur-klaim-via-pusat.md).
 *
 * Aturannya di lib/claim-flow-route.ts; perpindahan statusnya dijalankan
 * fungsi database berhak layanan (migrasi 089) yang memeriksa ulang aturan
 * yang sama — distributor tidak punya policy UPDATE untuk perpindahan ini.
 */

type ActionResult = { error?: string; success?: boolean };

type CampaignForSend = {
  id: string;
  status: string;
  name: string;
  skp_number: string | null;
  promotion_category_id: string | null;
  distributor_id: string | null;
  region_id: string | null;
  is_national: boolean | null;
  parent_campaign_id: string | null;
  claim_owner_id: string | null;
  distributor: { name: string | null; parent_distributor_id: string | null } | null;
  region: { name: string | null } | null;
};

/**
 * Kirim ke Pusat (Fase 2): Disetujui / Berjalan / Dibayar → Menunggu Pusat.
 * Tanpa nominal — angka klaim hanya berasal dari invoice Pusat. Dokumen yang
 * kurang tidak memblokir; peringatannya ditampilkan di dialog.
 */
export async function sendToPusatAction(campaignId: string): Promise<ActionResult> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { error: "Unauthorized" };

    const { data: profile } = await supabase
      .from("users")
      .select("role, is_active, full_name, distributor_id, distributor_scope, region_id")
      .eq("id", user.id)
      .single();
    if (!profile?.is_active) return { error: "Akun tidak aktif" };

    // RLS membatasi ke SKP yang boleh dilihat akun ini.
    const { data: campaignRaw } = await supabase
      .from("campaigns")
      .select(
        "id, status, name, skp_number, promotion_category_id, distributor_id, region_id, is_national, parent_campaign_id, claim_owner_id, distributor:distributors(name, parent_distributor_id), region:regions(name)"
      )
      .eq("id", campaignId)
      .single();
    if (!campaignRaw) return { error: "SKP tidak ditemukan" };
    const campaign = campaignRaw as unknown as CampaignForSend;
    const distributorParentId = campaign.distributor?.parent_distributor_id ?? null;

    const accessError = distributorClaimActionError(
      {
        id: user.id,
        role: profile.role,
        distributor_id: profile.distributor_id ?? null,
        distributor_scope: (profile.distributor_scope ?? null) as DistributorScope | null,
        region_id: profile.region_id ?? null,
      },
      {
        distributor_id: campaign.distributor_id ?? null,
        region_id: campaign.region_id ?? null,
        distributor_parent_id: distributorParentId,
        is_national: campaign.is_national,
        parent_campaign_id: campaign.parent_campaign_id ?? null,
        claim_owner_id: campaign.claim_owner_id ?? null,
        status: campaign.status,
      }
    );

    const admin = createAdminClient();
    const officerIds = await fetchPusatOfficerIds(admin, {
      distributor_id: campaign.distributor_id ?? null,
      distributor_parent_id: distributorParentId,
    });

    const error = sendToPusatError({
      actor: { id: user.id, role: profile.role },
      campaign: { status: campaign.status, is_national: campaign.is_national },
      officerIds,
      accessError,
    });
    if (error) return { error };

    const { error: rpcError } = await admin.rpc("send_claim_to_pusat", {
      p_campaign_id: campaignId,
      p_actor_id: user.id,
    });
    if (rpcError) return { error: rpcError.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    // Best-effort: klaim sudah terkirim; gagal memberi tahu tidak membatalkannya.
    try {
      await notifySentToPusat(admin, {
        campaign,
        // Petugas Pusat yang mengirim klaimnya sendiri tidak perlu diberi tahu.
        recipientIds: officerIds.filter((id) => id !== user.id),
        actorId: user.id,
        senderName: profile.full_name ?? null,
      });
    } catch (notifyErr) {
      console.error("[sendToPusatAction] Notification error:", notifyErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

/**
 * Lonceng (+ pop-up realtime) dan email ke petugas Pusat efektif saja —
 * Finance dan akun Pusat lain tidak diberi tahu. Dua langkah ini saling
 * lepas: gagal satu tidak membatalkan yang lain.
 */
async function notifySentToPusat(
  admin: ReturnType<typeof createAdminClient>,
  opts: {
    campaign: CampaignForSend;
    recipientIds: string[];
    actorId: string;
    senderName: string | null;
  }
) {
  if (opts.recipientIds.length === 0) return;
  const { campaign } = opts;

  const missingDocumentNames = await fetchMissingClaimDocumentNames(
    admin,
    campaign.id,
    campaign.promotion_category_id
  ).catch(() => [] as string[]);

  try {
    await insertNotifications(admin, {
      ...buildClaimSentToPusatNotification({
        skpNumber: campaign.skp_number,
        campaignName: campaign.name,
        senderName: opts.senderName,
        missingDocumentNames,
      }),
      recipientIds: opts.recipientIds,
      campaignId: campaign.id,
      actorId: opts.actorId,
    });
  } catch (notifErr) {
    console.error("[notifySentToPusat] notifications insert error:", notifErr);
  }

  const to = await fetchUserRecipients(admin, opts.recipientIds);
  if (to.length === 0) return;
  await sendClaimSentToPusatEmail({
    to,
    campaignId: campaign.id,
    campaignName: campaign.name,
    skpNumber: campaign.skp_number,
    distributorName: campaign.distributor?.name ?? null,
    regionName: campaign.region?.name ?? null,
    senderName: opts.senderName,
    missingDocumentNames,
  });
}
