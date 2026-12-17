import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendSkpSubmittedEmail: vi.fn() }));

import {
  saveDraftCampaignAction,
  submitCampaignAction,
  createDistributorReceiptAction,
} from "./campaigns";
import { createClient } from "@/lib/supabase/server";

// -------------------------------------------------------
// Mock builder helpers
// -------------------------------------------------------

function makeQueryChain(data: unknown) {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data }),
  };
}

function makeFileCountChain(count: number) {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockResolvedValue({ count, error: null }),
  };
}

// Cek kepemilikan SKP (select → eq → eq → maybeSingle): SKP milik user-1.
function makeOwnedChain() {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: ownDraft }),
  };
}

function setupMocks() {
  const mockClient = {
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }),
    },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users")
        return makeQueryChain({ role: "user", is_active: true, department_id: null, region_id: null });
      if (table === "departments") return makeQueryChain({ name: "Marketing" });
      if (table === "campaign_files") return makeFileCountChain(0);
      if (table === "campaigns") return makeOwnedChain();
      return {};
    }),
  };

  (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);

  return { mockClient };
}

const uuid = "11111111-1111-4111-8111-111111111111";
// SKP draft milik user-1 (cek akses edit: status, created_by, region_id).
const ownDraft = { id: uuid, status: "draft", created_by: "user-1", region_id: uuid };

function baseSubmitData(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: uuid,
    name: "Test SKP",
    department_id: uuid,
    brand_id: uuid,
    region_id: uuid,
    channel_id: uuid,
    promotion_category_id: uuid,
    mechanism: "Test mechanism",
    avg_sales_3months: 0,
    requested_budget: 50000,
    sales_projection: 0,
    start_date: "2026-01-01",
    end_date: "2026-01-31",
    ...overrides,
  };
}

describe("submitCampaignAction — optional numeric fields", () => {
  it("accepts avg_sales_3months and sales_projection left at 0 (schema validation passes)", async () => {
    setupMocks();

    const result = await submitCampaignAction(baseSubmitData());

    // If schema validation rejected the 0 values, we'd get a validation message here
    // instead of the (later) file-count check message.
    expect(result.error).toBe("Minimal 1 dokumen SKP harus diupload sebelum mengajukan");
  });
});

describe("submitCampaignAction — minimum requested_budget", () => {
  it("rejects requested_budget of 0 with a validation message", async () => {
    setupMocks();

    const result = await submitCampaignAction(baseSubmitData({ requested_budget: 0 }));

    expect(result.error).toBe("Budget harus lebih dari Rp10.000");
  });

  it("rejects placeholder requested_budget values below the threshold (e.g. 1000)", async () => {
    setupMocks();

    const result = await submitCampaignAction(baseSubmitData({ requested_budget: 1000 }));

    expect(result.error).toBe("Budget harus lebih dari Rp10.000");
  });

  it("accepts requested_budget above the threshold and proceeds past schema validation", async () => {
    setupMocks();

    const result = await submitCampaignAction(baseSubmitData({ requested_budget: 10001 }));

    expect(result.error).toBe("Minimal 1 dokumen SKP harus diupload sebelum mengajukan");
  });
});

// -------------------------------------------------------
// distributor_id
// -------------------------------------------------------

// -------------------------------------------------------
// Distributor wajib untuk Sales / Trade Marketing (Fase 5)
// -------------------------------------------------------

describe("submitCampaignAction — Distributor wajib untuk Sales/TM", () => {
  function setupWithDepartment(deptName: string) {
    const captured: { payload?: Record<string, unknown> } = {};
    const chain = {
      update: vi.fn().mockImplementation((p: unknown) => {
        captured.payload = p as Record<string, unknown>;
        return chain;
      }),
      eq: vi.fn().mockImplementation(() => chain),
      select: vi.fn().mockImplementation(() => chain),
      maybeSingle: vi.fn().mockResolvedValue({ data: ownDraft }),
      then: (resolve: (v: unknown) => void) => resolve({ data: [{ id: uuid }], error: null }),
    };
    const mockClient = {
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }),
      },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role: "user", is_active: true, department_id: null, region_id: null });
        if (table === "departments") return makeQueryChain({ name: deptName });
        if (table === "campaign_files") return makeFileCountChain(1);
        if (table === "campaigns") return chain;
        if (table === "approval_history")
          return { insert: vi.fn().mockResolvedValue({ error: null }) };
        return {};
      }),
    };
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);
    return { captured, update: chain.update };
  }

  it("menolak SKP Trade Marketing tanpa distributor dengan pesan yang menjelaskan alasannya", async () => {
    const { update } = setupWithDepartment("Trade Marketing");
    const result = await submitCampaignAction(
      baseSubmitData({ distributor_id: null }) as Parameters<typeof submitCampaignAction>[0]
    );
    expect(result.error).toContain("tidak akan terlihat oleh distributor");
    expect(update).not.toHaveBeenCalled();
  });

  it("menolak SKP Sales tanpa distributor", async () => {
    const { update } = setupWithDepartment("Sales");
    const result = await submitCampaignAction(
      baseSubmitData() as Parameters<typeof submitCampaignAction>[0]
    );
    expect(result.error).toContain("Distributor wajib");
    expect(update).not.toHaveBeenCalled();
  });

  it("menerima SKP Sales dengan distributor", async () => {
    const { captured } = setupWithDepartment("Sales");
    const result = await submitCampaignAction(
      baseSubmitData({ distributor_id: uuid }) as Parameters<typeof submitCampaignAction>[0]
    );
    expect(result.error).toBeUndefined();
    expect(captured.payload).toMatchObject({ distributor_id: uuid });
  });

  it("departemen lain tidak terpengaruh", async () => {
    const { captured } = setupWithDepartment("Marketing");
    const result = await submitCampaignAction(
      baseSubmitData({ distributor_id: null }) as Parameters<typeof submitCampaignAction>[0]
    );
    expect(result.error).toBeUndefined();
    expect(captured.payload).toMatchObject({ distributor_id: null });
  });
});

function makeInsertChain(captured: { payload?: unknown }) {
  return {
    insert: vi.fn().mockImplementation((p: unknown) => {
      captured.payload = p;
      return {
        select: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: { id: uuid }, error: null }),
      };
    }),
  };
}

function makeUpdateChain(captured: { payload?: unknown }) {
  const chain = {
    update: vi.fn().mockImplementation((p: unknown) => {
      captured.payload = p;
      return chain;
    }),
    eq: vi.fn().mockImplementation(() => chain),
    select: vi.fn().mockImplementation(() => chain),
    maybeSingle: vi.fn().mockResolvedValue({ data: ownDraft }),
    then: (resolve: (v: unknown) => void) => resolve({ data: [{ id: uuid }], error: null }),
  };
  return chain;
}

describe("distributor_id disimpan mengikuti pola vendor_id", () => {
  it("saveDraftCampaignAction menyertakan distributor_id di payload insert", async () => {
    const captured: { payload?: Record<string, unknown> } = {};
    const mockClient = {
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }),
      },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role: "user", is_active: true, department_id: null, region_id: null });
        if (table === "campaigns") return makeInsertChain(captured);
        return {};
      }),
    };
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);

    const result = await saveDraftCampaignAction({
      name: "Draft SKP",
      department_id: uuid,
      brand_id: uuid,
      region_id: uuid,
      distributor_id: uuid,
    });

    expect(result.error).toBeUndefined();
    expect(captured.payload).toMatchObject({ distributor_id: uuid });
  });

  it("submitCampaignAction menyertakan distributor_id di payload update", async () => {
    const captured: { payload?: Record<string, unknown> } = {};
    const mockClient = {
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }),
      },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role: "user", is_active: true, department_id: null, region_id: null });
        if (table === "departments") return makeQueryChain({ name: "Marketing" });
        if (table === "campaign_files") return makeFileCountChain(1);
        if (table === "campaigns") return makeUpdateChain(captured);
        if (table === "approval_history")
          return { insert: vi.fn().mockResolvedValue({ error: null }) };
        return {};
      }),
    };
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);

    const result = await submitCampaignAction(
      baseSubmitData({ distributor_id: uuid }) as Parameters<typeof submitCampaignAction>[0]
    );

    expect(result.error).toBeUndefined();
    expect(captured.payload).toMatchObject({ distributor_id: uuid });
  });

  it("distributor_id boleh kosong: tersimpan sebagai null", async () => {
    const captured: { payload?: Record<string, unknown> } = {};
    const mockClient = {
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }),
      },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role: "user", is_active: true, department_id: null, region_id: null });
        if (table === "campaigns") return makeInsertChain(captured);
        return {};
      }),
    };
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);

    const result = await saveDraftCampaignAction({
      name: "Draft tanpa distributor",
      department_id: uuid,
      brand_id: uuid,
      region_id: uuid,
    });

    expect(result.error).toBeUndefined();
    expect(captured.payload).toMatchObject({ distributor_id: null });
  });
});

// -------------------------------------------------------
// createDistributorReceiptAction — pengaman per perusahaan (Fase 1)
// -------------------------------------------------------

function setupReceiptMocks({
  role = "distributor",
  isActive = true,
  userDistributorId = "co-edm" as string | null,
  userScope = "pusat" as "cabang" | "pusat" | null,
  userRegionId = null as string | null,
  campaign = { id: "camp-1", distributor_id: "co-edm" } as
    | { id: string; distributor_id: string | null; region_id?: string | null }
    | null,
  insertError = null as { code?: string; message: string } | null,
} = {}) {
  const insertChain = { insert: vi.fn().mockResolvedValue({ error: insertError }) };
  const mockClient = {
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: "dist-user-1" } } }),
    },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users")
        return makeQueryChain({
          role,
          is_active: isActive,
          region_id: userRegionId,
          distributor_id: userDistributorId,
          distributor_scope: userScope,
        });
      if (table === "campaigns") return makeQueryChain(campaign);
      if (table === "distributor_receipts") return insertChain;
      return {};
    }),
  };
  (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);
  return { insertChain };
}

describe("createDistributorReceiptAction — pengaman per perusahaan", () => {
  it("rejects a distributor from another company without inserting", async () => {
    const { insertChain } = setupReceiptMocks({
      userDistributorId: "co-bir",
      campaign: { id: "camp-1", distributor_id: "co-edm" },
    });
    const result = await createDistributorReceiptAction("camp-1", null);
    expect(result).toEqual({ error: "SKP ini bukan milik distributor Anda" });
    expect(insertChain.insert).not.toHaveBeenCalled();
  });

  it("rejects a cabang account outside its region, allows it inside (Fase 3)", async () => {
    const { insertChain } = setupReceiptMocks({
      userScope: "cabang",
      userRegionId: "region-wcj",
      campaign: { id: "camp-1", distributor_id: "co-edm", region_id: "region-ejb" },
    });
    expect(await createDistributorReceiptAction("camp-1", null)).toEqual({
      error: "SKP ini di luar region akun Anda",
    });
    expect(insertChain.insert).not.toHaveBeenCalled();

    setupReceiptMocks({
      userScope: "cabang",
      userRegionId: "region-wcj",
      campaign: { id: "camp-1", distributor_id: "co-edm", region_id: "region-wcj" },
    });
    expect(await createDistributorReceiptAction("camp-1", null)).toEqual({ success: true });
  });
});

describe("createDistributorReceiptAction — kasus lain pengaman", () => {
  it("rejects a distributor account with no company even on an unassigned campaign", async () => {
    const { insertChain } = setupReceiptMocks({
      userDistributorId: null,
      campaign: { id: "camp-1", distributor_id: null },
    });
    const result = await createDistributorReceiptAction("camp-1", null);
    expect(result).toEqual({ error: "Akun Anda belum terhubung ke perusahaan distributor" });
    expect(insertChain.insert).not.toHaveBeenCalled();
  });

  it("allows same-company distributor and inserts the receipt", async () => {
    const { insertChain } = setupReceiptMocks();
    const result = await createDistributorReceiptAction("camp-1", "  ok  ");
    expect(result).toEqual({ success: true });
    expect(insertChain.insert).toHaveBeenCalledWith({
      campaign_id: "camp-1",
      received_by: "dist-user-1",
      notes: "ok",
    });
  });

  it("rejects a mapped distributor on a campaign without a company (Fase 6)", async () => {
    setupReceiptMocks({ campaign: { id: "camp-1", distributor_id: null } });
    const result = await createDistributorReceiptAction("camp-1", null);
    expect(result).toEqual({ error: "SKP ini bukan milik distributor Anda" });
  });

  it("returns not-found when the campaign is not visible", async () => {
    setupReceiptMocks({ campaign: null });
    const result = await createDistributorReceiptAction("camp-1", null);
    expect(result).toEqual({ error: "SKP tidak ditemukan" });
  });
});

describe("createDistributorReceiptAction — SKP induk nasional (SKP Nasional Fase 1)", () => {
  it("menolak tanda terima pada induk nasional tanpa menulis apa pun", async () => {
    const { insertChain } = setupReceiptMocks({
      campaign: { id: "camp-1", distributor_id: null, is_national: true } as never,
    });
    const result = await createDistributorReceiptAction("camp-1", null);
    expect(result.error).toContain("SKP Nasional tidak menerima");
    expect(insertChain.insert).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------
// Centang "Berlaku Nasional" di form SKP (SKP Nasional Fase 9)
// -------------------------------------------------------

describe("form SKP — penanda Berlaku Nasional", () => {
  function setupNational({
    role = "admin",
    deptName = "Trade Marketing",
    regionName = "National",
  }: { role?: string; deptName?: string; regionName?: string } = {}) {
    const captured: { payload?: Record<string, unknown> } = {};
    const campaigns = {
      insert: vi.fn().mockImplementation((p: unknown) => {
        captured.payload = p as Record<string, unknown>;
        return {
          select: vi.fn().mockReturnThis(),
          single: vi.fn().mockResolvedValue({ data: { id: uuid }, error: null }),
        };
      }),
      update: vi.fn().mockImplementation((p: unknown) => {
        captured.payload = p as Record<string, unknown>;
        return campaigns;
      }),
      eq: vi.fn().mockImplementation(() => campaigns),
      select: vi.fn().mockImplementation(() => campaigns),
      maybeSingle: vi.fn().mockResolvedValue({ data: ownDraft }),
      then: (resolve: (v: unknown) => void) => resolve({ data: [{ id: uuid }], error: null }),
    };
    const mockClient = {
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }),
      },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role, is_active: true, department_id: null, region_id: null });
        if (table === "departments") return makeQueryChain({ name: deptName });
        if (table === "regions") return makeQueryChain({ name: regionName });
        if (table === "campaign_files") return makeFileCountChain(1);
        if (table === "campaigns") return campaigns;
        if (table === "approval_history")
          return { insert: vi.fn().mockResolvedValue({ error: null }) };
        return {};
      }),
    };
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);
    return { captured, campaigns };
  }

  const draft = { name: "SKP Nasional", department_id: uuid, brand_id: uuid, region_id: uuid };

  it("draft: admin menyimpan SKP nasional tanpa distributor beserta batas klaim", async () => {
    const { captured } = setupNational();
    const result = await saveDraftCampaignAction({
      ...draft,
      distributor_id: uuid,
      is_national: true,
      claim_deadline: "2026-12-31",
    });
    expect(result.error).toBeUndefined();
    expect(captured.payload).toMatchObject({
      is_national: true,
      distributor_id: null,
      claim_deadline: "2026-12-31",
      status: "draft",
    });
  });

  it("draft: role selain admin ditolak mengirim penanda nasional", async () => {
    const { campaigns } = setupNational({ role: "user" });
    const result = await saveDraftCampaignAction({ ...draft, is_national: true });
    expect(result.error).toBe("Hanya admin yang dapat mengubah tanda SKP Nasional");
    expect(campaigns.insert).not.toHaveBeenCalled();
  });

  it("draft: role selain admin tidak pernah menulis kolom nasional", async () => {
    const { captured } = setupNational({ role: "user" });
    const result = await saveDraftCampaignAction({ ...draft, is_national: false });
    expect(result.error).toBeUndefined();
    expect(captured.payload).not.toHaveProperty("is_national");
    expect(captured.payload).not.toHaveProperty("claim_deadline");
  });

  it("draft: SKP nasional ditolak bila region bukan National atau departemen bukan Sales/TM", async () => {
    const a = setupNational({ regionName: "Jawa Barat" });
    expect((await saveDraftCampaignAction({ ...draft, is_national: true })).error).toBe(
      "SKP Nasional harus ber-region National"
    );
    expect(a.campaigns.insert).not.toHaveBeenCalled();

    const b = setupNational({ deptName: "Marketing" });
    expect((await saveDraftCampaignAction({ ...draft, is_national: true })).error).toContain(
      "Sales / Trade Marketing"
    );
    expect(b.campaigns.insert).not.toHaveBeenCalled();
  });

  it("draft: admin melepas centang saat edit — tanda dicabut dan batas klaim dikosongkan", async () => {
    const { captured } = setupNational();
    const result = await saveDraftCampaignAction({
      ...draft,
      id: uuid,
      is_national: false,
      claim_deadline: "2026-12-31",
    });
    expect(result.error).toBeUndefined();
    expect(captured.payload).toMatchObject({ is_national: false, claim_deadline: null });
  });

  it("ajukan: SKP nasional Sales/TM lolos tanpa distributor", async () => {
    const { captured } = setupNational({ deptName: "Sales" });
    const result = await submitCampaignAction(
      baseSubmitData({ is_national: true, claim_deadline: "2026-12-31" }) as Parameters<
        typeof submitCampaignAction
      >[0]
    );
    expect(result.error).toBeUndefined();
    expect(captured.payload).toMatchObject({
      is_national: true,
      distributor_id: null,
      claim_deadline: "2026-12-31",
      status: "submitted",
    });
  });

  it("ajukan: role selain admin ditolak mengirim penanda nasional", async () => {
    const { campaigns } = setupNational({ role: "manager", deptName: "Sales" });
    const result = await submitCampaignAction(
      baseSubmitData({ is_national: true }) as Parameters<typeof submitCampaignAction>[0]
    );
    expect(result.error).toBe("Hanya admin yang dapat mengubah tanda SKP Nasional");
    expect(campaigns.update).not.toHaveBeenCalled();
  });

  it("ajukan: batas klaim yang bukan tanggal sah ditolak", async () => {
    const { campaigns } = setupNational();
    const result = await submitCampaignAction(
      baseSubmitData({ is_national: true, claim_deadline: "2026-02-31" }) as Parameters<
        typeof submitCampaignAction
      >[0]
    );
    expect(result.error).toBe("Tanggal batas klaim tidak valid");
    expect(campaigns.update).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------
// Pembuat SKP atau rekan Sales satu region yang boleh menyimpan / mengajukan
// -------------------------------------------------------

describe("SKP milik akun lain", () => {
  function setupOtherCreator({
    campaign = { id: uuid, status: "rejected", created_by: "ass-1", region_id: "region-ejb" } as
      | Record<string, unknown>
      | null,
    actor = { role: "user", region_id: "region-ejb", department: { name: "Sales" } } as Record<string, unknown>,
  } = {}) {
    const update = vi.fn();
    const chain: Record<string, unknown> = {
      select: vi.fn().mockImplementation(() => chain),
      eq: vi.fn().mockImplementation(() => chain),
      maybeSingle: vi.fn().mockResolvedValue({ data: campaign }),
      update: vi.fn().mockImplementation((p: unknown) => {
        update(p);
        return chain;
      }),
      then: (resolve: (v: unknown) => void) => resolve({ data: [{ id: uuid }], error: null }),
    };
    const mockClient = {
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ is_active: true, department_id: uuid, ...actor });
        if (table === "campaigns") return chain;
        return {};
      }),
    };
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);
    return { update };
  }

  const draftInput = { id: uuid, name: "Draft rekan", department_id: uuid, brand_id: uuid, region_id: uuid };

  it("rekan Sales satu region boleh menyimpan draft SKP ditolak buatan ASS", async () => {
    const { update } = setupOtherCreator();
    const result = await saveDraftCampaignAction(draftInput);
    expect(result.error).toBeUndefined();
    expect(update).toHaveBeenCalled();
  });

  it("akun region lain: simpan draft gagal dengan pesan jelas, tanpa mengubah apa pun", async () => {
    const { update } = setupOtherCreator({
      actor: { role: "user", region_id: "region-lain", department: { name: "Sales" } },
    });
    const result = await saveDraftCampaignAction(draftInput);
    expect(result.error).toContain("di luar region Anda");
    expect(update).not.toHaveBeenCalled();
  });

  it("akun region lain: ajukan ditolak sebelum mengubah apa pun", async () => {
    const { update } = setupOtherCreator({
      actor: { role: "user", region_id: "region-lain", department: { name: "Sales" } },
    });
    const result = await submitCampaignAction(baseSubmitData());
    expect(result.error).toContain("di luar region Anda");
    expect(update).not.toHaveBeenCalled();
  });

  it("SKP tidak terlihat (RLS) ditolak", async () => {
    const { update } = setupOtherCreator({ campaign: null });
    const result = await submitCampaignAction(baseSubmitData());
    expect(result.error).toContain("di luar region Anda");
    expect(update).not.toHaveBeenCalled();
  });

  it("admin tidak bisa menyimpan draft milik orang lain lewat form", async () => {
    const { update } = setupOtherCreator({
      actor: { role: "admin", region_id: null, department: null },
    });
    const result = await saveDraftCampaignAction(draftInput);
    expect(result.error).toBeDefined();
    expect(update).not.toHaveBeenCalled();
  });
});
