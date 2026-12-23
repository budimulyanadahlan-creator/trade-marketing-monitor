import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  addDistributorDepotAction,
  renameDistributorDepotAction,
  setDistributorDepotActiveAction,
} from "./master-data";
import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";

const DISTRIBUTOR_ID = "6f1c2a8e-4b7d-4c2a-9f1e-1a2b3c4d5e6f";
const REGION_ID = "7a2d3b9f-5c8e-4d3b-8a2f-2b3c4d5e6f7a";
const DEPOT_ID = "8b3e4cad-6d9f-4e4c-9b3a-3c4d5e6f7a8b";

function setupMocks({
  role = "admin",
  region = { name: "West Java", is_active: true } as { name: string; is_active: boolean } | null,
  insertError = null as { code?: string; message: string } | null,
  updateError = null as { code?: string; message: string } | null,
  updatedRows = [{ id: DEPOT_ID }] as { id: string }[],
} = {}) {
  const updateEq = vi.fn().mockReturnValue({
    select: vi.fn().mockResolvedValue({ data: updateError ? null : updatedRows, error: updateError }),
  });
  const update = vi.fn().mockReturnValue({ eq: updateEq });
  const insert = vi.fn().mockResolvedValue({ error: insertError });
  (createClient as ReturnType<typeof vi.fn>).mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          single: vi.fn().mockResolvedValue({ data: { role, is_active: true } }),
        };
      }
      if (table === "regions") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: region, error: null }),
        };
      }
      if (table === "distributor_depots") return { insert, update };
      return {};
    }),
  });
  return { insert, update, updateEq };
}

function form(overrides: Record<string, string> = {}) {
  const fd = new FormData();
  const entries = { distributor_id: DISTRIBUTOR_ID, region_id: REGION_ID, name: "Depo Bandung", ...overrides };
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

beforeEach(() => vi.clearAllMocks());

describe("addDistributorDepotAction", () => {
  it("menyimpan depo dengan nama tanpa spasi tepi", async () => {
    const { insert } = setupMocks();
    expect(await addDistributorDepotAction(form({ name: "  Depo Bandung " }))).toEqual({ success: true });
    expect(insert).toHaveBeenCalledWith({
      distributor_id: DISTRIBUTOR_ID,
      region_id: REGION_ID,
      name: "Depo Bandung",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/master-data/distributors");
  });

  it.each([
    [{ name: "   " }, "Nama depo harus diisi"],
    [{ region_id: "" }, "Region harus dipilih"],
    [{ distributor_id: "bukan-uuid" }, "Distributor tidak valid"],
  ])("menolak input tidak lengkap %j", async (overrides, message) => {
    const { insert } = setupMocks();
    expect((await addDistributorDepotAction(form(overrides))).error).toBe(message);
    expect(insert).not.toHaveBeenCalled();
  });

  it.each([
    ["National", { name: "National", is_active: true }],
    ["nonaktif", { name: "West Java", is_active: false }],
    ["tidak dikenal", null],
  ])("menolak region %s", async (_label, region) => {
    const { insert } = setupMocks({ region });
    expect((await addDistributorDepotAction(form())).error).toBe(
      "Region tidak bisa dipakai untuk depo. Pilih region aktif selain National."
    );
    expect(insert).not.toHaveBeenCalled();
  });

  it("menjelaskan penolakan nama ganda", async () => {
    setupMocks({ insertError: { code: "23505", message: "duplicate key" } });
    expect((await addDistributorDepotAction(form())).error).toBe(
      "Depo dengan nama ini sudah ada untuk distributor dan region tersebut (termasuk yang nonaktif)."
    );
  });

  it.each(["user", "manager", "finance", "distributor"])("menolak role %s", async (role) => {
    const { insert } = setupMocks({ role });
    expect((await addDistributorDepotAction(form())).error).toBe("Anda tidak memiliki akses.");
    expect(insert).not.toHaveBeenCalled();
  });
});

describe("renameDistributorDepotAction", () => {
  it("mengganti nama saja, tanpa spasi tepi", async () => {
    const { update, updateEq } = setupMocks();
    expect(await renameDistributorDepotAction(DEPOT_ID, "  Depo Bogor ")).toEqual({ success: true });
    expect(update).toHaveBeenCalledWith({ name: "Depo Bogor" });
    expect(updateEq).toHaveBeenCalledWith("id", DEPOT_ID);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/master-data/distributors");
  });

  it.each([
    [DEPOT_ID, "   ", "Nama depo harus diisi"],
    ["bukan-uuid", "Depo Bogor", "Depo tidak valid"],
  ])("menolak input %s / %j", async (id, name, message) => {
    const { update } = setupMocks();
    expect((await renameDistributorDepotAction(id, name)).error).toBe(message);
    expect(update).not.toHaveBeenCalled();
  });

  it("menjelaskan penolakan nama ganda", async () => {
    setupMocks({ updateError: { code: "23505", message: "duplicate key" } });
    expect((await renameDistributorDepotAction(DEPOT_ID, "Depo Bogor")).error).toBe(
      "Depo dengan nama ini sudah ada untuk distributor dan region tersebut (termasuk yang nonaktif)."
    );
  });

  it("tidak melaporkan sukses bila tidak ada baris yang berubah", async () => {
    setupMocks({ updatedRows: [] });
    expect((await renameDistributorDepotAction(DEPOT_ID, "Depo Bogor")).error).toBe("Depo tidak ditemukan.");
  });

  it.each(["user", "manager", "finance", "distributor"])("menolak role %s", async (role) => {
    const { update } = setupMocks({ role });
    expect((await renameDistributorDepotAction(DEPOT_ID, "Depo Bogor")).error).toBe("Anda tidak memiliki akses.");
    expect(update).not.toHaveBeenCalled();
  });
});

describe("setDistributorDepotActiveAction", () => {
  it.each([true, false])("mengubah status aktif saja menjadi %s", async (isActive) => {
    const { update, updateEq } = setupMocks();
    expect(await setDistributorDepotActiveAction(DEPOT_ID, isActive)).toEqual({ success: true });
    expect(update).toHaveBeenCalledWith({ is_active: isActive });
    expect(updateEq).toHaveBeenCalledWith("id", DEPOT_ID);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/master-data/distributors");
  });

  it("tidak melaporkan sukses bila tidak ada baris yang berubah", async () => {
    setupMocks({ updatedRows: [] });
    expect((await setDistributorDepotActiveAction(DEPOT_ID, false)).error).toBe("Depo tidak ditemukan.");
  });

  it.each(["user", "manager", "finance", "distributor"])("menolak role %s", async (role) => {
    const { update } = setupMocks({ role });
    expect((await setDistributorDepotActiveAction(DEPOT_ID, false)).error).toBe("Anda tidak memiliki akses.");
    expect(update).not.toHaveBeenCalled();
  });
});
