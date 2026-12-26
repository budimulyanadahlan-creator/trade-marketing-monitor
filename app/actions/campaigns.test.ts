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
  getCampaignEditDataAction,
  changeCampaignDepotsAction,
  changeCampaignClaimActivityAction,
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

type SaveArgs = { p_id: string | null; p_fields: Record<string, unknown>; p_depot_ids: string[] | null };

/** RPC save_campaign_form (migrasi 099): menangkap isian SKP dan depo yang dikirim. */
function makeSaveRpc(
  captured: { payload?: unknown; args?: SaveArgs } = {},
  result: { data: string | null; error: { message: string } | null } = { data: uuid, error: null }
) {
  return vi.fn().mockImplementation((fn: string, args: SaveArgs) => {
    if (fn !== "save_campaign_form") throw new Error(`RPC tak terduga: ${fn}`);
    captured.payload = args.p_fields;
    captured.args = args;
    return Promise.resolve(result);
  });
}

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
    const rpc = makeSaveRpc(captured);
    const mockClient = {
      rpc,
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }),
      },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role: "user", is_active: true, department_id: null, region_id: null });
        if (table === "departments") return makeQueryChain({ name: deptName });
        if (table === "campaign_files") return makeFileCountChain(1);
        if (table === "campaigns") return makeOwnedChain();
        if (table === "approval_history")
          return { insert: vi.fn().mockResolvedValue({ error: null }) };
        return {};
      }),
    };
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);
    return { captured, rpc };
  }

  it("menolak SKP Trade Marketing tanpa distributor dengan pesan yang menjelaskan alasannya", async () => {
    const { rpc } = setupWithDepartment("Trade Marketing");
    const result = await submitCampaignAction(
      baseSubmitData({ distributor_id: null }) as Parameters<typeof submitCampaignAction>[0]
    );
    expect(result.error).toContain("tidak akan terlihat oleh distributor");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("menolak SKP Sales tanpa distributor", async () => {
    const { rpc } = setupWithDepartment("Sales");
    const result = await submitCampaignAction(
      baseSubmitData() as Parameters<typeof submitCampaignAction>[0]
    );
    expect(result.error).toContain("Distributor wajib");
    expect(rpc).not.toHaveBeenCalled();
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

describe("distributor_id disimpan mengikuti pola vendor_id", () => {
  it("saveDraftCampaignAction menyertakan distributor_id di payload insert", async () => {
    const captured: { payload?: Record<string, unknown> } = {};
    const mockClient = {
      rpc: makeSaveRpc(captured),
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }),
      },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role: "user", is_active: true, department_id: null, region_id: null });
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
      rpc: makeSaveRpc(captured),
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }),
      },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role: "user", is_active: true, department_id: null, region_id: null });
        if (table === "departments") return makeQueryChain({ name: "Marketing" });
        if (table === "campaign_files") return makeFileCountChain(1);
        if (table === "campaigns") return makeOwnedChain();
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
      rpc: makeSaveRpc(captured),
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }),
      },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role: "user", is_active: true, department_id: null, region_id: null });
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
    const rpc = makeSaveRpc(captured);
    const mockClient = {
      rpc,
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }),
      },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role, is_active: true, department_id: null, region_id: null });
        if (table === "departments") return makeQueryChain({ name: deptName });
        if (table === "regions") return makeQueryChain({ name: regionName });
        if (table === "campaign_files") return makeFileCountChain(1);
        if (table === "campaigns") return makeOwnedChain();
        if (table === "approval_history")
          return { insert: vi.fn().mockResolvedValue({ error: null }) };
        return {};
      }),
    };
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);
    return { captured, rpc };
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
    const { rpc } = setupNational({ role: "user" });
    const result = await saveDraftCampaignAction({ ...draft, is_national: true });
    expect(result.error).toBe("Hanya admin yang dapat mengubah tanda SKP Nasional");
    expect(rpc).not.toHaveBeenCalled();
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
    expect(a.rpc).not.toHaveBeenCalled();

    const b = setupNational({ deptName: "Marketing" });
    expect((await saveDraftCampaignAction({ ...draft, is_national: true })).error).toContain(
      "Sales / Trade Marketing"
    );
    expect(b.rpc).not.toHaveBeenCalled();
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
    const { rpc } = setupNational({ role: "manager", deptName: "Sales" });
    const result = await submitCampaignAction(
      baseSubmitData({ is_national: true }) as Parameters<typeof submitCampaignAction>[0]
    );
    expect(result.error).toBe("Hanya admin yang dapat mengubah tanda SKP Nasional");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("ajukan: batas klaim yang bukan tanggal sah ditolak", async () => {
    const { rpc } = setupNational();
    const result = await submitCampaignAction(
      baseSubmitData({ is_national: true, claim_deadline: "2026-02-31" }) as Parameters<
        typeof submitCampaignAction
      >[0]
    );
    expect(result.error).toBe("Tanggal batas klaim tidak valid");
    expect(rpc).not.toHaveBeenCalled();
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
    const rpc = makeSaveRpc();
    const chain: Record<string, unknown> = {
      select: vi.fn().mockImplementation(() => chain),
      eq: vi.fn().mockImplementation(() => chain),
      maybeSingle: vi.fn().mockResolvedValue({ data: campaign }),
    };
    const mockClient = {
      rpc,
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ is_active: true, department_id: uuid, ...actor });
        if (table === "campaigns") return chain;
        return {};
      }),
    };
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);
    return { rpc };
  }

  const draftInput = { id: uuid, name: "Draft rekan", department_id: uuid, brand_id: uuid, region_id: uuid };

  it("rekan Sales satu region boleh menyimpan draft SKP ditolak buatan ASS", async () => {
    const { rpc } = setupOtherCreator();
    const result = await saveDraftCampaignAction(draftInput);
    expect(result.error).toBeUndefined();
    expect(rpc).toHaveBeenCalled();
  });

  it("akun region lain: simpan draft gagal dengan pesan jelas, tanpa mengubah apa pun", async () => {
    const { rpc } = setupOtherCreator({
      actor: { role: "user", region_id: "region-lain", department: { name: "Sales" } },
    });
    const result = await saveDraftCampaignAction(draftInput);
    expect(result.error).toContain("di luar region Anda");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("akun region lain: ajukan ditolak sebelum mengubah apa pun", async () => {
    const { rpc } = setupOtherCreator({
      actor: { role: "user", region_id: "region-lain", department: { name: "Sales" } },
    });
    const result = await submitCampaignAction(baseSubmitData());
    expect(result.error).toContain("di luar region Anda");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("SKP tidak terlihat (RLS) ditolak", async () => {
    const { rpc } = setupOtherCreator({ campaign: null });
    const result = await submitCampaignAction(baseSubmitData());
    expect(result.error).toContain("di luar region Anda");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("admin tidak bisa menyimpan draft milik orang lain lewat form", async () => {
    const { rpc } = setupOtherCreator({
      actor: { role: "admin", region_id: null, department: null },
    });
    const result = await saveDraftCampaignAction(draftInput);
    expect(result.error).toBeDefined();
    expect(rpc).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------
// Depo SKP (Isian Depo Fase 4): satu operasi dengan SKP
// -------------------------------------------------------

describe("depo SKP", () => {
  const depotId = "22222222-2222-4222-8222-222222222222";

  function setupDepot(result?: Parameters<typeof makeSaveRpc>[1]) {
    const captured: { args?: SaveArgs } = {};
    const history = vi.fn().mockResolvedValue({ error: null });
    const mockClient = {
      rpc: makeSaveRpc(captured, result),
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role: "user", is_active: true, department_id: null, region_id: null });
        if (table === "departments") return makeQueryChain({ name: "Sales" });
        if (table === "campaign_files") return makeFileCountChain(1);
        if (table === "campaigns") return makeOwnedChain();
        if (table === "approval_history") return { insert: history };
        return {};
      }),
    };
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);
    return { captured, history };
  }

  const draft = {
    name: "Draft",
    department_id: uuid,
    brand_id: uuid,
    region_id: uuid,
    distributor_id: uuid,
  };

  it("draft baru dan ajukan mengirim depo bersama isian SKP", async () => {
    const a = setupDepot();
    expect(await saveDraftCampaignAction({ ...draft, depot_ids: [depotId] })).toEqual({
      campaignId: uuid,
    });
    expect(a.captured.args).toMatchObject({ p_id: null, p_depot_ids: [depotId] });
    expect(a.captured.args?.p_fields).not.toHaveProperty("depot_ids");

    const b = setupDepot();
    const result = await submitCampaignAction(
      baseSubmitData({ distributor_id: uuid, depot_ids: [depotId] }) as Parameters<
        typeof submitCampaignAction
      >[0]
    );
    expect(result.error).toBeUndefined();
    expect(b.captured.args).toMatchObject({
      p_id: uuid,
      p_fields: { status: "submitted" },
      p_depot_ids: [depotId],
    });
  });

  it("tanpa daftar depo, depo SKP tidak disentuh", async () => {
    const { captured } = setupDepot();
    await saveDraftCampaignAction({ ...draft, id: uuid });
    expect(captured.args).toMatchObject({ p_id: uuid, p_depot_ids: null });
  });

  it("depo tidak sah: pesan database diteruskan dan riwayat Ajukan tidak ditulis", async () => {
    const message = 'Depo "Bogor" sudah dinonaktifkan. Lepas centangnya atau pilih depo lain.';
    const { history } = setupDepot({ data: null, error: { message } });
    expect((await saveDraftCampaignAction({ ...draft, depot_ids: [depotId] })).error).toBe(message);
    const result = await submitCampaignAction(
      baseSubmitData({ distributor_id: uuid, depot_ids: [depotId] }) as Parameters<
        typeof submitCampaignAction
      >[0]
    );
    expect(result.error).toBe(message);
    expect(history).not.toHaveBeenCalled();
  });

  it("SKP yang tidak bisa diedit (hasil null) ditolak dengan pesan jelas", async () => {
    setupDepot({ data: null, error: null });
    expect((await saveDraftCampaignAction({ ...draft, id: uuid })).error).toContain(
      "di luar region Anda"
    );
  });
});

describe("getCampaignEditDataAction", () => {
  const depot = {
    id: "d9",
    distributor_id: "dist",
    region_id: "reg",
    name: "Depo Tutup",
    is_active: false,
  };

  function setupEditData(depots: { data: unknown; error: { message: string } | null }) {
    const from = vi.fn().mockImplementation((table: string) => {
      if (table === "users") return makeQueryChain({ role: "user", is_active: true });
      if (table === "campaign_files")
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          is: vi.fn().mockReturnThis(),
          order: vi.fn().mockResolvedValue({ data: [{ id: "f1" }], error: null }),
        };
      return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockResolvedValue(depots) };
    });
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
      from,
    });
  }

  it("mengembalikan dokumen dan depo tersimpan, termasuk yang nonaktif", async () => {
    setupEditData({ data: [{ depot }], error: null });
    expect(await getCampaignEditDataAction(uuid)).toEqual({ files: [{ id: "f1" }], depots: [depot] });
  });

  it("gagal membaca depo = error, bukan daftar kosong", async () => {
    setupEditData({ data: null, error: { message: "putus" } });
    expect(await getCampaignEditDataAction(uuid)).toEqual({ error: "putus" });
  });
});

// -------------------------------------------------------
// "Ubah Depo" oleh admin (Isian Depo Fase 8). Pencatatannya sendiri terjadi di
// fungsi database change_campaign_depots (supabase/tests/101).
// -------------------------------------------------------

describe("changeCampaignDepotsAction", () => {
  const depotId = "22222222-2222-4222-8222-222222222222";

  function setupChange(
    role: string,
    result: { data: boolean | null; error: { code?: string; message: string } | null }
  ) {
    const rpc = vi.fn().mockResolvedValue(result);
    const from = vi.fn().mockImplementation((table: string) => {
      if (table === "users") return makeQueryChain({ role, is_active: true });
      throw new Error(`Tabel tak terduga: ${table}`);
    });
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
      from,
      rpc,
    });
    return { rpc };
  }

  it.each(["user", "manager", "finance", "distributor"])(
    "role %s ditolak tanpa menyentuh database",
    async (role) => {
      const { rpc } = setupChange(role, { data: true, error: null });
      expect(await changeCampaignDepotsAction(uuid, [depotId])).toEqual({
        error: "Hanya admin yang dapat mengubah depo SKP",
      });
      expect(rpc).not.toHaveBeenCalled();
    }
  );

  it.each(["admin", "superadmin"])(
    "%s: depo dan catatannya ditulis lewat satu panggilan database",
    async (role) => {
      const { rpc } = setupChange(role, { data: true, error: null });
      expect(await changeCampaignDepotsAction(uuid, [depotId])).toEqual({ changed: true });
      expect(rpc.mock.calls).toEqual([
        ["change_campaign_depots", { p_campaign_id: uuid, p_depot_ids: [depotId] }],
      ]);
    }
  );

  it("tanpa perubahan: dilaporkan tidak berubah; daftar kosong tetap dikirim", async () => {
    const { rpc } = setupChange("admin", { data: false, error: null });
    expect(await changeCampaignDepotsAction(uuid, [])).toEqual({ changed: false });
    expect(rpc).toHaveBeenCalledWith("change_campaign_depots", {
      p_campaign_id: uuid,
      p_depot_ids: [],
    });
  });

  it("id tidak valid ditolak; penolakan database diteruskan", async () => {
    const bad = setupChange("admin", { data: true, error: null });
    expect(await changeCampaignDepotsAction(uuid, ["x"])).toEqual({ error: "Depo tidak valid" });
    expect(bad.rpc).not.toHaveBeenCalled();

    const message = 'Depo "Bogor" sudah dinonaktifkan. Lepas centangnya atau pilih depo lain.';
    setupChange("admin", { data: null, error: { message } });
    expect(await changeCampaignDepotsAction(uuid, [depotId])).toEqual({ error: message });
  });
});

// -------------------------------------------------------
// Aktivitas Klaim (Aktivitas Klaim Fase 3)
// -------------------------------------------------------

describe("Aktivitas Klaim di form SKP", () => {
  const rafaksi = "22222222-2222-4222-8222-222222222222";
  const addDiscount = "33333333-3333-4333-8333-333333333333";
  const other = "44444444-4444-4444-8444-444444444444";
  const activity = (id: string, name: string, sort_order: number) => ({
    promotion_category_id: uuid,
    activity: { id, name, sort_order, is_active: true },
  });

  function setup(links: unknown[] = [activity(addDiscount, "Add. Discount", 1), activity(rafaksi, "Rafaksi", 2)]) {
    const captured: { payload?: Record<string, unknown> } = {};
    const rpc = makeSaveRpc(captured);
    const mockClient = {
      rpc,
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "users")
          return makeQueryChain({ role: "user", is_active: true, department_id: null, region_id: null });
        if (table === "departments") return makeQueryChain({ name: "Marketing" });
        if (table === "campaign_files") return makeFileCountChain(1);
        if (table === "campaigns") return makeOwnedChain();
        if (table === "approval_history")
          return { insert: vi.fn().mockResolvedValue({ error: null }) };
        if (table === "claim_activity_categories")
          return {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockResolvedValue({ data: links, error: null }),
          };
        return {};
      }),
    };
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(mockClient);
    return { captured, rpc };
  }

  const submitWith = (claim_activity_id: string | null) =>
    submitCampaignAction(
      baseSubmitData({ claim_activity_id }) as Parameters<typeof submitCampaignAction>[0]
    );

  it("Simpan Draft menyimpan aktivitas yang dipilih, dan boleh kosong", async () => {
    const { captured } = setup();
    const draft = { name: "Draft", department_id: uuid, brand_id: uuid, region_id: uuid };

    expect((await saveDraftCampaignAction({ ...draft, claim_activity_id: rafaksi })).error).toBeUndefined();
    expect(captured.payload).toMatchObject({ claim_activity_id: rafaksi });

    expect((await saveDraftCampaignAction({ ...draft, claim_activity_id: null })).error).toBeUndefined();
    expect(captured.payload).toMatchObject({ claim_activity_id: null });
  });

  it("form yang tidak mengirim aktivitas tidak menyentuh aktivitas tersimpan", async () => {
    const { captured } = setup();
    await saveDraftCampaignAction({ name: "Draft", department_id: uuid, brand_id: uuid, region_id: uuid });
    expect(captured.payload).not.toHaveProperty("claim_activity_id");

    expect((await submitCampaignAction(baseSubmitData() as Parameters<typeof submitCampaignAction>[0])).error).toBeUndefined();
    expect(captured.payload).not.toHaveProperty("claim_activity_id");
  });

  it("Ajukan ditolak bila kategori punya beberapa aktivitas dan belum dipilih", async () => {
    const { rpc } = setup();
    expect((await submitWith(null)).error).toBe("Aktivitas Klaim harus dipilih");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("Ajukan ditolak bila aktivitas bukan pilihan kategorinya", async () => {
    const { rpc } = setup();
    expect((await submitWith(other)).error).toBe(
      "Aktivitas Klaim tidak termasuk pilihan kategori promosi SKP ini"
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("Ajukan menyimpan aktivitas yang dipilih", async () => {
    const { captured } = setup();
    expect((await submitWith(rafaksi)).error).toBeUndefined();
    expect(captured.payload).toMatchObject({ claim_activity_id: rafaksi, status: "submitted" });
  });

  it("kategori tanpa aktivitas tetap bisa diajukan tanpa aktivitas", async () => {
    const { captured } = setup([]);
    expect((await submitWith(null)).error).toBeUndefined();
    expect(captured.payload).toMatchObject({ claim_activity_id: null });
  });
});

// -------------------------------------------------------
// "Ubah Aktivitas" oleh admin (Aktivitas Klaim Fase 4). Penerusan ke klaim
// turunan dan pencatatannya terjadi di fungsi database
// change_campaign_claim_activity (supabase/tests/106).
// -------------------------------------------------------

describe("changeCampaignClaimActivityAction", () => {
  const activityId = "33333333-3333-4333-8333-333333333333";
  const rpcResult = (changed: boolean, children_changed = 0, children_skipped = 0) => ({
    data: { changed, children_changed, children_skipped },
    error: null,
  });

  function setupChange(
    role: string,
    campaign: { status: string; parent_campaign_id: string | null } | null,
    result: { data: unknown; error: { message: string } | null } = rpcResult(true)
  ) {
    const rpc = vi.fn().mockResolvedValue(result);
    const from = vi.fn().mockImplementation((table: string) => {
      if (table === "users") return makeQueryChain({ role, is_active: true });
      if (table === "campaigns") {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: campaign }),
        };
      }
      throw new Error(`Tabel tak terduga: ${table}`);
    });
    (createClient as ReturnType<typeof vi.fn>).mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
      from,
      rpc,
    });
    return { rpc };
  }

  const approved = { status: "approved", parent_campaign_id: null };

  it.each(["user", "manager", "finance", "distributor"])(
    "role %s ditolak tanpa menyentuh database",
    async (role) => {
      const { rpc } = setupChange(role, approved);
      expect(await changeCampaignClaimActivityAction(uuid, activityId)).toEqual({
        error: "Hanya admin yang dapat mengubah Aktivitas Klaim SKP ini",
      });
      expect(rpc).not.toHaveBeenCalled();
    }
  );

  it.each(["admin", "superadmin"])(
    "%s: aktivitas, turunan, dan catatannya ditulis lewat satu panggilan database",
    async (role) => {
      const { rpc } = setupChange(role, approved, rpcResult(true, 2, 1));
      expect(await changeCampaignClaimActivityAction(uuid, activityId)).toEqual({
        changed: true,
        childrenChanged: 2,
        childrenSkipped: 1,
      });
      expect(rpc.mock.calls).toEqual([
        ["change_campaign_claim_activity", { p_campaign_id: uuid, p_claim_activity_id: activityId }],
      ]);
    }
  );

  it("pilihan yang sama dilaporkan tidak berubah", async () => {
    setupChange("admin", approved, rpcResult(false));
    expect(await changeCampaignClaimActivityAction(uuid, activityId)).toEqual({
      changed: false,
      childrenChanged: 0,
      childrenSkipped: 0,
    });
  });

  it.each(["claim_submitted", "claim_verified", "ready_to_pay", "paid", "completed"])(
    "klaim sudah sampai Finance (%s): ditolak sebelum memanggil database",
    async (status) => {
      const { rpc } = setupChange("admin", { status, parent_campaign_id: null });
      expect(await changeCampaignClaimActivityAction(uuid, activityId)).toEqual({
        error: "Aktivitas Klaim tidak dapat diubah karena klaim sudah sampai Finance",
      });
      expect(rpc).not.toHaveBeenCalled();
    }
  );

  it("klaim turunan ditolak: aktivitasnya mengikuti SKP induk", async () => {
    const { rpc } = setupChange("admin", { status: "approved", parent_campaign_id: uuid });
    expect(await changeCampaignClaimActivityAction(uuid, activityId)).toEqual({
      error: "Aktivitas Klaim pada klaim turunan mengikuti SKP induknya. Ubah di SKP induk.",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("SKP tidak ada, id tidak valid, dan penolakan database", async () => {
    const missing = setupChange("admin", null);
    expect(await changeCampaignClaimActivityAction(uuid, activityId)).toEqual({
      error: "SKP tidak ditemukan",
    });
    expect(missing.rpc).not.toHaveBeenCalled();

    const bad = setupChange("admin", approved);
    expect(await changeCampaignClaimActivityAction(uuid, "")).toEqual({
      error: "Aktivitas Klaim harus dipilih",
    });
    expect(bad.rpc).not.toHaveBeenCalled();

    const message = "Aktivitas Klaim tidak termasuk pilihan kategori promosi SKP ini";
    setupChange("admin", approved, { data: null, error: { message } });
    expect(await changeCampaignClaimActivityAction(uuid, activityId)).toEqual({ error: message });
  });
});
