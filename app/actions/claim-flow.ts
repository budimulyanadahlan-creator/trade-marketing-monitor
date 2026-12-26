"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import {
  sendClaimForwardedToFinanceEmail,
  sendClaimPulledBackToPusatEmail,
  sendClaimReturnedToCabangEmail,
  sendClaimSentToPusatEmail,
  sendClaimWithdrawnFromPusatEmail,
} from "@/lib/email";
import { distributorClaimActionError } from "@/lib/distributor-campaign-guard";
import {
  forwardToFinanceError,
  pullBackToPusatError,
  returnToCabangError,
  sendToPusatError,
  submitClaimDirectError,
  todayInJakarta,
  updateClaimInvoiceError,
  withdrawFromPusatError,
} from "@/lib/claim-flow-route";
import {
  fetchActiveFinanceIds,
  fetchClaimActivityMissing,
  fetchMissingClaimDocuments,
  fetchPusatOfficerIds,
  fetchUserRecipients,
} from "@/lib/claim-flow-route-data";
import {
  buildClaimForwardedToFinanceNotification,
  buildClaimInvoiceUpdatedNotification,
  buildClaimPulledBackToPusatNotification,
  buildClaimReturnedToCabangNotification,
  buildClaimSentToPusatNotification,
  buildClaimSubmittedNotification,
  buildClaimWithdrawnFromPusatNotification,
  insertNotifications,
} from "@/lib/notifications";
import type { DistributorScope } from "@/types/database";

/**
 * Aksi alur klaim via Pusat (plans/plan-alur-klaim-via-pusat.md).
 *
 * Aturannya di lib/claim-flow-route.ts; perpindahan statusnya dijalankan
 * fungsi database berhak layanan (migrasi 089–094) yang memeriksa ulang
 * aturan yang sama — distributor tidak punya policy UPDATE untuk perpindahan ini.
 */

type ActionResult = { error?: string; success?: boolean };

type CampaignForSend = {
  id: string;
  status: string;
  name: string;
  skp_number: string | null;
  promotion_category_id: string | null;
  claim_activity_id: string | null;
  distributor_id: string | null;
  region_id: string | null;
  is_national: boolean | null;
  parent_campaign_id: string | null;
  claim_owner_id: string | null;
  /** Akun yang mengirim klaim (pemegang klaim). Hanya dipilih aksi Fase 4. */
  claim_submitted_by?: string | null;
  /** Status asal sebelum Kirim ke Pusat. Hanya dipilih aksi Fase 5. */
  pre_pusat_status?: string | null;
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
        "id, status, name, skp_number, promotion_category_id, claim_activity_id, distributor_id, region_id, is_national, parent_campaign_id, claim_owner_id, distributor:distributors(name, parent_distributor_id), region:regions(name)"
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
    const [officerIds, activityMissing] = await Promise.all([
      fetchPusatOfficerIds(admin, {
        distributor_id: campaign.distributor_id ?? null,
        distributor_parent_id: distributorParentId,
      }),
      fetchClaimActivityMissing(admin, campaign),
    ]);

    const error = sendToPusatError({
      actor: { id: user.id, role: profile.role },
      campaign: { status: campaign.status, is_national: campaign.is_national },
      officerIds,
      accessError,
      activityMissing,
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

  // Dokumen Pusat adalah tugas penerimanya sendiri, bukan kekurangan kiriman.
  const missingDocumentNames = await fetchMissingClaimDocuments(admin, campaign)
    .then((missing) => missing.cabang)
    .catch(() => [] as string[]);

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

// ============================================================
// TERUSKAN KE FINANCE (Fase 3) — Menunggu Pusat → Klaim Diajukan
// ============================================================

export type ForwardToFinanceInput = {
  invoiceNumber: string;
  invoiceAmount: number;
  /** "YYYY-MM-DD". */
  invoiceDate: string;
};

/**
 * Petugas Pusat efektif (atau admin) meneruskan klaim ke Finance dengan
 * No. / Nilai / Tanggal Invoice. Fungsi database forward_claim_to_finance
 * (migrasi 090) menyimpan invoice sebagai baris realisasi, mengisi
 * claim_amount, memindah status, membuat item verifikasi, dan mencatat
 * riwayat dalam satu transaksi. Dokumen Pusat wajib yang kosong memblokir;
 * dokumen cabang yang kurang tidak.
 */
export async function forwardToFinanceAction(
  campaignId: string,
  input: ForwardToFinanceInput
): Promise<ActionResult> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { error: "Unauthorized" };

    const { data: profile } = await supabase
      .from("users")
      .select("role, is_active, full_name")
      .eq("id", user.id)
      .single();
    if (!profile?.is_active) return { error: "Akun tidak aktif" };

    // RLS membatasi ke SKP yang boleh dilihat akun ini.
    const { data: campaignRaw } = await supabase
      .from("campaigns")
      .select(
        "id, status, name, skp_number, promotion_category_id, claim_activity_id, distributor_id, region_id, is_national, parent_campaign_id, claim_owner_id, distributor:distributors(name, parent_distributor_id), region:regions(name)"
      )
      .eq("id", campaignId)
      .single();
    if (!campaignRaw) return { error: "SKP tidak ditemukan" };
    const campaign = campaignRaw as unknown as CampaignForSend;

    const invoice = {
      number: typeof input?.invoiceNumber === "string" ? input.invoiceNumber.trim() : "",
      amount: Number(input?.invoiceAmount),
      date: typeof input?.invoiceDate === "string" ? input.invoiceDate : "",
    };

    const admin = createAdminClient();
    const [officerIds, missingDocuments, activityMissing] = await Promise.all([
      fetchPusatOfficerIds(admin, {
        distributor_id: campaign.distributor_id ?? null,
        distributor_parent_id: campaign.distributor?.parent_distributor_id ?? null,
      }),
      fetchMissingClaimDocuments(admin, campaign),
      fetchClaimActivityMissing(admin, campaign),
    ]);

    const error = forwardToFinanceError({
      actor: { id: user.id, role: profile.role },
      campaign: { status: campaign.status },
      officerIds,
      invoice,
      today: todayInJakarta(),
      missingPusatDocuments: missingDocuments.pusat,
      activityMissing,
    });
    if (error) return { error };

    const { error: rpcError } = await admin.rpc("forward_claim_to_finance", {
      p_campaign_id: campaignId,
      p_actor_id: user.id,
      p_invoice_number: invoice.number,
      p_invoice_amount: invoice.amount,
      p_invoice_date: invoice.date,
    });
    if (rpcError) return { error: rpcError.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    // Best-effort: klaim sudah diteruskan; gagal memberi tahu tidak membatalkannya.
    try {
      await notifyForwardedToFinance(admin, {
        campaign,
        actorId: user.id,
        forwarderName: profile.full_name ?? null,
        invoice: { number: invoice.number, amount: invoice.amount, date: invoice.date },
      });
    } catch (notifyErr) {
      console.error("[forwardToFinanceAction] Notification error:", notifyErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

/**
 * Lonceng (+ pop-up realtime) dan email ke semua akun Finance aktif. Dua
 * langkah ini saling lepas: gagal satu tidak membatalkan yang lain.
 */
async function notifyForwardedToFinance(
  admin: ReturnType<typeof createAdminClient>,
  opts: {
    campaign: CampaignForSend;
    actorId: string;
    forwarderName: string | null;
    invoice: { number: string; amount: number; date: string };
    /** true = Submit Klaim langsung dari cabang (jalur tanpa Pusat, Fase 7). */
    direct?: boolean;
  }
) {
  const { campaign, invoice } = opts;
  const content = {
    skpNumber: campaign.skp_number,
    campaignName: campaign.name,
    invoiceNumber: invoice.number,
    invoiceAmount: invoice.amount,
  };
  const recipientIds = (await fetchActiveFinanceIds(admin)).filter((id) => id !== opts.actorId);
  if (recipientIds.length === 0) return;

  try {
    await insertNotifications(admin, {
      ...(opts.direct
        ? buildClaimSubmittedNotification({ ...content, submitterName: opts.forwarderName })
        : buildClaimForwardedToFinanceNotification({
            ...content,
            forwarderName: opts.forwarderName,
          })),
      recipientIds,
      campaignId: campaign.id,
      actorId: opts.actorId,
    });
  } catch (notifErr) {
    console.error("[notifyForwardedToFinance] notifications insert error:", notifErr);
  }

  const to = await fetchUserRecipients(admin, recipientIds);
  if (to.length === 0) return;

  const missingDocumentNames = await fetchMissingClaimDocuments(admin, campaign)
    .then((missing) => [...missing.pusat, ...missing.cabang])
    .catch(() => [] as string[]);

  await sendClaimForwardedToFinanceEmail({
    to,
    campaignId: campaign.id,
    campaignName: campaign.name,
    skpNumber: campaign.skp_number,
    distributorName: campaign.distributor?.name ?? null,
    regionName: campaign.region?.name ?? null,
    forwarderName: opts.forwarderName,
    invoiceNumber: invoice.number,
    invoiceAmount: invoice.amount,
    invoiceDate: invoice.date,
    missingDocumentNames,
    direct: opts.direct,
  });
}

// ============================================================
// SUBMIT KLAIM tanpa tahap Pusat (Fase 7) — Disetujui / Berjalan / Dibayar →
// Klaim Diajukan
// ============================================================

/**
 * Di perusahaan tanpa petugas Pusat efektif, cabang (atau admin) mengajukan
 * klaim langsung ke Finance dengan No. / Nilai / Tanggal Invoice — tanpa
 * menunggu realisasi Finance. Fungsi database submit_claim_direct (migrasi 094)
 * menyimpan invoice sebagai baris realisasi, mengisi claim_amount, memindah
 * status, membuat item verifikasi, dan mencatat riwayat dalam satu transaksi.
 * Dokumen yang kurang tidak memblokir; peringatannya ditampilkan di dialog.
 */
export async function submitClaimDirectAction(
  campaignId: string,
  input: ForwardToFinanceInput
): Promise<ActionResult> {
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
        "id, status, name, skp_number, promotion_category_id, claim_activity_id, distributor_id, region_id, is_national, parent_campaign_id, claim_owner_id, distributor:distributors(name, parent_distributor_id), region:regions(name)"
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

    const invoice = {
      number: typeof input?.invoiceNumber === "string" ? input.invoiceNumber.trim() : "",
      amount: Number(input?.invoiceAmount),
      date: typeof input?.invoiceDate === "string" ? input.invoiceDate : "",
    };

    const admin = createAdminClient();
    const [officerIds, activityMissing] = await Promise.all([
      fetchPusatOfficerIds(admin, {
        distributor_id: campaign.distributor_id ?? null,
        distributor_parent_id: distributorParentId,
      }),
      fetchClaimActivityMissing(admin, campaign),
    ]);

    const error = submitClaimDirectError({
      actor: { id: user.id, role: profile.role },
      campaign: { status: campaign.status, is_national: campaign.is_national },
      officerIds,
      accessError,
      activityMissing,
      invoice,
      today: todayInJakarta(),
    });
    if (error) return { error };

    const { error: rpcError } = await admin.rpc("submit_claim_direct", {
      p_campaign_id: campaignId,
      p_actor_id: user.id,
      p_invoice_number: invoice.number,
      p_invoice_amount: invoice.amount,
      p_invoice_date: invoice.date,
    });
    if (rpcError) return { error: rpcError.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    // Best-effort: klaim sudah diajukan; gagal memberi tahu tidak membatalkannya.
    try {
      await notifyForwardedToFinance(admin, {
        campaign,
        actorId: user.id,
        forwarderName: profile.full_name ?? null,
        invoice: { number: invoice.number, amount: invoice.amount, date: invoice.date },
        direct: true,
      });
    } catch (notifyErr) {
      console.error("[submitClaimDirectAction] Notification error:", notifyErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// KEMBALIKAN KE CABANG (Fase 4) — Menunggu Pusat → status semula
// ============================================================

const CAMPAIGN_SELECT_WITH_SENDER =
  "id, status, name, skp_number, promotion_category_id, claim_activity_id, distributor_id, region_id, is_national, parent_campaign_id, claim_owner_id, claim_submitted_by, distributor:distributors(name, parent_distributor_id), region:regions(name)";

/**
 * Petugas Pusat efektif (atau admin) mengembalikan klaim ke cabang dengan
 * catatan wajib. Fungsi database return_claim_to_cabang (migrasi 091)
 * memulihkan status semula, menyimpan catatan di pusat_return_note, dan
 * mencatat riwayat. Cabang pengirim diberi tahu beserta catatannya.
 */
export async function returnToCabangAction(campaignId: string, note: string): Promise<ActionResult> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { error: "Unauthorized" };

    const { data: profile } = await supabase
      .from("users")
      .select("role, is_active, full_name")
      .eq("id", user.id)
      .single();
    if (!profile?.is_active) return { error: "Akun tidak aktif" };

    // RLS membatasi ke SKP yang boleh dilihat akun ini.
    const { data: campaignRaw } = await supabase
      .from("campaigns")
      .select(CAMPAIGN_SELECT_WITH_SENDER)
      .eq("id", campaignId)
      .single();
    if (!campaignRaw) return { error: "SKP tidak ditemukan" };
    const campaign = campaignRaw as unknown as CampaignForSend;

    const trimmedNote = typeof note === "string" ? note.trim() : "";

    const admin = createAdminClient();
    const officerIds = await fetchPusatOfficerIds(admin, {
      distributor_id: campaign.distributor_id ?? null,
      distributor_parent_id: campaign.distributor?.parent_distributor_id ?? null,
    });

    const error = returnToCabangError({
      actor: { id: user.id, role: profile.role },
      campaign: { status: campaign.status },
      officerIds,
      note: trimmedNote,
    });
    if (error) return { error };

    const { error: rpcError } = await admin.rpc("return_claim_to_cabang", {
      p_campaign_id: campaignId,
      p_actor_id: user.id,
      p_note: trimmedNote,
    });
    if (rpcError) return { error: rpcError.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    // Best-effort: klaim sudah dikembalikan; gagal memberi tahu tidak membatalkannya.
    try {
      await notifyReturnedToCabang(admin, {
        campaign,
        // Pengirim yang mengembalikan klaimnya sendiri tidak perlu diberi tahu.
        recipientIds: [campaign.claim_submitted_by ?? null].filter(
          (id): id is string => !!id && id !== user.id
        ),
        actorId: user.id,
        returnerName: profile.full_name ?? null,
        note: trimmedNote,
      });
    } catch (notifyErr) {
      console.error("[returnToCabangAction] Notification error:", notifyErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

/**
 * Lonceng (+ pop-up realtime) dan email ke cabang pengirim, berisi catatan
 * Pusat. Dua langkah ini saling lepas: gagal satu tidak membatalkan yang lain.
 */
async function notifyReturnedToCabang(
  admin: ReturnType<typeof createAdminClient>,
  opts: {
    campaign: CampaignForSend;
    recipientIds: string[];
    actorId: string;
    returnerName: string | null;
    note: string;
  }
) {
  if (opts.recipientIds.length === 0) return;
  const { campaign } = opts;

  try {
    await insertNotifications(admin, {
      ...buildClaimReturnedToCabangNotification({
        skpNumber: campaign.skp_number,
        campaignName: campaign.name,
        returnerName: opts.returnerName,
        note: opts.note,
      }),
      recipientIds: opts.recipientIds,
      campaignId: campaign.id,
      actorId: opts.actorId,
    });
  } catch (notifErr) {
    console.error("[notifyReturnedToCabang] notifications insert error:", notifErr);
  }

  const to = await fetchUserRecipients(admin, opts.recipientIds);
  if (to.length === 0) return;
  await sendClaimReturnedToCabangEmail({
    to,
    campaignId: campaign.id,
    campaignName: campaign.name,
    skpNumber: campaign.skp_number,
    distributorName: campaign.distributor?.name ?? null,
    regionName: campaign.region?.name ?? null,
    returnerName: opts.returnerName,
    note: opts.note,
  });
}

// ============================================================
// TARIK KEMBALI (Fase 4) — Menunggu Pusat → status semula, oleh pengirim
// ============================================================

/**
 * Akun yang mengirim klaim (atau admin) menariknya kembali selama masih
 * Menunggu Pusat. Fungsi database withdraw_claim_from_pusat (migrasi 091)
 * memulihkan status semula dan mencatat riwayat. Petugas Pusat diberi tahu
 * supaya berhenti mengerjakannya.
 */
export async function withdrawFromPusatAction(campaignId: string): Promise<ActionResult> {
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
      .select(CAMPAIGN_SELECT_WITH_SENDER)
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

    const error = withdrawFromPusatError({
      actor: { id: user.id, role: profile.role },
      campaign: {
        status: campaign.status,
        claim_submitted_by: campaign.claim_submitted_by ?? null,
      },
      accessError,
    });
    if (error) return { error };

    const admin = createAdminClient();
    const { error: rpcError } = await admin.rpc("withdraw_claim_from_pusat", {
      p_campaign_id: campaignId,
      p_actor_id: user.id,
    });
    if (rpcError) return { error: rpcError.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    // Best-effort: klaim sudah ditarik; gagal memberi tahu tidak membatalkannya.
    try {
      const officerIds = await fetchPusatOfficerIds(admin, {
        distributor_id: campaign.distributor_id ?? null,
        distributor_parent_id: distributorParentId,
      });
      await notifyWithdrawnFromPusat(admin, {
        campaign,
        // Petugas Pusat yang menarik klaimnya sendiri tidak perlu diberi tahu.
        recipientIds: officerIds.filter((id) => id !== user.id),
        actorId: user.id,
        withdrawerName: profile.full_name ?? null,
      });
    } catch (notifyErr) {
      console.error("[withdrawFromPusatAction] Notification error:", notifyErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

/**
 * Lonceng (+ pop-up realtime) dan email ke petugas Pusat efektif. Dua langkah
 * ini saling lepas: gagal satu tidak membatalkan yang lain.
 */
async function notifyWithdrawnFromPusat(
  admin: ReturnType<typeof createAdminClient>,
  opts: {
    campaign: CampaignForSend;
    recipientIds: string[];
    actorId: string;
    withdrawerName: string | null;
  }
) {
  if (opts.recipientIds.length === 0) return;
  const { campaign } = opts;

  try {
    await insertNotifications(admin, {
      ...buildClaimWithdrawnFromPusatNotification({
        skpNumber: campaign.skp_number,
        campaignName: campaign.name,
        withdrawerName: opts.withdrawerName,
      }),
      recipientIds: opts.recipientIds,
      campaignId: campaign.id,
      actorId: opts.actorId,
    });
  } catch (notifErr) {
    console.error("[notifyWithdrawnFromPusat] notifications insert error:", notifErr);
  }

  const to = await fetchUserRecipients(admin, opts.recipientIds);
  if (to.length === 0) return;
  await sendClaimWithdrawnFromPusatEmail({
    to,
    campaignId: campaign.id,
    campaignName: campaign.name,
    skpNumber: campaign.skp_number,
    distributorName: campaign.distributor?.name ?? null,
    regionName: campaign.region?.name ?? null,
    withdrawerName: opts.withdrawerName,
  });
}

// ============================================================
// TARIK KE PUSAT (Fase 5) — Klaim Diajukan (jalur Pusat) → Menunggu Pusat
// ============================================================

/**
 * Petugas Pusat efektif (atau admin) menarik klaim yang sudah diteruskan,
 * selama Finance belum menyetujuinya. Fungsi database pull_claim_back_to_pusat
 * (migrasi 092) memindah status dan mencatat riwayat; invoice dan keputusan
 * verifikasi tetap tersimpan. Finance diberi tahu supaya berhenti memeriksanya.
 */
export async function pullBackToPusatAction(campaignId: string): Promise<ActionResult> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { error: "Unauthorized" };

    const { data: profile } = await supabase
      .from("users")
      .select("role, is_active, full_name")
      .eq("id", user.id)
      .single();
    if (!profile?.is_active) return { error: "Akun tidak aktif" };

    // RLS membatasi ke SKP yang boleh dilihat akun ini.
    const { data: campaignRaw } = await supabase
      .from("campaigns")
      .select(`${CAMPAIGN_SELECT_WITH_SENDER}, pre_pusat_status`)
      .eq("id", campaignId)
      .single();
    if (!campaignRaw) return { error: "SKP tidak ditemukan" };
    const campaign = campaignRaw as unknown as CampaignForSend;

    const admin = createAdminClient();
    const officerIds = await fetchPusatOfficerIds(admin, {
      distributor_id: campaign.distributor_id ?? null,
      distributor_parent_id: campaign.distributor?.parent_distributor_id ?? null,
    });

    const error = pullBackToPusatError({
      actor: { id: user.id, role: profile.role },
      campaign: {
        status: campaign.status,
        pre_pusat_status: campaign.pre_pusat_status ?? null,
      },
      officerIds,
    });
    if (error) return { error };

    const { error: rpcError } = await admin.rpc("pull_claim_back_to_pusat", {
      p_campaign_id: campaignId,
      p_actor_id: user.id,
    });
    if (rpcError) return { error: rpcError.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    // Best-effort: klaim sudah ditarik; gagal memberi tahu tidak membatalkannya.
    try {
      await notifyPulledBackToPusat(admin, {
        campaign,
        actorId: user.id,
        pullerName: profile.full_name ?? null,
      });
    } catch (notifyErr) {
      console.error("[pullBackToPusatAction] Notification error:", notifyErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

/**
 * Lonceng (+ pop-up realtime) dan email ke semua akun Finance aktif. Dua
 * langkah ini saling lepas: gagal satu tidak membatalkan yang lain.
 */
async function notifyPulledBackToPusat(
  admin: ReturnType<typeof createAdminClient>,
  opts: {
    campaign: CampaignForSend;
    actorId: string;
    pullerName: string | null;
  }
) {
  const { campaign } = opts;
  const recipientIds = (await fetchActiveFinanceIds(admin)).filter((id) => id !== opts.actorId);
  if (recipientIds.length === 0) return;

  try {
    await insertNotifications(admin, {
      ...buildClaimPulledBackToPusatNotification({
        skpNumber: campaign.skp_number,
        campaignName: campaign.name,
        pullerName: opts.pullerName,
      }),
      recipientIds,
      campaignId: campaign.id,
      actorId: opts.actorId,
    });
  } catch (notifErr) {
    console.error("[notifyPulledBackToPusat] notifications insert error:", notifErr);
  }

  const to = await fetchUserRecipients(admin, recipientIds);
  if (to.length === 0) return;
  await sendClaimPulledBackToPusatEmail({
    to,
    campaignId: campaign.id,
    campaignName: campaign.name,
    skpNumber: campaign.skp_number,
    distributorName: campaign.distributor?.name ?? null,
    regionName: campaign.region?.name ?? null,
    pullerName: opts.pullerName,
  });
}

// ============================================================
// UBAH INVOICE (Fase 6) — Nilai Invoice diminta revisi; klaim tetap di Finance
// ============================================================

/**
 * Pemilik invoice (atau admin) memperbaiki No. / Nilai / Tanggal Invoice saat
 * Finance meminta revisi atas item Nilai Invoice: petugas Pusat efektif pada
 * klaim jalur Pusat, pemegang klaim pada klaim tanpa tahap Pusat (Fase 7).
 * Fungsi database update_claim_invoice (migrasi 093, 094) memperbarui baris
 * realisasi siklus itu
 * dan claim_amount, mengembalikan item Nilai Invoice ke menunggu, dan mencatat
 * riwayat invoice_updated dalam satu transaksi. Status klaim tidak berubah,
 * jadi Finance langsung melihat angka barunya.
 */
export async function updateClaimInvoiceAction(
  campaignId: string,
  input: ForwardToFinanceInput
): Promise<ActionResult> {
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
      .select(`${CAMPAIGN_SELECT_WITH_SENDER}, pre_pusat_status, claim_invoice_realization_id`)
      .eq("id", campaignId)
      .single();
    if (!campaignRaw) return { error: "SKP tidak ditemukan" };
    const campaign = campaignRaw as unknown as CampaignForSend & {
      claim_invoice_realization_id?: string | null;
    };
    const realizationId = campaign.claim_invoice_realization_id ?? null;

    // Hanya dipakai bila pemilik invoicenya pemegang klaim (tanpa tahap Pusat).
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
        distributor_parent_id: campaign.distributor?.parent_distributor_id ?? null,
        is_national: campaign.is_national,
        parent_campaign_id: campaign.parent_campaign_id ?? null,
        claim_owner_id: campaign.claim_owner_id ?? null,
        status: campaign.status,
      }
    );

    const invoice = {
      number: typeof input?.invoiceNumber === "string" ? input.invoiceNumber.trim() : "",
      amount: Number(input?.invoiceAmount),
      date: typeof input?.invoiceDate === "string" ? input.invoiceDate : "",
    };

    // Klien sistem: ini pencarian otorisasi, tidak boleh bergantung pada apa
    // yang kebetulan terlihat lewat RLS.
    const admin = createAdminClient();
    const [officerIds, itemResult, savedResult] = await Promise.all([
      fetchPusatOfficerIds(admin, {
        distributor_id: campaign.distributor_id ?? null,
        distributor_parent_id: campaign.distributor?.parent_distributor_id ?? null,
      }),
      admin
        .from("claim_item_verifications")
        .select("status")
        .eq("campaign_id", campaignId)
        .eq("item_type", "amount")
        .maybeSingle(),
      realizationId
        ? admin
            .from("realizations")
            .select("invoice_number, amount, realization_date")
            .eq("id", realizationId)
            .eq("campaign_id", campaignId)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    const saved = savedResult.data;

    const error = updateClaimInvoiceError({
      actor: { id: user.id, role: profile.role },
      campaign: {
        status: campaign.status,
        pre_pusat_status: campaign.pre_pusat_status ?? null,
        claim_submitted_by: campaign.claim_submitted_by ?? null,
      },
      officerIds,
      accessError,
      hasInvoice: !!realizationId,
      amountItemStatus: itemResult.data?.status ?? null,
      savedInvoice: saved
        ? {
            number: saved.invoice_number ?? null,
            amount: Number(saved.amount),
            date: saved.realization_date,
          }
        : null,
      invoice,
      today: todayInJakarta(),
    });
    if (error) return { error };

    const { error: rpcError } = await admin.rpc("update_claim_invoice", {
      p_campaign_id: campaignId,
      p_actor_id: user.id,
      p_invoice_number: invoice.number,
      p_invoice_amount: invoice.amount,
      p_invoice_date: invoice.date,
    });
    if (rpcError) return { error: rpcError.message };

    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/campaigns");

    // Best-effort: invoice sudah tersimpan; gagal memberi tahu tidak membatalkannya.
    try {
      const recipientIds = (await fetchActiveFinanceIds(admin)).filter((id) => id !== user.id);
      await insertNotifications(admin, {
        ...buildClaimInvoiceUpdatedNotification({
          skpNumber: campaign.skp_number,
          campaignName: campaign.name,
          updaterName: profile.full_name ?? null,
          invoiceNumber: invoice.number,
          invoiceAmount: invoice.amount,
        }),
        recipientIds,
        campaignId: campaign.id,
        actorId: user.id,
      });
    } catch (notifyErr) {
      console.error("[updateClaimInvoiceAction] Notification error:", notifyErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}
