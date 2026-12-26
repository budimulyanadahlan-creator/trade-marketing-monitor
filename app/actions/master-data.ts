"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { z } from "zod";
import { distributorParentError } from "@/lib/distributor-parent";
import { isDepotRegion } from "@/lib/distributor-depots";
import { planSpecialUploaderChanges } from "@/lib/claim-document-uploaders";
import type { DistributorScope, UserRole } from "@/types/database";

async function requireAdmin() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Unauthorized");

  const { data: profile } = await supabase
    .from("users")
    .select("role, is_active")
    .eq("id", user.id)
    .single();

  if (
    !profile ||
    !profile.is_active ||
    !["admin", "superadmin"].includes(profile.role)
  ) {
    throw new Error("Forbidden");
  }

  return { supabase, userId: user.id };
}

// ============================================================
// DEPARTMENTS
// ============================================================

const departmentSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1, "Nama departemen harus diisi"),
});

export type SaveDepartmentState = { error?: string; success?: boolean };

export async function saveDepartmentAction(
  _prevState: SaveDepartmentState,
  formData: FormData
): Promise<SaveDepartmentState> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = departmentSchema.safeParse({
      id: formData.get("id") || undefined,
      name: formData.get("name"),
    });

    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...data } = parsed.data;

    if (id) {
      const { error } = await supabase
        .from("departments")
        .update(data)
        .eq("id", id);
      if (error) {
        if (error.code === "23505") return { error: "Nama departemen sudah ada." };
        return { error: error.message };
      }
    } else {
      const { error } = await supabase.from("departments").insert(data);
      if (error) {
        if (error.code === "23505") return { error: "Nama departemen sudah ada." };
        return { error: error.message };
      }
    }

    revalidatePath("/admin/master-data/departments");
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function deleteDepartmentAction(
  id: string
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase.from("departments").delete().eq("id", id);
    if (error) {
      if (error.code === "23503")
        return { error: "Departemen ini masih digunakan oleh user aktif dan tidak dapat dihapus." };
      return { error: error.message };
    }
    revalidatePath("/admin/master-data/departments");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// BRANDS
// ============================================================

const brandSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1, "Nama brand harus diisi"),
  code: z
    .string()
    .min(1, "Kode brand harus diisi")
    .max(20, "Kode maksimal 20 karakter")
    .transform((v) => v.toUpperCase()),
});

export type SaveBrandState = { error?: string; success?: boolean };

export async function saveBrandAction(
  _prevState: SaveBrandState,
  formData: FormData
): Promise<SaveBrandState> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = brandSchema.safeParse({
      id: formData.get("id") || undefined,
      name: formData.get("name"),
      code: formData.get("code"),
    });

    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...data } = parsed.data;

    if (id) {
      const { error } = await supabase.from("brands").update(data).eq("id", id);
      if (error) {
        if (error.message.includes("unique") || error.code === "23505")
          return { error: "Kode brand sudah digunakan." };
        return { error: error.message };
      }
    } else {
      const { error } = await supabase.from("brands").insert(data);
      if (error) {
        if (error.message.includes("unique") || error.code === "23505")
          return { error: "Kode brand sudah digunakan." };
        return { error: error.message };
      }
    }

    revalidatePath("/admin/master-data/brands");
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function toggleBrandActiveAction(
  id: string,
  isActive: boolean
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase
      .from("brands")
      .update({ is_active: isActive })
      .eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/brands");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function deleteBrandAction(
  id: string
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase.from("brands").delete().eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/brands");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// ASSET TYPES (jenis asset Monitoring POSM)
// ============================================================

const assetTypeSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Nama jenis asset harus diisi"),
});

export type SaveAssetTypeState = { error?: string; success?: boolean };

const ASSET_TYPE_DUPLICATE = "Jenis asset dengan nama ini sudah ada (termasuk yang nonaktif).";

function revalidateAssetTypes() {
  revalidatePath("/admin/master-data/asset-types");
  revalidatePath("/monitoring-posm");
}

export async function saveAssetTypeAction(
  _prevState: SaveAssetTypeState,
  formData: FormData
): Promise<SaveAssetTypeState> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = assetTypeSchema.safeParse({
      id: formData.get("id") || undefined,
      name: formData.get("name") ?? "",
    });

    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...data } = parsed.data;
    const { error } = id
      ? await supabase.from("asset_types").update(data).eq("id", id)
      : await supabase.from("asset_types").insert(data);
    if (error) {
      if (error.code === "23505") return { error: ASSET_TYPE_DUPLICATE };
      return { error: error.message };
    }

    revalidateAssetTypes();
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function toggleAssetTypeActiveAction(
  id: string,
  isActive: boolean
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase
      .from("asset_types")
      .update({ is_active: isActive })
      .eq("id", id);
    if (error) return { error: error.message };
    revalidateAssetTypes();
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

/** Soft delete; ditolak trigger asset_types_guard_delete jika jenis pernah dipakai. */
export async function deleteAssetTypeAction(
  id: string
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase
      .from("asset_types")
      .update({ deleted_at: new Date().toISOString() })
      .eq("id", id);
    if (error) {
      if (error.message.includes("JENIS_ASSET_DIPAKAI"))
        return {
          error:
            "Jenis asset ini sudah dipakai asset sehingga tidak bisa dihapus. Nonaktifkan saja agar tidak muncul di form.",
        };
      return { error: error.message };
    }
    revalidateAssetTypes();
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// REGIONS
// ============================================================

const regionSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1, "Nama region harus diisi"),
});

export type SaveRegionState = { error?: string; success?: boolean };

export async function saveRegionAction(
  _prevState: SaveRegionState,
  formData: FormData
): Promise<SaveRegionState> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = regionSchema.safeParse({
      id: formData.get("id") || undefined,
      name: formData.get("name"),
    });

    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...data } = parsed.data;

    if (id) {
      const { error } = await supabase
        .from("regions")
        .update(data)
        .eq("id", id);
      if (error) {
        if (error.code === "23505") return { error: "Nama region sudah ada." };
        return { error: error.message };
      }
    } else {
      const { error } = await supabase.from("regions").insert(data);
      if (error) {
        if (error.code === "23505") return { error: "Nama region sudah ada." };
        return { error: error.message };
      }
    }

    revalidatePath("/admin/master-data/regions");
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function toggleRegionActiveAction(
  id: string,
  isActive: boolean
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase
      .from("regions")
      .update({ is_active: isActive })
      .eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/regions");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function deleteRegionAction(
  id: string
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase.from("regions").delete().eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/regions");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// CHANNELS
// ============================================================

const channelSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1, "Nama channel harus diisi").max(10, "Nama maksimal 10 karakter"),
});

export type SaveChannelState = { error?: string; success?: boolean };

export async function saveChannelAction(
  _prevState: SaveChannelState,
  formData: FormData
): Promise<SaveChannelState> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = channelSchema.safeParse({
      id: formData.get("id") || undefined,
      name: formData.get("name"),
    });

    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...data } = parsed.data;

    if (id) {
      const { error } = await supabase
        .from("channels")
        .update(data)
        .eq("id", id);
      if (error) {
        if (error.code === "23505") return { error: "Nama channel sudah ada." };
        return { error: error.message };
      }
    } else {
      const { error } = await supabase.from("channels").insert(data);
      if (error) {
        if (error.code === "23505") return { error: "Nama channel sudah ada." };
        return { error: error.message };
      }
    }

    revalidatePath("/admin/master-data/channels");
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function toggleChannelActiveAction(
  id: string,
  isActive: boolean
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase
      .from("channels")
      .update({ is_active: isActive })
      .eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/channels");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function deleteChannelAction(
  id: string
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase.from("channels").delete().eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/channels");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// PROMOTION CATEGORIES
// ============================================================

const promotionCategorySchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1, "Nama kategori harus diisi"),
  type: z.enum(["TP", "CP"], { message: "Tipe harus TP atau CP" }),
  account_code: z.string().min(1, "Kode akun harus diisi").max(20, "Kode akun maksimal 20 karakter"),
});

export type SavePromotionCategoryState = { error?: string; success?: boolean };

export async function savePromotionCategoryAction(
  _prevState: SavePromotionCategoryState,
  formData: FormData
): Promise<SavePromotionCategoryState> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = promotionCategorySchema.safeParse({
      id: formData.get("id") || undefined,
      name: formData.get("name"),
      type: formData.get("type"),
      account_code: formData.get("account_code"),
    });

    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...data } = parsed.data;

    if (id) {
      const { error } = await supabase
        .from("promotion_categories")
        .update(data)
        .eq("id", id);
      if (error) return { error: error.message };
    } else {
      const { error } = await supabase.from("promotion_categories").insert(data);
      if (error) return { error: error.message };
    }

    revalidatePath("/admin/master-data/categories");
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function togglePromotionCategoryActiveAction(
  id: string,
  isActive: boolean
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase
      .from("promotion_categories")
      .update({ is_active: isActive })
      .eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/categories");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function deletePromotionCategoryAction(
  id: string
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase
      .from("promotion_categories")
      .delete()
      .eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/categories");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// VENDORS
// ============================================================

const vendorSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1, "Nama vendor harus diisi"),
  contact: z.string().optional().or(z.literal("")),
  service_category: z.string().optional().or(z.literal("")),
});

export type SaveVendorState = { error?: string; success?: boolean };

export async function saveVendorAction(
  _prevState: SaveVendorState,
  formData: FormData
): Promise<SaveVendorState> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = vendorSchema.safeParse({
      id: formData.get("id") || undefined,
      name: formData.get("name"),
      contact: formData.get("contact") || undefined,
      service_category: formData.get("service_category") || undefined,
    });

    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...data } = parsed.data;
    const payload = {
      name: data.name,
      contact: data.contact || null,
      service_category: data.service_category || null,
    };

    if (id) {
      const { error } = await supabase
        .from("vendors")
        .update(payload)
        .eq("id", id);
      if (error) return { error: error.message };
    } else {
      const { error } = await supabase.from("vendors").insert(payload);
      if (error) return { error: error.message };
    }

    revalidatePath("/admin/master-data/vendors");
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function toggleVendorActiveAction(
  id: string,
  isActive: boolean
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase
      .from("vendors")
      .update({ is_active: isActive })
      .eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/vendors");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function deleteVendorAction(
  id: string
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase.from("vendors").delete().eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/vendors");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// DISTRIBUTORS
// ============================================================

const distributorSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1, "Nama distributor harus diisi"),
  contact: z.string().optional().or(z.literal("")),
  parent_distributor_id: z
    .string()
    .uuid("Perusahaan induk tidak valid")
    .optional()
    .or(z.literal("")),
});

export type SaveDistributorState = { error?: string; success?: boolean };

export async function saveDistributorAction(
  _prevState: SaveDistributorState,
  formData: FormData
): Promise<SaveDistributorState> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = distributorSchema.safeParse({
      id: formData.get("id") || undefined,
      name: formData.get("name"),
      contact: formData.get("contact") || undefined,
      parent_distributor_id: formData.get("parent_distributor_id") || undefined,
    });

    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...data } = parsed.data;
    const parentId = data.parent_distributor_id || null;

    // Hierarki maksimal satu tingkat, tanpa siklus (Fase 2 multi-user distributor).
    if (parentId) {
      const { data: parent } = await supabase
        .from("distributors")
        .select("id, parent_distributor_id")
        .eq("id", parentId)
        .maybeSingle();
      let hasChildren = false;
      if (id) {
        const { count } = await supabase
          .from("distributors")
          .select("id", { count: "exact", head: true })
          .eq("parent_distributor_id", id);
        hasChildren = (count ?? 0) > 0;
      }
      const parentError = distributorParentError({
        selfId: id ?? null,
        parentId,
        parent: parent ?? null,
        hasChildren,
      });
      if (parentError) return { error: parentError };
    }

    const payload = {
      name: data.name,
      contact: data.contact || null,
      parent_distributor_id: parentId,
    };

    if (id) {
      const { error } = await supabase
        .from("distributors")
        .update(payload)
        .eq("id", id);
      if (error) return { error: error.message };
    } else {
      const { error } = await supabase.from("distributors").insert(payload);
      if (error) return { error: error.message };
    }

    revalidatePath("/admin/master-data/distributors");
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function toggleDistributorActiveAction(
  id: string,
  isActive: boolean
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase
      .from("distributors")
      .update({ is_active: isActive })
      .eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/distributors");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function deleteDistributorAction(
  id: string
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase.from("distributors").delete().eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/distributors");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// DISTRIBUTOR DEPOTS (cabang/gudang milik distributor per region)
// ============================================================

const distributorDepotSchema = z.object({
  distributor_id: z.string().uuid("Distributor tidak valid"),
  region_id: z.string().uuid("Region harus dipilih"),
  name: z.string().trim().min(1, "Nama depo harus diisi"),
});

export type AddDistributorDepotState = { error?: string; success?: boolean };

const DUPLICATE_DEPOT_MESSAGE =
  "Depo dengan nama ini sudah ada untuk distributor dan region tersebut (termasuk yang nonaktif).";

export async function addDistributorDepotAction(
  formData: FormData
): Promise<AddDistributorDepotState> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = distributorDepotSchema.safeParse({
      distributor_id: formData.get("distributor_id"),
      region_id: formData.get("region_id"),
      name: formData.get("name"),
    });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { data: region } = await supabase
      .from("regions")
      .select("name, is_active")
      .eq("id", parsed.data.region_id)
      .maybeSingle();
    if (!region || !isDepotRegion(region)) {
      return { error: "Region tidak bisa dipakai untuk depo. Pilih region aktif selain National." };
    }

    const { error } = await supabase.from("distributor_depots").insert(parsed.data);
    if (error) {
      if (error.code === "23505") {
        return { error: DUPLICATE_DEPOT_MESSAGE };
      }
      return { error: error.message };
    }

    revalidatePath("/admin/master-data/distributors");
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

const depotIdSchema = z.string().uuid("Depo tidak valid");

/** Hanya nama dan status; distributor dan region depo terkunci sejak dibuat (migrasi 098). */
async function updateDepot(
  supabase: Awaited<ReturnType<typeof createClient>>,
  id: string,
  changes: { name: string } | { is_active: boolean }
): Promise<{ error?: string; success?: boolean }> {
  // select(): update yang disaring RLS atau id yang tidak ada tidak menghasilkan error.
  const { data, error } = await supabase
    .from("distributor_depots")
    .update(changes)
    .eq("id", id)
    .select("id");
  if (error) {
    return { error: error.code === "23505" ? DUPLICATE_DEPOT_MESSAGE : error.message };
  }
  if (!data?.length) return { error: "Depo tidak ditemukan." };

  revalidatePath("/admin/master-data/distributors");
  return { success: true };
}

export async function renameDistributorDepotAction(
  id: string,
  name: string
): Promise<{ error?: string; success?: boolean }> {
  try {
    const { supabase } = await requireAdmin();
    const parsed = z
      .object({ id: depotIdSchema, name: distributorDepotSchema.shape.name })
      .safeParse({ id, name });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }
    return await updateDepot(supabase, parsed.data.id, { name: parsed.data.name });
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function setDistributorDepotActiveAction(
  id: string,
  isActive: boolean
): Promise<{ error?: string; success?: boolean }> {
  try {
    const { supabase } = await requireAdmin();
    const parsed = z.object({ id: depotIdSchema, isActive: z.boolean() }).safeParse({ id, isActive });
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }
    return await updateDepot(supabase, parsed.data.id, { is_active: parsed.data.isActive });
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// APPROVAL LEVELS
// ============================================================

const approvalLevelSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1, "Nama level harus diisi").max(50, "Nama maksimal 50 karakter"),
  sequence: z.coerce.number().int().min(1, "Urutan harus lebih dari 0"),
});

export type SaveApprovalLevelState = { error?: string; success?: boolean };

export async function saveApprovalLevelAction(
  _prevState: SaveApprovalLevelState,
  formData: FormData
): Promise<SaveApprovalLevelState> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = approvalLevelSchema.safeParse({
      id: formData.get("id") || undefined,
      name: formData.get("name"),
      sequence: formData.get("sequence"),
    });

    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...data } = parsed.data;

    if (id) {
      const { error } = await supabase.from("approval_levels").update(data).eq("id", id);
      if (error) {
        if (error.code === "23505") return { error: "Nama atau urutan level sudah ada." };
        return { error: error.message };
      }
    } else {
      const { error } = await supabase.from("approval_levels").insert(data);
      if (error) {
        if (error.code === "23505") return { error: "Nama atau urutan level sudah ada." };
        return { error: error.message };
      }
    }

    revalidatePath("/admin/master-data/approvers");
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function deleteApprovalLevelAction(id: string): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase.from("approval_levels").delete().eq("id", id);
    if (error) {
      if (error.code === "23503") return { error: "Level masih memiliki penugasan aktif dan tidak dapat dihapus." };
      return { error: error.message };
    }
    revalidatePath("/admin/master-data/approvers");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// APPROVER ASSIGNMENTS
// ============================================================

const approverAssignmentSchema = z.object({
  level_id: z.string().uuid("Level harus dipilih"),
  user_id: z.string().uuid("User harus dipilih"),
});

export type SaveApproverAssignmentState = { error?: string; success?: boolean };

export async function saveApproverAssignmentAction(
  _prevState: SaveApproverAssignmentState,
  formData: FormData
): Promise<SaveApproverAssignmentState> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = approverAssignmentSchema.safeParse({
      level_id: formData.get("level_id"),
      user_id: formData.get("user_id"),
    });

    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { error } = await supabase.from("approver_assignments").insert(parsed.data);
    if (error) {
      if (error.code === "23505") return { error: "User ini sudah ditugaskan ke level tersebut." };
      return { error: error.message };
    }

    revalidatePath("/admin/master-data/approvers");
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function deleteApproverAssignmentAction(id: string): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();
    const { error } = await supabase.from("approver_assignments").delete().eq("id", id);
    if (error) return { error: error.message };
    revalidatePath("/admin/master-data/approvers");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// CLAIM DOCUMENT TYPES
// ============================================================

const claimDocumentTypeSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1, "Nama dokumen harus diisi"),
  sort_order: z.coerce.number().int().min(1, "Urutan harus lebih dari 0"),
});

const uploaderIdsSchema = z.array(z.string().uuid("Akun pengunggah khusus tidak valid"));

export type SaveClaimDocumentTypeState = { error?: string; success?: boolean };

export async function saveClaimDocumentTypeAction(
  _prevState: SaveClaimDocumentTypeState,
  formData: FormData
): Promise<SaveClaimDocumentTypeState> {
  try {
    const { supabase, userId } = await requireAdmin();

    const parsed = claimDocumentTypeSchema.safeParse({
      id: formData.get("id") || undefined,
      name: formData.get("name"),
      sort_order: formData.get("sort_order"),
    });

    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Input tidak valid" };
    }

    const { id, ...data } = parsed.data;

    // Pengunggah khusus (plans/prd-pengunggah-khusus-dokumen-klaim.md): hanya
    // disinkronkan bila form membawa field-nya. Divalidasi sebelum ada yang
    // ditulis, supaya penolakan tidak meninggalkan perubahan setengah jalan.
    let uploaderPlan: { toAdd: string[]; toRemove: string[] } | null = null;
    if (formData.get("uploaders_included")) {
      const parsedIds = uploaderIdsSchema.safeParse(formData.getAll("uploader_ids"));
      if (!parsedIds.success) {
        return { error: parsedIds.error.issues[0]?.message ?? "Input tidak valid" };
      }

      let currentIds: string[] = [];
      if (id) {
        const { data: current, error } = await supabase
          .from("claim_document_type_uploaders")
          .select("user_id")
          .eq("document_type_id", id);
        if (error) return { error: error.message };
        currentIds = (current ?? []).map((r) => r.user_id);
      }

      const newIds = parsedIds.data.filter((uid) => !currentIds.includes(uid));
      let accounts: {
        id: string;
        role: UserRole;
        is_active: boolean;
        distributor_id: string | null;
        distributor_scope: DistributorScope | null;
      }[] = [];
      if (newIds.length > 0) {
        const { data: rows, error } = await supabase
          .from("users")
          .select("id, role, is_active, distributor_id, distributor_scope")
          .in("id", newIds);
        if (error) return { error: error.message };
        accounts = rows ?? [];
      }

      const plan = planSpecialUploaderChanges({
        currentIds,
        selectedIds: parsedIds.data,
        accounts,
      });
      if ("error" in plan) return { error: plan.error };
      uploaderPlan = plan;
    }

    let documentTypeId = id;
    if (id) {
      const { error } = await supabase.from("claim_document_types").update(data).eq("id", id);
      if (error) return { error: error.message };
    } else if (uploaderPlan && uploaderPlan.toAdd.length > 0) {
      const { data: created, error } = await supabase
        .from("claim_document_types")
        .insert(data)
        .select("id")
        .single();
      if (error || !created) return { error: error?.message ?? "Gagal menyimpan dokumen." };
      documentTypeId = created.id;
    } else {
      const { error } = await supabase.from("claim_document_types").insert(data);
      if (error) return { error: error.message };
    }

    if (uploaderPlan && documentTypeId) {
      if (uploaderPlan.toRemove.length > 0) {
        const { error } = await supabase
          .from("claim_document_type_uploaders")
          .delete()
          .eq("document_type_id", documentTypeId)
          .in("user_id", uploaderPlan.toRemove);
        if (error) return { error: error.message };
      }
      if (uploaderPlan.toAdd.length > 0) {
        const targetId = documentTypeId;
        const { error } = await supabase.from("claim_document_type_uploaders").insert(
          uploaderPlan.toAdd.map((uid) => ({
            document_type_id: targetId,
            user_id: uid,
            created_by: userId,
          }))
        );
        if (error) return { error: error.message };
      }
    }

    revalidatePath("/admin/master-data/claim-requirements");
    return { success: true };
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

export async function deleteClaimDocumentTypeAction(id: string): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();

    const [{ count: activityCount }, { count: reqCount }, { count: checklistCount }] = await Promise.all([
      supabase
        .from("claim_activity_documents")
        .select("*", { count: "exact", head: true })
        .eq("document_type_id", id),
      supabase
        .from("claim_requirements")
        .select("*", { count: "exact", head: true })
        .eq("document_type_id", id),
      supabase
        .from("distributor_claim_checklists")
        .select("*", { count: "exact", head: true })
        .eq("document_type_id", id),
    ]);

    if ((activityCount ?? 0) > 0 || (reqCount ?? 0) > 0 || (checklistCount ?? 0) > 0) {
      return { error: "Dokumen ini masih digunakan oleh aktivitas klaim, syarat klaim, atau checklist aktif dan tidak dapat dihapus." };
    }

    const { error } = await supabase.from("claim_document_types").delete().eq("id", id);
    if (error) return { error: error.message };

    revalidatePath("/admin/master-data/claim-requirements");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// CLAIM REQUIREMENTS (mapping per category)
// ============================================================

export async function saveClaimRequirementsAction(
  categoryId: string,
  documentTypeIds: string[]
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();

    const { error: deleteError } = await supabase
      .from("claim_requirements")
      .delete()
      .eq("promotion_category_id", categoryId);
    if (deleteError) return { error: deleteError.message };

    if (documentTypeIds.length > 0) {
      const { error: insertError } = await supabase.from("claim_requirements").insert(
        documentTypeIds.map((docTypeId) => ({
          promotion_category_id: categoryId,
          document_type_id: docTypeId,
        }))
      );
      if (insertError) return { error: insertError.message };
    }

    revalidatePath("/admin/master-data/claim-requirements");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}

// ============================================================
// DOKUMEN PER AKTIVITAS KLAIM (plans/plan-aktivitas-klaim-dokumen.md)
// ============================================================

const claimActivityDocumentsSchema = z.object({
  activityId: z.string().uuid(),
  documents: z.array(z.object({ documentTypeId: z.string().uuid(), isRequired: z.boolean() })),
});

export async function saveClaimActivityDocumentsAction(
  activityId: string,
  documents: { documentTypeId: string; isRequired: boolean }[]
): Promise<{ error?: string }> {
  try {
    const { supabase } = await requireAdmin();

    const parsed = claimActivityDocumentsSchema.safeParse({ activityId, documents });
    if (!parsed.success) return { error: "Input tidak valid" };
    const selected = parsed.data.documents;

    // Simpan dulu, baru lepas: kegagalan di tengah tidak boleh membuat
    // aktivitas kehilangan daftar dokumennya.
    if (selected.length > 0) {
      const { error } = await supabase.from("claim_activity_documents").upsert(
        selected.map((d) => ({
          claim_activity_id: activityId,
          document_type_id: d.documentTypeId,
          is_required: d.isRequired,
        })),
        { onConflict: "claim_activity_id,document_type_id" }
      );
      if (error) return { error: error.message };
    }

    const removal = supabase
      .from("claim_activity_documents")
      .delete()
      .eq("claim_activity_id", activityId);
    const { error: removeError } =
      selected.length > 0
        ? await removal.not(
            "document_type_id",
            "in",
            `(${selected.map((d) => d.documentTypeId).join(",")})`
          )
        : await removal;
    if (removeError) return { error: removeError.message };

    revalidatePath("/admin/master-data/claim-requirements");
    return {};
  } catch {
    return { error: "Anda tidak memiliki akses." };
  }
}
