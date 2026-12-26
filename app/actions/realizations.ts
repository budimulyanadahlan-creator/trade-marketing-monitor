"use server";

import { revalidatePath } from "next/cache";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { z } from "zod";
import { sendMarkedAsPaidEmail, sendClaimApprovedEmail } from "@/lib/email";
import { fetchClaimOutcomeRecipients } from "@/lib/claim-flow-route-data";
import {
  buildClaimApprovedNotification,
  buildClaimPaidNotification,
  insertNotifications,
  type NotificationContent,
} from "@/lib/notifications";
import { claimApprovalReady } from "@/lib/claim-approval";
import {
  resetAllClaimItemVerifications,
  resetClaimItemToPending,
} from "@/lib/claim-item-verifications";
import {
  claimHolderActionError,
  distributorClaimActionError,
} from "@/lib/distributor-campaign-guard";
import { cancelClaimPusatRouteError, manualRealizationError } from "@/lib/claim-flow-route";
import { nationalParentActivityError } from "@/lib/national-skp";
import type { CampaignStatus, DistributorScope } from "@/types/database";

async function requireActiveUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");

  const { data: profile } = await supabase
    .from("users")
    .select("role, is_active, distributor_id, distributor_scope, region_id")
    .eq("id", user.id)
    .single();

  if (!profile?.is_active) throw new Error("Akun tidak aktif");
  return {
    supabase,
    userId: user.id,
    profile: {
      role: profile.role,
      is_active: profile.is_active,
      // Older rows / mocks may omit the columns; treat missing as unmapped /
      // cabang tanpa region (paling ketat).
      distributor_id: (profile.distributor_id ?? null) as string | null,
      distributor_scope: (profile.distributor_scope ?? null) as DistributorScope | null,
      region_id: (profile.region_id ?? null) as string | null,
    },
  };
}

// ============================================================
// ADD REALIZATION (Admin/Superadmin/Finance — approved or ongoing campaigns)
// ============================================================

const addRealizationSchema = z.object({
  campaignId: z.string().uuid("ID SKP tidak valid"),
  invoiceNumber: z.string().min(1, "Nomor invoice harus diisi"),
  amount: z.coerce.number().min(1, "Nominal harus lebih dari 0"),
  realizationDate: z
    .string()
    .min(1, "Tanggal realisasi harus diisi")
    .refine(
      (val) => new Date(val) <= new Date(),
      "Tanggal realisasi tidak boleh lebih dari hari ini"
    ),
});

export type AddRealizationResult = {
  error?: string;
  success?: boolean;
  newActualSpent?: number;
  percentSpent?: number;
};

export async function addRealizationAction(
  data: z.infer<typeof addRealizationSchema>
): Promise<AddRealizationResult> {
  try {
    const { supabase, userId, profile } = await requireActiveUser();

    if (!["admin", "superadmin", "finance"].includes(profile.role)) {
      return { error: "Hanya Admin atau Finance yang dapat mencatat realisasi" };
    }

    const parsed = addRealizationSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { campaignId, invoiceNumber, amount, realizationDate } = parsed.data;

    const { data: campaign, error: fetchError } = await supabase
      .from("campaigns")
      .select("id, status, actual_spent, requested_budget, is_national, distributor_id")
      .eq("id", campaignId)
      .single();

    if (fetchError || !campaign) return { error: "SKP tidak ditemukan" };

    // SKP induk nasional tidak menerima realisasi — dicatat di klaim turunan.
    const nationalError = nationalParentActivityError(campaign);
    if (nationalError) return { error: nationalError };

    // Alur Klaim via Pusat Fase 8: realisasi SKP distributor berasal dari
    // invoice klaim (Teruskan ke Finance / Submit Klaim) — mencatatnya di sini
    // membuat angka dobel. Berlaku untuk semua peran; trigger database
    // realizations_guard_distributor_skp menolak hal yang sama untuk Finance.
    const manualError = manualRealizationError({
      distributor_id: campaign.distributor_id ?? null,
    });
    if (manualError) return { error: manualError };

    const allowedStatuses: CampaignStatus[] = ["approved", "ongoing", "paid"];
    if (!allowedStatuses.includes(campaign.status as CampaignStatus)) {
      return {
        error:
          "Realisasi hanya dapat dicatat pada SKP berstatus Approved, Ongoing, atau Paid",
      };
    }

    const { error: insertError } = await supabase.from("realizations").insert({
      campaign_id: campaignId,
      invoice_number: invoiceNumber,
      amount,
      realization_date: realizationDate,
      created_by: userId,
    });

    if (insertError) return { error: insertError.message };

    // Transition approved/paid → ongoing so the next claim cycle can begin
    if (campaign.status === "approved" || campaign.status === "paid") {
      await supabase
        .from("campaigns")
        .update({ status: "ongoing" as CampaignStatus })
        .eq("id", campaignId);

      // A paid campaign already went through a full claim cycle — reset its
      // claim_item_verifications so the next claim starts verification from
      // scratch instead of inheriting the previous cycle's decisions.
      // Best-effort: the transition above already succeeded.
      if (campaign.status === "paid") {
        try {
          await resetAllClaimItemVerifications(createAdminClient(), campaignId);
        } catch (resetErr) {
          console.error("[addRealizationAction] claim_item_verifications reset error:", resetErr);
        }
      }
    }

    const newActualSpent = campaign.actual_spent + amount;
    const percentSpent =
      campaign.requested_budget > 0
        ? (newActualSpent / campaign.requested_budget) * 100
        : 0;

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    return { success: true, newActualSpent, percentSpent };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// DELETE REALIZATION (Admin/Superadmin/Finance)
// ============================================================

export async function deleteRealizationAction(
  realizationId: string,
  campaignId: string
): Promise<{ error?: string; success?: boolean }> {
  try {
    const { supabase, profile } = await requireActiveUser();

    if (!["admin", "superadmin", "finance"].includes(profile.role)) {
      return { error: "Hanya Admin atau Finance yang dapat menghapus realisasi" };
    }

    const { error } = await supabase
      .from("realizations")
      .delete()
      .eq("id", realizationId);

    if (error) return { error: error.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");
    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// SUBMIT KLAIM pindah ke app/actions/claim-flow.ts (Alur Klaim via Pusat
// Fase 7): submitClaimDirectAction mewajibkan No. / Nilai / Tanggal Invoice dan
// berjalan lewat fungsi database submit_claim_direct. Submit Klaim lama (nominal
// ketikan cabang, menunggu realisasi Finance) sudah dihapus.
// ============================================================

// ============================================================
// CANCEL KLAIM (Distributor — claim_submitted → ongoing;
// admin/superadmin can also use this as a fallback)
// ============================================================

export async function cancelKlaimAction(
  campaignId: string
): Promise<{ error?: string; success?: boolean }> {
  try {
    const { supabase, userId, profile } = await requireActiveUser();

    if (!["distributor", "admin", "superadmin"].includes(profile.role)) {
      return { error: "Hanya distributor atau admin yang dapat membatalkan klaim" };
    }

    const { data: campaign } = await supabase
      .from("campaigns")
      .select(
        "id, status, distributor_id, region_id, claim_submitted_by, parent_campaign_id, claim_owner_id, pre_pusat_status"
      )
      .eq("id", campaignId)
      .single();

    if (!campaign) return { error: "SKP tidak ditemukan" };

    const guardError = distributorClaimActionError(
      { ...profile, id: userId },
      {
        distributor_id: campaign.distributor_id ?? null,
        region_id: campaign.region_id ?? null,
        parent_campaign_id: campaign.parent_campaign_id ?? null,
        claim_owner_id: campaign.claim_owner_id ?? null,
      }
    );
    if (guardError) return { error: guardError };

    if (campaign.status !== "claim_submitted") {
      return {
        error: "Hanya SKP berstatus Klaim Diajukan yang dapat dibatalkan",
      };
    }

    // Alur Klaim via Pusat Fase 5: klaim yang diteruskan lewat Pusat tidak
    // dibatalkan dari sini (juga oleh admin) — petugas Pusat menariknya lewat
    // Tarik ke Pusat. Trigger database menolak hal yang sama untuk cabang.
    const pusatRouteError = cancelClaimPusatRouteError({
      status: campaign.status,
      pre_pusat_status: campaign.pre_pusat_status ?? null,
    });
    if (pusatRouteError) return { error: pusatRouteError };

    // Fase 9: hanya pemegang klaim (dan admin) yang boleh membatalkan.
    const holderError = claimHolderActionError(
      { id: userId, role: profile.role },
      { status: campaign.status, claim_submitted_by: campaign.claim_submitted_by ?? null }
    );
    if (holderError) return { error: holderError };

    const { error } = await supabase
      .from("campaigns")
      .update({
        status: "ongoing" as CampaignStatus,
        claim_amount: null,
        claim_submitted_at: null,
        claim_submitted_by: null,
      })
      .eq("id", campaignId);

    if (error) return { error: error.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    // Best-effort: the status change above already succeeded, so a failure
    // recording history shouldn't fail the action.
    try {
      await supabase.from("claim_events").insert({
        campaign_id: campaignId,
        actor_id: userId,
        action: "cancelled",
        claim_amount: null,
      });
    } catch (historyErr) {
      console.error("[cancelKlaimAction] claim_events insert error:", historyErr);
    }

    // Best-effort: the status change above already succeeded. Clears every
    // decision finance made so far — resubmitting starts verification over
    // from scratch (Phase 3's "loop revisi" reset rule).
    try {
      await resetAllClaimItemVerifications(createAdminClient(), campaignId);
    } catch (resetErr) {
      console.error("[cancelKlaimAction] claim_item_verifications reset error:", resetErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// UPDATE CLAIM AMOUNT (Distributor — Phase 3 loop revisi: edits the
// claimed nominal while its verification item is revision_requested,
// without cancelling the claim; admin/superadmin as a fallback)
// ============================================================

const updateClaimAmountSchema = z.object({
  claimAmount: z.coerce.number().min(1, "Nominal klaim harus lebih dari 0"),
});

export async function updateClaimAmountAction(
  campaignId: string,
  claimAmount: number
): Promise<{ error?: string; success?: boolean }> {
  try {
    const { supabase, userId, profile } = await requireActiveUser();

    if (!["distributor", "admin", "superadmin"].includes(profile.role)) {
      return { error: "Hanya distributor atau admin yang dapat mengedit nominal klaim" };
    }

    const parsed = updateClaimAmountSchema.safeParse({ claimAmount });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Nominal klaim tidak valid" };
    }

    const { data: campaign } = await supabase
      .from("campaigns")
      .select(
        "id, status, distributor_id, region_id, claim_submitted_by, parent_campaign_id, claim_owner_id, claim_invoice_realization_id"
      )
      .eq("id", campaignId)
      .single();

    if (!campaign) return { error: "SKP tidak ditemukan" };

    const guardError = distributorClaimActionError(
      { ...profile, id: userId },
      {
        distributor_id: campaign.distributor_id ?? null,
        region_id: campaign.region_id ?? null,
        parent_campaign_id: campaign.parent_campaign_id ?? null,
        claim_owner_id: campaign.claim_owner_id ?? null,
      }
    );
    if (guardError) return { error: guardError };

    if (campaign.status !== "claim_submitted") {
      return {
        error: "Nominal klaim hanya dapat diedit saat SKP berstatus Klaim Diajukan",
      };
    }

    // Alur Klaim via Pusat Fase 3 & 7: nominal klaim ber-invoice adalah Nilai
    // Invoice yang tersimpan sebagai baris realisasi — mengubah claim_amount
    // saja akan membuat keduanya berbeda. Jalurnya Ubah Invoice.
    if (campaign.claim_invoice_realization_id) {
      return {
        error: "Nominal klaim ini adalah Nilai Invoice — ubah lewat Ubah Invoice",
      };
    }

    // Fase 9: hanya pemegang klaim (dan admin) yang boleh mengubah nominal.
    const holderError = claimHolderActionError(
      { id: userId, role: profile.role },
      { status: campaign.status, claim_submitted_by: campaign.claim_submitted_by ?? null }
    );
    if (holderError) return { error: holderError };

    const { data: item } = await supabase
      .from("claim_item_verifications")
      .select("id, status")
      .eq("campaign_id", campaignId)
      .eq("item_type", "amount")
      .maybeSingle();

    if (!item || item.status !== "revision_requested") {
      return {
        error:
          "Nominal klaim hanya dapat diedit saat item verifikasi nominal berstatus Revisi Diminta",
      };
    }

    const { error } = await supabase
      .from("campaigns")
      .update({ claim_amount: parsed.data.claimAmount })
      .eq("id", campaignId);

    if (error) return { error: error.message };

    revalidatePath(`/campaigns/${campaignId}`);

    // Best-effort: the amount above already saved, so a failure resetting
    // the item shouldn't fail the whole action — worst case finance sees a
    // stale revision_requested item next to the new amount.
    try {
      await resetClaimItemToPending(createAdminClient(), campaignId, { itemType: "amount" });
    } catch (resetErr) {
      console.error("[updateClaimAmountAction] claim_item_verifications reset error:", resetErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// APPROVE KLAIM (Finance/Admin/Superadmin —
// claim_submitted → claim_verified)
// ============================================================

export async function approveClaimAction(
  campaignId: string
): Promise<{ error?: string; success?: boolean }> {
  try {
    const { supabase, userId, profile } = await requireActiveUser();

    if (!["finance", "admin", "superadmin"].includes(profile.role)) {
      return { error: "Hanya Finance atau Admin yang dapat meng-approve klaim" };
    }

    const { data: campaign } = await supabase
      .from("campaigns")
      .select("id, status, name, skp_number, distributor_id")
      .eq("id", campaignId)
      .single();

    if (!campaign || campaign.status !== "claim_submitted") {
      return { error: "Hanya SKP berstatus Klaim Diajukan yang dapat di-approve" };
    }

    // Gate: every item (documents + nominal) must be accepted first, except
    // optional documents nobody uploaded or asked for (lib/claim-approval.ts;
    // the database repeats this check, migration 108). An empty result also
    // blocks — it means the per-item rows haven't been created for this claim
    // yet (e.g. legacy claim_submitted from before this feature), and there's
    // nothing to point to for having verified it; admin/superadmin keep the
    // markAsPaidAction shortcut for those.
    const { data: items } = await supabase
      .from("claim_item_verifications")
      .select("status, document_type_id, is_required, revision_requested_before")
      .eq("campaign_id", campaignId);

    // File hanya menentukan untuk dokumen opsional yang belum diputuskan.
    // Klien sistem: jangan bergantung pada file yang terlihat lewat RLS.
    const undecidedOptionalIds = (items ?? [])
      .filter((i) => !i.is_required && i.status === "pending")
      .flatMap((i) => (i.document_type_id ? [i.document_type_id] : []));
    const withFile = new Set<string | null>();
    if (undecidedOptionalIds.length > 0) {
      const { data: files, error: filesError } = await createAdminClient()
        .from("campaign_files")
        .select("document_type_id")
        .eq("campaign_id", campaignId)
        .in("document_type_id", undecidedOptionalIds);
      if (filesError) return { error: filesError.message };
      for (const f of files ?? []) withFile.add(f.document_type_id);
    }

    const ready = claimApprovalReady(
      (items ?? []).map((i) => ({
        status: i.status,
        isRequired: i.is_required,
        revisionRequestedBefore: i.revision_requested_before,
        hasFile: withFile.has(i.document_type_id),
      }))
    );
    if (!ready) {
      return {
        error:
          "Approve Klaim hanya dapat dilakukan setelah semua item (dokumen & nominal) berstatus Accepted",
      };
    }

    const { error } = await supabase
      .from("campaigns")
      .update({ status: "claim_verified" as CampaignStatus })
      .eq("id", campaignId);

    if (error) return { error: error.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    // Best-effort: the status change above already succeeded, so a failure
    // recording history shouldn't fail the action.
    try {
      await supabase.from("claim_events").insert({
        campaign_id: campaignId,
        actor_id: userId,
        action: "claim_verified",
        claim_amount: null,
      });
    } catch (historyErr) {
      console.error("[approveClaimAction] claim_events insert error:", historyErr);
    }

    // Best-effort: the status change above already succeeded, so a failure
    // sending the "silakan kirim hardcopy" notification shouldn't fail the
    // action.
    try {
      await notifyClaimApproved({
        actorId: userId,
        campaignId,
        campaignName: campaign.name,
        skpNumber: campaign.skp_number ?? null,
        distributorId: campaign.distributor_id,
      });
    } catch (notifyErr) {
      console.error("[approveClaimAction] Notification error:", notifyErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

/**
 * Alur Klaim via Pusat Fase 9: lonceng (+ pop-up realtime) untuk kabar
 * disetujui / dibayar. Lepas dari email — gagal menyimpannya tidak
 * membatalkan email.
 */
async function insertClaimOutcomeNotification(
  admin: ReturnType<typeof createAdminClient>,
  opts: {
    content: NotificationContent;
    recipientIds: string[];
    campaignId: string;
    actorId: string;
  }
) {
  try {
    await insertNotifications(admin, {
      ...opts.content,
      recipientIds: opts.recipientIds,
      campaignId: opts.campaignId,
      actorId: opts.actorId,
    });
  } catch (notifErr) {
    console.error("[claim outcome] notifications insert error:", notifErr);
  }
}

async function notifyClaimApproved(opts: {
  actorId: string;
  campaignId: string;
  campaignName: string;
  skpNumber: string | null;
  distributorId: string | null;
}) {
  if (!opts.distributorId) return;
  const admin = createAdminClient();

  // Jalur Pusat: cabang pemegang klaim + petugas Pusat. Selain itu aturan
  // lama: pemegang klaim + Pusat perusahaan SKP + Pusat induk.
  const recipients = await fetchClaimOutcomeRecipients(admin, opts.campaignId);
  if (recipients.length === 0) return;

  await insertClaimOutcomeNotification(admin, {
    content: buildClaimApprovedNotification({
      skpNumber: opts.skpNumber,
      campaignName: opts.campaignName,
    }),
    recipientIds: recipients.map((r) => r.id),
    campaignId: opts.campaignId,
    actorId: opts.actorId,
  });

  await sendClaimApprovedEmail({
    to: recipients,
    campaignId: opts.campaignId,
    campaignName: opts.campaignName,
  });
}

// ============================================================
// AKAN SEGERA DIBAYAR (Finance/Admin/Superadmin —
// claim_verified → ready_to_pay; pure transition, no email/fields)
// ============================================================

export async function markReadyToPayAction(
  campaignId: string
): Promise<{ error?: string; success?: boolean }> {
  try {
    const { supabase, userId, profile } = await requireActiveUser();

    if (!["finance", "admin", "superadmin"].includes(profile.role)) {
      return {
        error: "Hanya Finance atau Admin yang dapat menandai SKP Akan Segera Dibayar",
      };
    }

    const { data: campaign } = await supabase
      .from("campaigns")
      .select("id, status")
      .eq("id", campaignId)
      .single();

    if (!campaign || campaign.status !== "claim_verified") {
      return {
        error:
          "Hanya SKP berstatus Terverifikasi yang dapat ditandai Akan Segera Dibayar",
      };
    }

    const { error } = await supabase
      .from("campaigns")
      .update({ status: "ready_to_pay" as CampaignStatus })
      .eq("id", campaignId);

    if (error) return { error: error.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    // Best-effort: the status change above already succeeded, so a failure
    // recording history shouldn't fail the action.
    try {
      await supabase.from("claim_events").insert({
        campaign_id: campaignId,
        actor_id: userId,
        action: "ready_to_pay",
        claim_amount: null,
      });
    } catch (historyErr) {
      console.error("[markReadyToPayAction] claim_events insert error:", historyErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// MARK AS PAID (Finance: ready_to_pay → paid;
// Admin/Superadmin also from claim_submitted/claim_verified as a
// transition fallback for claims that predate the verification flow)
// ============================================================

const markAsPaidSchema = z.object({
  paidDate: z
    .string()
    .optional()
    .refine(
      (val) => !val || new Date(val) <= new Date(),
      "Tanggal bayar tidak boleh lebih dari hari ini"
    ),
  note: z.string().trim().max(500, "Catatan maksimal 500 karakter").optional(),
});

export async function markAsPaidAction(
  campaignId: string,
  paidDate?: string,
  note?: string
): Promise<{ error?: string; success?: boolean }> {
  try {
    const { supabase, userId, profile } = await requireActiveUser();

    if (!["finance", "admin", "superadmin"].includes(profile.role)) {
      return { error: "Hanya Finance atau Admin yang dapat menandai SKP sebagai Paid" };
    }

    const parsed = markAsPaidSchema.safeParse({ paidDate, note });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { data: campaign } = await supabase
      .from("campaigns")
      .select("id, status, name, skp_number, claim_amount, distributor_id")
      .eq("id", campaignId)
      .single();

    const payableStatuses: CampaignStatus[] =
      profile.role === "finance"
        ? ["ready_to_pay"]
        : ["claim_submitted", "claim_verified", "ready_to_pay"];

    if (!campaign || !payableStatuses.includes(campaign.status as CampaignStatus)) {
      return {
        error:
          profile.role === "finance"
            ? "Hanya SKP berstatus Akan Segera Dibayar yang dapat ditandai Paid"
            : "Hanya SKP berstatus Klaim Diajukan, Terverifikasi, atau Akan Segera Dibayar yang dapat ditandai Paid",
      };
    }

    const paidAt = parsed.data.paidDate
      ? new Date(parsed.data.paidDate).toISOString()
      : new Date().toISOString();
    const paidNote = parsed.data.note || null;

    const { error } = await supabase
      .from("campaigns")
      .update({
        status: "paid" as CampaignStatus,
        paid_at: paidAt,
        paid_note: paidNote,
      })
      .eq("id", campaignId);

    if (error) return { error: error.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    // Best-effort: the status change above already succeeded, so a failure
    // sending notifications shouldn't fail the action.
    try {
      await notifyMarkedAsPaid({
        actorId: userId,
        campaignId,
        campaignName: campaign.name,
        skpNumber: campaign.skp_number ?? null,
        claimAmount: campaign.claim_amount,
        distributorId: campaign.distributor_id,
        paidAt,
        paidNote,
      });
    } catch (notifyErr) {
      console.error("[markAsPaidAction] Notification error:", notifyErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

async function notifyMarkedAsPaid(opts: {
  actorId: string;
  campaignId: string;
  campaignName: string;
  skpNumber: string | null;
  claimAmount: number | null;
  distributorId: string | null;
  paidAt: string;
  paidNote: string | null;
}) {
  if (!opts.distributorId) return;
  const admin = createAdminClient();

  // Jalur Pusat: cabang pemegang klaim + petugas Pusat. Selain itu aturan
  // lama: pemegang klaim + Pusat perusahaan SKP + Pusat induk.
  const recipients = await fetchClaimOutcomeRecipients(admin, opts.campaignId);
  if (recipients.length === 0) return;

  await insertClaimOutcomeNotification(admin, {
    content: buildClaimPaidNotification({
      skpNumber: opts.skpNumber,
      campaignName: opts.campaignName,
      claimAmount: opts.claimAmount,
      paidAt: opts.paidAt,
      paidNote: opts.paidNote,
    }),
    recipientIds: recipients.map((r) => r.id),
    campaignId: opts.campaignId,
    actorId: opts.actorId,
  });

  await sendMarkedAsPaidEmail({
    to: recipients,
    campaignId: opts.campaignId,
    campaignName: opts.campaignName,
    claimAmount: opts.claimAmount,
    paidAt: opts.paidAt,
    paidNote: opts.paidNote,
  });
}

// ============================================================
// MARK AS COMPLETED (Finance/Admin — paid → completed)
// ============================================================

export async function markAsCompletedAction(
  campaignId: string
): Promise<{ error?: string; success?: boolean }> {
  try {
    const { supabase, profile } = await requireActiveUser();

    if (!["finance", "admin", "superadmin"].includes(profile.role)) {
      return { error: "Tidak memiliki izin untuk menyelesaikan SKP" };
    }

    const { data: campaign } = await supabase
      .from("campaigns")
      .select("id, status")
      .eq("id", campaignId)
      .single();

    if (!campaign || campaign.status !== "paid") {
      return {
        error: "Hanya SKP berstatus Paid yang dapat diselesaikan",
      };
    }

    const { error } = await supabase
      .from("campaigns")
      .update({ status: "completed" as CampaignStatus })
      .eq("id", campaignId);

    if (error) return { error: error.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");
    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}
