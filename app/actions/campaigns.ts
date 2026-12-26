"use server";

import { revalidatePath } from "next/cache";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { z } from "zod";
import type { CampaignRow, CampaignStatus, CampaignFileRow } from "@/types/database";
import { sendSkpSubmittedEmail } from "@/lib/email";
import { distributorClaimActionError } from "@/lib/distributor-campaign-guard";
import { distributorRequiredError } from "@/lib/campaign-distributor-required";
import {
  nationalFormColumns,
  nationalFormError,
  nationalReceiptError,
  type NationalFormColumns,
} from "@/lib/national-skp";
import {
  attachedDepotsFromRows,
  CAMPAIGN_DEPOTS_SELECT,
  type CampaignDepotJoin,
  type DepotListRow,
} from "@/lib/distributor-depots";
import { canEditCampaignDraft, NOT_EDITOR_ERROR } from "@/lib/campaign-edit-access";
import {
  CLAIM_ACTIVITY_OPTIONS_SELECT,
  claimActivityChangeBlocker,
  claimActivityError,
  claimActivityOptionsByCategory,
  type ClaimActivityChangeOutcome,
  type ClaimActivityCategoryJoin,
} from "@/lib/claim-activities";

// Budget SKP asli terkecil di sistem (per Agustus 2026) adalah ~Rp168.000 —
// threshold ini jauh di bawahnya sehingga tidak menolak SKP sah manapun,
// tapi menutup celah nilai placeholder (Rp0, Rp7, Rp1.000, dst) yang
// sebelumnya lolos karena field ini cuma divalidasi min(0) dan diberi
// default 0 kalau kosong.
const MIN_SUBMIT_BUDGET = 10_000;

async function requireActiveUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Unauthorized");

  const { data: profile } = await supabase
    .from("users")
    .select("role, is_active, department_id, region_id, department:departments(name)")
    .eq("id", user.id)
    .single();

  if (!profile || !profile.is_active) {
    throw new Error("Akun tidak aktif");
  }

  return { supabase, userId: user.id, profile };
}

type ActiveUser = Awaited<ReturnType<typeof requireActiveUser>>;

/**
 * Pembuat SKP atau akun Sales satu region boleh mengedit / mengajukan ulang
 * SKP draft/ditolak (lib/campaign-edit-access). Dicek di awal agar tidak
 * "berhasil" diam-diam (update 0 baris) dan tidak mengirim notifikasi.
 * RLS campaigns_update (migrasi 086) menegakkan aturan yang sama.
 */
async function draftEditError(
  { supabase, userId, profile }: ActiveUser,
  campaignId: string
): Promise<string | null> {
  const { data: campaign } = await supabase
    .from("campaigns")
    .select("status, created_by, region_id")
    .eq("id", campaignId)
    .maybeSingle();
  if (!campaign) return NOT_EDITOR_ERROR;
  const dept = (profile as { department?: { name: string } | { name: string }[] | null }).department;
  const departmentName = Array.isArray(dept) ? dept[0]?.name ?? null : dept?.name ?? null;
  const ok = canEditCampaignDraft(
    campaign as { status: string; created_by: string | null; region_id: string | null },
    { id: userId, role: profile.role, region_id: profile.region_id, department_name: departmentName }
  );
  return ok ? null : NOT_EDITOR_ERROR;
}

/**
 * Centang "Berlaku Nasional" di form SKP (SKP Nasional Fase 9): memeriksa
 * penanda nasional yang dikirim form dan mengembalikan kolom nasional yang
 * harus ditulis. Hanya admin/superadmin yang boleh mengirim penanda; untuk
 * role lain kolom nasional baris itu tidak disentuh.
 */
async function resolveNationalForm(
  supabase: Awaited<ReturnType<typeof createClient>>,
  role: string,
  fields: {
    is_national?: boolean | null;
    claim_deadline?: string | null;
    department_id: string;
    region_id: string;
  }
): Promise<{ error: string | null; columns: NationalFormColumns }> {
  const actor = { role };
  if (!fields.is_national) {
    return { error: null, columns: nationalFormColumns(actor, fields) };
  }

  const [{ data: dept }, { data: region }] = await Promise.all([
    supabase.from("departments").select("name").eq("id", fields.department_id).single(),
    supabase.from("regions").select("name").eq("id", fields.region_id).single(),
  ]);
  const error = nationalFormError(actor, {
    is_national: true,
    departmentName: dept?.name,
    regionName: region?.name,
    claim_deadline: fields.claim_deadline,
  });
  return { error, columns: error ? {} : nationalFormColumns(actor, fields) };
}

/**
 * Menulis isian form SKP beserta deponya dalam satu operasi (migrasi 099):
 * depo yang tidak sah membatalkan seluruh penyimpanan. `depotIds` undefined =
 * depo SKP tidak disentuh. Fungsinya berjalan dengan hak pemanggil, jadi RLS
 * campaigns tetap berlaku; id null = SKP tidak bisa diedit pemanggil.
 */
async function saveCampaignForm(
  supabase: Awaited<ReturnType<typeof createClient>>,
  id: string | null,
  fields: Partial<CampaignRow>,
  depotIds: string[] | undefined
): Promise<{ id: string; error: null } | { id: null; error: string }> {
  const { data, error } = await supabase.rpc("save_campaign_form", {
    p_id: id,
    p_fields: fields,
    p_depot_ids: depotIds ?? null,
  });
  if (error) return { id: null, error: error.message };
  if (!data) return { id: null, error: NOT_EDITOR_ERROR };
  return { id: data, error: null };
}

const depotIdsSchema = z.array(z.string().uuid("Depo tidak valid")).optional();

// Tidak dikirim (undefined) = aktivitas tersimpan tidak disentuh; trigger
// campaigns_claim_activity_guard (migrasi 105) tetap menjaga kecocokannya.
const claimActivityIdSchema = z.string().uuid("Aktivitas Klaim tidak valid").optional().nullable();

function claimActivityColumn(claimActivityId: string | null | undefined) {
  return claimActivityId === undefined ? {} : { claim_activity_id: claimActivityId };
}

// ============================================================
// SAVE DRAFT
// ============================================================

const draftSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1, "Nama campaign harus diisi"),
  department_id: z.string().uuid("Department harus dipilih"),
  brand_id: z.string().uuid("Brand harus dipilih"),
  region_id: z.string().uuid("Region harus dipilih"),
  channel_id: z.string().uuid().optional().nullable(),
  promotion_category_id: z.string().uuid().optional().nullable(),
  action_approval_id: z.string().uuid().optional().nullable(),
  vendor_id: z.string().uuid().optional().nullable(),
  distributor_id: z.string().uuid().optional().nullable(),
  store_id: z.string().optional().nullable(),
  objective: z.string().optional().nullable(),
  mechanism: z.string().optional().nullable(),
  avg_sales_3months: z.coerce.number().min(0).optional(),
  requested_budget: z.coerce.number().min(0).optional(),
  sales_projection: z.coerce.number().min(0).optional(),
  start_date: z.string().optional().nullable(),
  end_date: z.string().optional().nullable(),
  is_national: z.boolean().optional().nullable(),
  claim_deadline: z.string().optional().nullable(),
  depot_ids: depotIdsSchema,
  claim_activity_id: claimActivityIdSchema,
});

export type SaveDraftResult = { error?: string; campaignId?: string };

export async function saveDraftCampaignAction(
  data: z.infer<typeof draftSchema>
): Promise<SaveDraftResult> {
  try {
    const active = await requireActiveUser();
    const { supabase, profile } = active;

    const parsed = draftSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...fields } = parsed.data;

    const national = await resolveNationalForm(supabase, profile.role, fields);
    if (national.error) return { error: national.error };

    const payload = {
      name: fields.name,
      department_id: fields.department_id,
      brand_id: fields.brand_id,
      region_id: fields.region_id,
      channel_id: fields.channel_id ?? null,
      promotion_category_id: fields.promotion_category_id ?? null,
      action_approval_id: fields.action_approval_id ?? null,
      vendor_id: fields.vendor_id ?? null,
      distributor_id: fields.distributor_id ?? null,
      store_id: fields.store_id?.trim() || null,
      objective: fields.objective ?? null,
      mechanism: fields.mechanism ?? "",
      avg_sales_3months: fields.avg_sales_3months ?? 0,
      requested_budget: fields.requested_budget ?? 0,
      sales_projection: fields.sales_projection ?? 0,
      start_date: fields.start_date ?? null,
      end_date: fields.end_date ?? null,
      status: "draft" as CampaignStatus,
      ...claimActivityColumn(fields.claim_activity_id),
      // SKP nasional: tanpa distributor, batas klaim opsional (Fase 9).
      ...national.columns,
    };

    if (id) {
      const editError = await draftEditError(active, id);
      if (editError) return { error: editError };
    }
    const saved = await saveCampaignForm(supabase, id ?? null, payload, fields.depot_ids);
    if (saved.error !== null) return { error: saved.error };
    revalidatePath("/campaigns");
    return { campaignId: saved.id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// SUBMIT
// ============================================================

const submitSchema = z.object({
  id: z.string().uuid("ID campaign tidak valid"),
  name: z.string().min(1, "Nama campaign harus diisi"),
  department_id: z.string().uuid("Department harus dipilih"),
  brand_id: z.string().uuid("Brand harus dipilih"),
  region_id: z.string().uuid("Region harus dipilih"),
  channel_id: z.string().uuid("Channel harus dipilih"),
  promotion_category_id: z.string().uuid("Kategori promosi harus dipilih"),
  action_approval_id: z.string().uuid().optional().nullable(),
  vendor_id: z.string().uuid().optional().nullable(),
  distributor_id: z.string().uuid().optional().nullable(),
  store_id: z.string().optional().nullable(),
  objective: z.string().optional().nullable(),
  mechanism: z.string().min(1, "Mekanisme harus diisi"),
  avg_sales_3months: z.coerce.number().min(0).optional().default(0),
  requested_budget: z.coerce
    .number()
    .min(MIN_SUBMIT_BUDGET, `Budget harus lebih dari Rp${MIN_SUBMIT_BUDGET.toLocaleString("id-ID")}`),
  sales_projection: z.coerce.number().min(0).optional().default(0),
  start_date: z.string().min(1, "Tanggal mulai harus diisi"),
  end_date: z.string().min(1, "Tanggal selesai harus diisi"),
  is_national: z.boolean().optional().nullable(),
  claim_deadline: z.string().optional().nullable(),
  depot_ids: depotIdsSchema,
  claim_activity_id: claimActivityIdSchema,
});

export type SubmitCampaignResult = { error?: string; success?: boolean };

export async function submitCampaignAction(
  data: z.infer<typeof submitSchema>
): Promise<SubmitCampaignResult> {
  try {
    const active = await requireActiveUser();
    const { supabase, userId, profile } = active;

    const parsed = submitSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...fields } = parsed.data;

    // Pembuat SKP atau rekan Sales satu region (lihat draftEditError).
    const editError = await draftEditError(active, id);
    if (editError) return { error: editError };

    // Distributor wajib untuk SKP Sales / Trade Marketing (Fase 5 multi-user
    // distributor): tanpa distributor_id SKP tidak terlihat oleh distributor.
    // SKP nasional dikecualikan — terlihat semua distributor tanpa distributor.
    const national = await resolveNationalForm(supabase, profile.role, fields);
    if (national.error) return { error: national.error };

    const { data: campaignDept } = await supabase
      .from("departments")
      .select("name")
      .eq("id", fields.department_id)
      .single();
    const distributorError = national.columns.is_national
      ? null
      : distributorRequiredError(campaignDept?.name, fields.distributor_id);
    if (distributorError) return { error: distributorError };

    // Aktivitas Klaim wajib dipilih bila kategorinya punya lebih dari satu.
    if (fields.claim_activity_id !== undefined) {
      const { data: links, error: linksError } = await supabase
        .from("claim_activity_categories")
        .select(CLAIM_ACTIVITY_OPTIONS_SELECT)
        .eq("promotion_category_id", fields.promotion_category_id);
      if (linksError) return { error: linksError.message };
      const choices = claimActivityOptionsByCategory(
        (links ?? []) as unknown as ClaimActivityCategoryJoin[]
      )[fields.promotion_category_id];
      const activityError = claimActivityError(choices, fields.claim_activity_id, {
        submitting: true,
      });
      if (activityError) return { error: activityError };
    }

    // Validate that at least one file has been uploaded for this campaign
    const { count: fileCount, error: fileCountError } = await supabase
      .from("campaign_files")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", id);

    if (fileCountError) return { error: fileCountError.message };
    if ((fileCount ?? 0) === 0) {
      return { error: "Minimal 1 dokumen SKP harus diupload sebelum mengajukan" };
    }

    // Server-side region lock for Sales Dept users
    if (profile.role === "user" && profile.region_id && profile.department_id) {
      const { data: dept } = await supabase
        .from("departments")
        .select("name")
        .eq("id", profile.department_id)
        .single();
      if (dept?.name?.toLowerCase() === "sales" && fields.region_id !== profile.region_id) {
        return { error: "Region tidak sesuai dengan region yang di-assign ke akun Anda" };
      }
    }

    const saved = await saveCampaignForm(
      supabase,
      id,
      {
        name: fields.name,
        department_id: fields.department_id,
        brand_id: fields.brand_id,
        region_id: fields.region_id,
        channel_id: fields.channel_id,
        promotion_category_id: fields.promotion_category_id,
        action_approval_id: fields.action_approval_id ?? null,
        vendor_id: fields.vendor_id ?? null,
        distributor_id: fields.distributor_id ?? null,
        store_id: fields.store_id?.trim() || null,
        objective: fields.objective ?? null,
        mechanism: fields.mechanism,
        avg_sales_3months: fields.avg_sales_3months,
        requested_budget: fields.requested_budget,
        sales_projection: fields.sales_projection ?? 0,
        start_date: fields.start_date,
        end_date: fields.end_date,
        // submitted_at diisi database.
        status: "submitted" as CampaignStatus,
        ...claimActivityColumn(fields.claim_activity_id),
        ...national.columns,
      },
      fields.depot_ids
    );
    if (saved.error !== null) return { error: saved.error };

    await supabase.from("approval_history").insert({
      campaign_id: id,
      actor_id: userId,
      role: profile.role,
      action: "submitted",
      signature_text: null,
      comment: null,
    });

    revalidatePath("/campaigns");

    // Send email notifications to all active admin/superadmin users
    try {
      const adminClient = createAdminClient();

      const { data: submitterProfile } = await supabase
        .from("users")
        .select("full_name")
        .eq("id", userId)
        .single();

      const { data: adminUsers } = await adminClient
        .from("users")
        .select("id, full_name")
        .in("role", ["admin", "superadmin"])
        .eq("is_active", true);

      if (adminUsers && adminUsers.length > 0) {
        const { data: authData } = await adminClient.auth.admin.listUsers({ perPage: 1000 });
        const adminIdSet = new Set(adminUsers.map((u) => u.id));
        const nameById = Object.fromEntries(adminUsers.map((u) => [u.id, u.full_name]));

        const recipients = (authData?.users ?? [])
          .filter((u) => adminIdSet.has(u.id) && u.email)
          .map((u) => ({ email: u.email!, name: nameById[u.id] ?? u.email! }));

        if (recipients.length > 0) {
          const now = new Date().toISOString();
          await sendSkpSubmittedEmail({
            to: recipients,
            campaignName: parsed.data.name,
            campaignId: id,
            submitterName: submitterProfile?.full_name ?? "User",
            submittedAt: now,
          });
        }
      }
    } catch (emailErr) {
      console.error("[submitCampaignAction] Email notification error:", emailErr);
    }

    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// DISTRIBUTOR RECEIPT (CHECKLIST DITERIMA)
// ============================================================

export type CreateDistributorReceiptResult = { error?: string; success?: boolean };

export async function createDistributorReceiptAction(
  campaignId: string,
  notes: string | null
): Promise<CreateDistributorReceiptResult> {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error("Unauthorized");

    const { data: profile } = await supabase
      .from("users")
      .select("role, is_active, region_id, distributor_id, distributor_scope")
      .eq("id", user.id)
      .single();

    if (!profile?.is_active || profile.role !== "distributor") {
      return { error: "Hanya Distributor yang dapat melakukan checklist penerimaan" };
    }

    const { data: campaign } = await supabase
      .from("campaigns")
      .select("id, distributor_id, region_id, is_national, parent_campaign_id, claim_owner_id")
      .eq("id", campaignId)
      .single();

    if (!campaign) return { error: "SKP tidak ditemukan" };

    // SKP induk nasional dan klaim turunannya tidak memakai tanda terima.
    const nationalError = nationalReceiptError(campaign);
    if (nationalError) return { error: nationalError };

    const guardError = distributorClaimActionError(
      {
        id: user.id,
        role: profile.role,
        distributor_id: profile.distributor_id ?? null,
        distributor_scope: profile.distributor_scope ?? null,
        region_id: profile.region_id ?? null,
      },
      {
        distributor_id: campaign.distributor_id ?? null,
        region_id: campaign.region_id ?? null,
        parent_campaign_id: campaign.parent_campaign_id ?? null,
        claim_owner_id: campaign.claim_owner_id ?? null,
      }
    );
    if (guardError) return { error: guardError };

    const { error } = await supabase
      .from("distributor_receipts")
      .insert({
        campaign_id: campaignId,
        received_by: user.id,
        notes: notes?.trim() || null,
      });

    if (error) {
      // Fase 8: penerimaan unik per SKP — rekan satu perusahaan mungkin
      // sudah menandainya lebih dulu.
      if (error.code === "23505") return { error: "SKP ini sudah ditandai diterima" };
      return { error: error.message };
    }

    revalidatePath("/campaigns");
    return { success: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// DELETE DRAFT
// ============================================================

export async function deleteDraftCampaignAction(
  id: string
): Promise<{ error?: string }> {
  try {
    const { supabase, userId } = await requireActiveUser();

    const { error } = await supabase
      .from("campaigns")
      .delete()
      .eq("id", id)
      .eq("created_by", userId)
      .eq("status", "draft");

    if (error) return { error: error.message };
    revalidatePath("/campaigns");
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// DELETE BY ADMIN / SUPERADMIN
// ============================================================

const ADMIN_DELETABLE_STATUSES: CampaignStatus[] = ["draft", "rejected"];

export async function deleteCampaignAdminAction(
  id: string
): Promise<{ error?: string }> {
  try {
    const { supabase, profile } = await requireActiveUser();

    if (!["admin", "superadmin"].includes(profile.role)) {
      return { error: "Tidak memiliki izin untuk menghapus SKP" };
    }

    const { data: campaign, error: fetchError } = await supabase
      .from("campaigns")
      .select("status, name")
      .eq("id", id)
      .single();

    if (fetchError || !campaign) return { error: "SKP tidak ditemukan" };

    if (
      profile.role === "admin" &&
      !ADMIN_DELETABLE_STATUSES.includes(campaign.status as CampaignStatus)
    ) {
      return { error: "Admin hanya dapat menghapus SKP berstatus Draft atau Ditolak" };
    }

    const { error } = await supabase.from("campaigns").delete().eq("id", id);
    if (error) return { error: error.message };

    revalidatePath("/campaigns");
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// GET EDIT DATA (SKP files and depots, for pre-filling the Edit modal — the
// campaigns list query joins neither, so the modal would otherwise open
// believing nothing is attached)
// ============================================================

export type GetCampaignEditDataResult = {
  error?: string;
  files?: CampaignFileRow[];
  /** Depo tersimpan, termasuk yang sudah nonaktif. */
  depots?: DepotListRow[];
};

export async function getCampaignEditDataAction(
  campaignId: string
): Promise<GetCampaignEditDataResult> {
  try {
    const { supabase } = await requireActiveUser();

    // document_type_id IS NULL — excludes claim documents, which belong to
    // a separate checklist and are never shown/edited from this wizard.
    const [files, depots] = await Promise.all([
      supabase
        .from("campaign_files")
        .select("*")
        .eq("campaign_id", campaignId)
        .is("document_type_id", null)
        .order("uploaded_at"),
      supabase.from("campaign_depots").select(CAMPAIGN_DEPOTS_SELECT).eq("campaign_id", campaignId),
    ]);

    const error = files.error ?? depots.error;
    if (error) return { error: error.message };
    return {
      files: (files.data ?? []) as CampaignFileRow[],
      depots: attachedDepotsFromRows(depots.data as unknown as CampaignDepotJoin[]),
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// UBAH DEPO (admin/superadmin, status SKP apa pun — Isian Depo Fase 8)
// ============================================================

export type ChangeCampaignDepotsResult = { error?: string; changed?: boolean };

/**
 * Mengganti depo SKP tanpa mengubah status, approval, atau mengirim notifikasi.
 * Depo dan catatan perubahannya ditulis satu fungsi database (migrasi 101),
 * yang juga memeriksa ulang peran pemanggil; `changed: false` = daftar sama,
 * tidak dicatat.
 */
export async function changeCampaignDepotsAction(
  campaignId: string,
  depotIds: string[]
): Promise<ChangeCampaignDepotsResult> {
  try {
    const { supabase, profile } = await requireActiveUser();
    if (profile.role !== "admin" && profile.role !== "superadmin") {
      return { error: "Hanya admin yang dapat mengubah depo SKP" };
    }

    const parsed = z
      .object({
        campaignId: z.string().uuid("SKP tidak valid"),
        depotIds: z.array(z.string().uuid("Depo tidak valid")),
      })
      .safeParse({ campaignId, depotIds });
    if (!parsed.success) return { error: parsed.error.issues[0].message };

    const { data, error } = await supabase.rpc("change_campaign_depots", {
      p_campaign_id: parsed.data.campaignId,
      p_depot_ids: parsed.data.depotIds,
    });
    if (error) return { error: error.message };

    revalidatePath("/campaigns");
    revalidatePath(`/campaigns/${campaignId}`);
    return { changed: data === true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}

// ============================================================
// UBAH AKTIVITAS (admin/superadmin — Aktivitas Klaim Fase 4)
// ============================================================

export type ChangeCampaignClaimActivityResult =
  | { error: string }
  | ({ error?: undefined } & ClaimActivityChangeOutcome);

/**
 * Mengganti Aktivitas Klaim SKP tanpa mengubah status, approval, atau mengirim
 * notifikasi. Ditolak pada klaim turunan dan sejak klaim sampai Finance. Pada
 * SKP induk Nasional, klaim turunan yang belum sampai Finance ikut diganti.
 * Semuanya, termasuk catatan perubahannya, ditulis satu fungsi database
 * (migrasi 106) yang memeriksa ulang peran, status, dan kecocokan kategori.
 */
export async function changeCampaignClaimActivityAction(
  campaignId: string,
  claimActivityId: string
): Promise<ChangeCampaignClaimActivityResult> {
  try {
    const { supabase, profile } = await requireActiveUser();
    if (profile.role !== "admin" && profile.role !== "superadmin") {
      return { error: "Hanya admin yang dapat mengubah Aktivitas Klaim SKP ini" };
    }

    const parsed = z
      .object({
        campaignId: z.string().uuid("SKP tidak valid"),
        claimActivityId: z.string().uuid("Aktivitas Klaim harus dipilih"),
      })
      .safeParse({ campaignId, claimActivityId });
    if (!parsed.success) return { error: parsed.error.issues[0].message };

    const { data: campaign } = await supabase
      .from("campaigns")
      .select("status, parent_campaign_id")
      .eq("id", parsed.data.campaignId)
      .maybeSingle();
    if (!campaign) return { error: "SKP tidak ditemukan" };
    const blocker = claimActivityChangeBlocker(campaign);
    if (blocker) return { error: blocker };

    const { data, error } = await supabase.rpc("change_campaign_claim_activity", {
      p_campaign_id: parsed.data.campaignId,
      p_claim_activity_id: parsed.data.claimActivityId,
    });
    if (error) return { error: error.message };

    revalidatePath("/campaigns");
    revalidatePath(`/campaigns/${campaignId}`);
    return {
      changed: data?.changed === true,
      childrenChanged: data?.children_changed ?? 0,
      childrenSkipped: data?.children_skipped ?? 0,
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Terjadi kesalahan" };
  }
}
