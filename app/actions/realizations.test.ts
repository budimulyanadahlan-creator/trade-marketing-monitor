import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/distributor-notification-recipients", () => ({
  getDistributorNotificationRecipients: vi.fn(),
}));
vi.mock("@/lib/email", () => ({
  sendClaimSubmittedEmail: vi.fn(),
  sendMarkedAsPaidEmail: vi.fn(),
  sendClaimApprovedEmail: vi.fn(),
}));

import {
  submitKlaimAction,
  cancelKlaimAction,
  markAsPaidAction,
  approveClaimAction,
  markReadyToPayAction,
  updateClaimAmountAction,
  addRealizationAction,
} from "./realizations";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { DISTRIBUTOR_GUARD_MESSAGES } from "@/lib/distributor-campaign-guard";
import { CLAIM_FLOW_MESSAGES } from "@/lib/claim-flow-route";
import { revalidatePath } from "next/cache";
import { sendClaimSubmittedEmail, sendMarkedAsPaidEmail, sendClaimApprovedEmail } from "@/lib/email";
import { getDistributorNotificationRecipients } from "@/lib/distributor-notification-recipients";

// Fase 11: penerima email distributor ditentukan modul penerima (diuji
// tersendiri); di sini cukup dipastikan aksi memakainya dengan tahap
// "after_claim".
const DIST_RECIPIENT = { id: "dist-user-1", email: "distuser1@example.com", name: "Dist User One" };
beforeEach(() => {
  vi.mocked(getDistributorNotificationRecipients).mockResolvedValue([DIST_RECIPIENT]);
});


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

// Supports both the select().eq().single() read and the update().eq() write
// submitKlaimAction issues against the same "campaigns" table.
function makeCampaignsChain(
  campaign: unknown,
  updateError: { message: string } | null = null
) {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn().mockReturnValue(chain);
  chain.update = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue({
    single: vi.fn().mockResolvedValue({ data: campaign }),
    error: updateError,
  });
  return chain;
}

// Serves both admin-client "users" queries submitKlaimAction's notification
// step makes: the finance-list read (select().eq().eq(), no .single()) and
// the creator-profile read (select().eq().single()).
function makeUsersAdminChain(
  financeUsers: { id: string; full_name: string }[],
  creatorProfile: { id: string; full_name: string } | null
) {
  const chain: Record<string, unknown> = { data: financeUsers };
  chain.select = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue(chain);
  chain.single = vi.fn().mockResolvedValue({ data: creatorProfile });
  return chain;
}

// Serves ensureClaimItemVerifications' admin-client reads/writes against
// "claim_item_verifications" and "claim_requirements" — empty by default
// (no pre-existing items, no document requirements) so submitKlaimAction's
// best-effort sync only ever inserts the single 'amount' item in tests.
function makeThenableAdminChain(result: unknown) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "insert", "delete", "update", "is"]) {
    chain[method] = vi.fn().mockReturnValue(chain);
  }
  chain.then = (resolve: (v: unknown) => void) => resolve(result);
  return chain;
}

type SetupOptions = {
  userId?: string | null;
  role?: string;
  isActive?: boolean;
  userDistributorId?: string | null;
  userScope?: "cabang" | "pusat" | null;
  userRegionId?: string | null;
  campaign?:
    | {
        id: string;
        status: string;
        name: string;
        created_by: string;
        distributor_id?: string | null;
        region_id?: string | null;
        claim_submitted_by?: string | null;
      }
    | null;
  updateError?: { message: string } | null;
  financeUsers?: { id: string; full_name: string }[];
  creatorProfile?: { id: string; full_name: string } | null;
  authUsers?: { id: string; email: string | undefined }[];
  /** SKP induk yang dibaca admin client saat klaim turunan diajukan. */
  parentCampaign?: { created_by: string | null } | null;
};

function setupMocks({
  userId = "dist-1",
  role = "distributor",
  isActive = true,
  userDistributorId = "dist-co-1",
  // Default pusat: semua region. Tes region memakai cabang + userRegionId.
  userScope = "pusat",
  userRegionId = null,
  campaign = {
    id: "camp-1",
    status: "ongoing",
    name: "Promo A",
    created_by: "creator-1",
    distributor_id: "dist-co-1",
  },
  updateError = null,
  financeUsers = [{ id: "fin-1", full_name: "Finance One" }],
  creatorProfile = { id: "creator-1", full_name: "Creator One" },
  authUsers = [
    { id: "fin-1", email: "fin1@example.com" },
    { id: "creator-1", email: "creator1@example.com" },
  ],
  parentCampaign = null,
}: SetupOptions = {}) {
  const campaignsChain = makeCampaignsChain(campaign, updateError);
  const claimEventsChain = { insert: vi.fn().mockResolvedValue({ error: null }) };

  const mockClient = {
    auth: {
      getUser: vi
        .fn()
        .mockResolvedValue({ data: { user: userId ? { id: userId } : null } }),
    },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users")
        return makeQueryChain({
          role,
          is_active: isActive,
          distributor_id: userDistributorId,
          distributor_scope: userScope,
          region_id: userRegionId,
        });
      if (table === "campaigns") return campaignsChain;
      if (table === "claim_events") return claimEventsChain;
      return {};
    }),
  };

  const usersAdminChain = makeUsersAdminChain(financeUsers, creatorProfile);
  const claimItemVerificationsAdminChain = makeThenableAdminChain({ data: [] });
  const claimRequirementsAdminChain = makeThenableAdminChain({ data: [] });
  const parentCampaignAdminChain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: parentCampaign }),
  };
  const mockAdminClient = {
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") return usersAdminChain;
      if (table === "claim_item_verifications") return claimItemVerificationsAdminChain;
      if (table === "claim_requirements") return claimRequirementsAdminChain;
      if (table === "campaigns") return parentCampaignAdminChain;
      return {};
    }),
    auth: {
      admin: {
        listUsers: vi.fn().mockResolvedValue({ data: { users: authUsers } }),
      },
    },
  };

  vi.mocked(createClient).mockResolvedValue(mockClient as never);
  vi.mocked(createAdminClient).mockReturnValue(mockAdminClient as never);

  return {
    campaignsChain,
    mockAdminClient,
    claimEventsChain,
    claimItemVerificationsAdminChain,
    usersAdminChain,
    parentCampaignAdminChain,
  };
}

describe("submitKlaimAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns error when user is not distributor, admin, or superadmin", async () => {
    setupMocks({ role: "manager" });
    const result = await submitKlaimAction("camp-1", 1_000_000);
    expect(result).toEqual({
      error: "Hanya distributor atau admin yang dapat mengajukan klaim",
    });
  });

  it("returns error when claim amount is zero", async () => {
    setupMocks();
    const result = await submitKlaimAction("camp-1", 0);
    expect(result.error).toMatch(/nominal/i);
  });

  it("returns error when claim amount is negative", async () => {
    setupMocks();
    const result = await submitKlaimAction("camp-1", -500);
    expect(result.error).toMatch(/nominal/i);
  });

  it("returns error when campaign is not in ongoing status", async () => {
    setupMocks({
      campaign: {
        id: "camp-1",
        status: "approved",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "dist-co-1",
      },
    });
    const result = await submitKlaimAction("camp-1", 1_000_000);
    expect(result).toEqual({
      error: "Hanya SKP berstatus Ongoing yang dapat diajukan klaimnya",
    });
  });

  it("returns error when db update fails", async () => {
    setupMocks({ updateError: { message: "DB constraint violation" } });
    const result = await submitKlaimAction("camp-1", 1_000_000);
    expect(result).toEqual({ error: "DB constraint violation" });
  });

  it("rejects a distributor from another company before touching the campaign", async () => {
    const { campaignsChain } = setupMocks({
      userDistributorId: "co-bir",
      campaign: {
        id: "camp-1",
        status: "ongoing",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "co-edm",
      },
    });
    const result = await submitKlaimAction("camp-1", 1_000_000);
    expect(result).toEqual({ error: "SKP ini bukan milik distributor Anda" });
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });

  it("rejects a distributor account with no company even on an unassigned campaign", async () => {
    setupMocks({
      userDistributorId: null,
      campaign: {
        id: "camp-1",
        status: "ongoing",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: null,
      },
    });
    const result = await submitKlaimAction("camp-1", 1_000_000);
    expect(result).toEqual({ error: "Akun Anda belum terhubung ke perusahaan distributor" });
  });

  it("rejects a mapped distributor on a campaign without a company (Fase 6)", async () => {
    setupMocks({
      campaign: {
        id: "camp-1",
        status: "ongoing",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: null,
      },
    });
    const result = await submitKlaimAction("camp-1", 1_000_000);
    expect(result).toEqual({ error: "SKP ini bukan milik distributor Anda" });
  });

  it("does not block admin on another company's campaign", async () => {
    setupMocks({
      role: "admin",
      userDistributorId: null,
      campaign: {
        id: "camp-1",
        status: "ongoing",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "co-edm",
      },
    });
    const result = await submitKlaimAction("camp-1", 1_000_000);
    expect(result).toEqual({ success: true });
  });

  it("rejects a cabang account on its own company's campaign in another region (Fase 3)", async () => {
    const { campaignsChain } = setupMocks({
      userScope: "cabang",
      userRegionId: "region-wcj",
      campaign: {
        id: "camp-1",
        status: "ongoing",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "dist-co-1",
        region_id: "region-ejb",
      },
    });
    const result = await submitKlaimAction("camp-1", 1_000_000);
    expect(result).toEqual({ error: "SKP ini di luar region akun Anda" });
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });

  it("allows a cabang account on its own company's campaign in its region (Fase 3)", async () => {
    setupMocks({
      userScope: "cabang",
      userRegionId: "region-wcj",
      campaign: {
        id: "camp-1",
        status: "ongoing",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "dist-co-1",
        region_id: "region-wcj",
      },
    });
    const result = await submitKlaimAction("camp-1", 1_000_000);
    expect(result).toEqual({ success: true });
  });

  it("creates the claim item verification rows via the admin client", async () => {
    const { claimItemVerificationsAdminChain } = setupMocks();

    const result = await submitKlaimAction("camp-1", 1_000_000);

    expect(result).toEqual({ success: true });
    expect(claimItemVerificationsAdminChain.insert).toHaveBeenCalledWith([
      { campaign_id: "camp-1", item_type: "amount", document_type_id: null, status: "pending" },
    ]);
  });

  it("distributor happy path: updates campaign, revalidates, notifies, returns success", async () => {
    const { campaignsChain, claimEventsChain } = setupMocks();

    const result = await submitKlaimAction("camp-1", 1_500_000);

    expect(result).toEqual({ success: true });

    expect(campaignsChain.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "claim_submitted",
        claim_amount: 1_500_000,
        claim_submitted_by: "dist-1",
      })
    );

    expect(claimEventsChain.insert).toHaveBeenCalledWith({
      campaign_id: "camp-1",
      actor_id: "dist-1",
      action: "submitted",
      claim_amount: 1_500_000,
    });

    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith(
      "/campaigns/camp-1"
    );
    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith("/campaigns");

    expect(sendClaimSubmittedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignId: "camp-1",
        campaignName: "Promo A",
        claimAmount: 1_500_000,
        to: expect.arrayContaining([
          { email: "fin1@example.com", name: "Finance One" },
          { email: "creator1@example.com", name: "Creator One" },
        ]),
      })
    );
  });

  it("admin can also submit a claim as a fallback", async () => {
    setupMocks({ userId: "admin-1", role: "admin" });
    const result = await submitKlaimAction("camp-1", 2_000_000);
    expect(result).toEqual({ success: true });
  });

  it("still succeeds even if the notification step fails", async () => {
    setupMocks();
    vi.mocked(sendClaimSubmittedEmail).mockRejectedValueOnce(
      new Error("resend down")
    );

    const result = await submitKlaimAction("camp-1", 1_000_000);
    expect(result).toEqual({ success: true });
  });

  it("still succeeds even if the claim_events insert fails", async () => {
    const { claimEventsChain } = setupMocks();
    claimEventsChain.insert.mockRejectedValueOnce(new Error("db down"));

    const result = await submitKlaimAction("camp-1", 1_000_000);
    expect(result).toEqual({ success: true });
  });
});

describe("cancelKlaimAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns error when user is not distributor, admin, or superadmin", async () => {
    setupMocks({ role: "manager" });
    const result = await cancelKlaimAction("camp-1");
    expect(result).toEqual({
      error: "Hanya distributor atau admin yang dapat membatalkan klaim",
    });
  });

  it("returns error when campaign is not claim_submitted", async () => {
    setupMocks({
      campaign: {
        id: "camp-1",
        status: "ongoing",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "dist-co-1",
        claim_submitted_by: "dist-1",
      },
    });
    const result = await cancelKlaimAction("camp-1");
    expect(result).toEqual({
      error: "Hanya SKP berstatus Klaim Diajukan yang dapat dibatalkan",
    });
  });

  it("returns error when db update fails", async () => {
    setupMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "dist-co-1",
        claim_submitted_by: "dist-1",
      },
      updateError: { message: "DB constraint violation" },
    });
    const result = await cancelKlaimAction("camp-1");
    expect(result).toEqual({ error: "DB constraint violation" });
  });

  it("rejects a distributor from another company before touching the campaign", async () => {
    const { campaignsChain } = setupMocks({
      userDistributorId: "co-bir",
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "co-edm",
      },
    });
    const result = await cancelKlaimAction("camp-1");
    expect(result).toEqual({ error: "SKP ini bukan milik distributor Anda" });
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });

  it("rejects a distributor account with no company", async () => {
    setupMocks({
      userDistributorId: null,
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: null,
      },
    });
    const result = await cancelKlaimAction("camp-1");
    expect(result).toEqual({ error: "Akun Anda belum terhubung ke perusahaan distributor" });
  });

  it("rejects a same-company colleague who is not the claim holder (Fase 9)", async () => {
    const { campaignsChain } = setupMocks({
      userId: "dist-2",
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "dist-co-1",
        claim_submitted_by: "dist-1",
      },
    });
    const result = await cancelKlaimAction("camp-1");
    expect(result.error).toMatch(/pemegang klaim/i);
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });

  it("menolak membatalkan klaim yang diteruskan lewat Pusat — untuk pemegang klaim maupun admin", async () => {
    const campaign = {
      id: "camp-1",
      status: "claim_submitted",
      name: "Promo A",
      created_by: "creator-1",
      distributor_id: "dist-co-1",
      claim_submitted_by: "dist-1",
      pre_pusat_status: "approved",
    };
    for (const role of ["distributor", "admin"]) {
      const { campaignsChain } = setupMocks({ role, campaign });
      const result = await cancelKlaimAction("camp-1");
      expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.cancelPusatRoute });
      expect(campaignsChain.update).not.toHaveBeenCalled();
    }
  });

  it("distributor happy path: reverts campaign to ongoing, clears claim fields, logs history", async () => {
    const { campaignsChain, claimEventsChain } = setupMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "dist-co-1",
        claim_submitted_by: "dist-1",
      },
    });

    const result = await cancelKlaimAction("camp-1");

    expect(result).toEqual({ success: true });

    expect(campaignsChain.update).toHaveBeenCalledWith({
      status: "ongoing",
      claim_amount: null,
      claim_submitted_at: null,
      claim_submitted_by: null,
    });

    expect(claimEventsChain.insert).toHaveBeenCalledWith({
      campaign_id: "camp-1",
      actor_id: "dist-1",
      action: "cancelled",
      claim_amount: null,
    });

    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith(
      "/campaigns/camp-1"
    );
    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith("/campaigns");
  });

  it("admin can also cancel a claim as a fallback", async () => {
    setupMocks({
      userId: "admin-1",
      role: "admin",
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "dist-co-1",
        claim_submitted_by: "dist-1",
      },
    });
    const result = await cancelKlaimAction("camp-1");
    expect(result).toEqual({ success: true });
  });

  it("still succeeds even if the claim_events insert fails", async () => {
    const { claimEventsChain } = setupMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "dist-co-1",
        claim_submitted_by: "dist-1",
      },
    });
    claimEventsChain.insert.mockRejectedValueOnce(new Error("db down"));

    const result = await cancelKlaimAction("camp-1");
    expect(result).toEqual({ success: true });
  });

  it("resets all claim_item_verifications rows for the campaign via the admin client", async () => {
    const { claimItemVerificationsAdminChain } = setupMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "dist-co-1",
        claim_submitted_by: "dist-1",
      },
    });

    const result = await cancelKlaimAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(claimItemVerificationsAdminChain.delete).toHaveBeenCalled();
    expect(claimItemVerificationsAdminChain.eq).toHaveBeenCalledWith("campaign_id", "camp-1");
  });

  it("still succeeds even if resetting claim_item_verifications fails", async () => {
    const { claimItemVerificationsAdminChain } = setupMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        created_by: "creator-1",
        distributor_id: "dist-co-1",
        claim_submitted_by: "dist-1",
      },
    });
    (claimItemVerificationsAdminChain.delete as ReturnType<typeof vi.fn>).mockReturnValue({
      eq: vi.fn().mockRejectedValue(new Error("db down")),
    });

    const result = await cancelKlaimAction("camp-1");
    expect(result).toEqual({ success: true });
  });
});

// -------------------------------------------------------
// approveClaimAction & markReadyToPayAction
// -------------------------------------------------------

// Serves the verification transition actions: campaigns read/update +
// best-effort claim_events insert, plus (approveClaimAction only) the
// claim_item_verifications gate read and the distributor notification's
// admin-client reads. Defaults to a fully-accepted claim so existing
// approve/ready-to-pay tests don't need to know about the gate.
function setupVerificationMocks({
  userId = "fin-1",
  role = "finance",
  isActive = true,
  campaign = {
    id: "camp-1",
    status: "claim_submitted",
    name: "Promo A",
    distributor_id: "dist-co-1",
  } as { id: string; status: string; name?: string; distributor_id?: string | null } | null,
  updateError = null as { message: string } | null,
  items = [{ status: "accepted" }] as { status: string }[],
  distributorUsers = [{ id: "dist-user-1", full_name: "Dist User One" }],
  authUsers = [{ id: "dist-user-1", email: "distuser1@example.com" }],
} = {}) {
  const campaignsChain = makeCampaignsChain(campaign, updateError);
  const claimEventsChain = { insert: vi.fn().mockResolvedValue({ error: null }) };
  const claimItemVerificationsChain: Record<string, unknown> = {};
  claimItemVerificationsChain.select = vi.fn().mockReturnValue(claimItemVerificationsChain);
  claimItemVerificationsChain.eq = vi.fn().mockReturnValue(claimItemVerificationsChain);
  claimItemVerificationsChain.then = (resolve: (v: unknown) => void) =>
    resolve({ data: items });

  const mockClient = {
    auth: {
      getUser: vi
        .fn()
        .mockResolvedValue({ data: { user: userId ? { id: userId } : null } }),
    },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") return makeQueryChain({ role, is_active: isActive });
      if (table === "campaigns") return campaignsChain;
      if (table === "claim_events") return claimEventsChain;
      if (table === "claim_item_verifications") return claimItemVerificationsChain;
      return {};
    }),
  };

  const distributorUsersChain: Record<string, unknown> = { data: distributorUsers };
  distributorUsersChain.select = vi.fn().mockReturnValue(distributorUsersChain);
  distributorUsersChain.eq = vi.fn().mockReturnValue(distributorUsersChain);

  const mockAdminClient = {
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") return distributorUsersChain;
      return {};
    }),
    auth: {
      admin: {
        listUsers: vi.fn().mockResolvedValue({ data: { users: authUsers } }),
      },
    },
  };

  vi.mocked(createClient).mockResolvedValue(mockClient as never);
  vi.mocked(createAdminClient).mockReturnValue(mockAdminClient as never);

  return { campaignsChain, claimEventsChain, claimItemVerificationsChain, mockAdminClient };
}

describe("approveClaimAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns error when user is not finance, admin, or superadmin", async () => {
    setupVerificationMocks({ role: "distributor" });
    const result = await approveClaimAction("camp-1");
    expect(result).toEqual({
      error: "Hanya Finance atau Admin yang dapat meng-approve klaim",
    });
  });

  it("returns error when campaign is not claim_submitted", async () => {
    setupVerificationMocks({
      campaign: { id: "camp-1", status: "ongoing" },
    });
    const result = await approveClaimAction("camp-1");
    expect(result).toEqual({
      error: "Hanya SKP berstatus Klaim Diajukan yang dapat di-approve",
    });
  });

  it("returns error when db update fails", async () => {
    setupVerificationMocks({ updateError: { message: "DB constraint violation" } });
    const result = await approveClaimAction("camp-1");
    expect(result).toEqual({ error: "DB constraint violation" });
  });

  it("finance happy path: sets claim_verified, records event, revalidates", async () => {
    const { campaignsChain, claimEventsChain } = setupVerificationMocks();

    const result = await approveClaimAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(campaignsChain.update).toHaveBeenCalledWith({
      status: "claim_verified",
    });
    expect(claimEventsChain.insert).toHaveBeenCalledWith({
      campaign_id: "camp-1",
      actor_id: "fin-1",
      action: "claim_verified",
      claim_amount: null,
    });
    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith("/campaigns/camp-1");
    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith("/campaigns");
  });

  it("admin can approve as a fallback", async () => {
    setupVerificationMocks({ userId: "admin-1", role: "admin" });
    const result = await approveClaimAction("camp-1");
    expect(result).toEqual({ success: true });
  });

  it("still succeeds even if the claim_events insert fails", async () => {
    const { claimEventsChain } = setupVerificationMocks();
    claimEventsChain.insert.mockRejectedValueOnce(new Error("db down"));
    const result = await approveClaimAction("camp-1");
    expect(result).toEqual({ success: true });
  });

  it("blocks approval while any item is still pending", async () => {
    const { campaignsChain } = setupVerificationMocks({
      items: [{ status: "accepted" }, { status: "pending" }],
    });
    const result = await approveClaimAction("camp-1");
    expect(result).toEqual({
      error:
        "Approve Klaim hanya dapat dilakukan setelah semua item (dokumen & nominal) berstatus Accepted",
    });
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });

  it("blocks approval while any item has a revision requested", async () => {
    const { campaignsChain } = setupVerificationMocks({
      items: [{ status: "accepted" }, { status: "revision_requested" }],
    });
    const result = await approveClaimAction("camp-1");
    expect(result.error).toMatch(/accepted/i);
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });

  it("blocks approval when no items exist yet for the claim", async () => {
    const { campaignsChain } = setupVerificationMocks({ items: [] });
    const result = await approveClaimAction("camp-1");
    expect(result.error).toMatch(/accepted/i);
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });

  it("allows approval once every item is accepted", async () => {
    const { campaignsChain } = setupVerificationMocks({
      items: [{ status: "accepted" }, { status: "accepted" }],
    });
    const result = await approveClaimAction("camp-1");
    expect(result).toEqual({ success: true });
    expect(campaignsChain.update).toHaveBeenCalledWith({ status: "claim_verified" });
  });

  it("notifies the campaign's distributor users by email", async () => {
    setupVerificationMocks();

    await approveClaimAction("camp-1");

    expect(sendClaimApprovedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignId: "camp-1",
        campaignName: "Promo A",
        to: [DIST_RECIPIENT],
      })
    );
    expect(getDistributorNotificationRecipients).toHaveBeenCalledWith(
      expect.anything(),
      "camp-1",
      "after_claim"
    );
  });

  it("skips notification when the campaign has no distributor", async () => {
    setupVerificationMocks({
      campaign: { id: "camp-1", status: "claim_submitted", name: "Promo A", distributor_id: null },
    });

    await approveClaimAction("camp-1");

    expect(sendClaimApprovedEmail).not.toHaveBeenCalled();
  });

  it("still succeeds even if the notification step fails", async () => {
    setupVerificationMocks();
    vi.mocked(sendClaimApprovedEmail).mockRejectedValueOnce(new Error("resend down"));

    const result = await approveClaimAction("camp-1");
    expect(result).toEqual({ success: true });
  });
});

describe("markReadyToPayAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns error when user is not finance, admin, or superadmin", async () => {
    setupVerificationMocks({ role: "manager" });
    const result = await markReadyToPayAction("camp-1");
    expect(result).toEqual({
      error:
        "Hanya Finance atau Admin yang dapat menandai SKP Akan Segera Dibayar",
    });
  });

  it("returns error when campaign is not claim_verified", async () => {
    setupVerificationMocks({
      campaign: { id: "camp-1", status: "claim_submitted" },
    });
    const result = await markReadyToPayAction("camp-1");
    expect(result).toEqual({
      error:
        "Hanya SKP berstatus Terverifikasi yang dapat ditandai Akan Segera Dibayar",
    });
  });

  it("finance happy path: sets ready_to_pay, records event, revalidates", async () => {
    const { campaignsChain, claimEventsChain } = setupVerificationMocks({
      campaign: { id: "camp-1", status: "claim_verified" },
    });

    const result = await markReadyToPayAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(campaignsChain.update).toHaveBeenCalledWith({
      status: "ready_to_pay",
    });
    expect(claimEventsChain.insert).toHaveBeenCalledWith({
      campaign_id: "camp-1",
      actor_id: "fin-1",
      action: "ready_to_pay",
      claim_amount: null,
    });
  });

  it("still succeeds even if the claim_events insert fails", async () => {
    const { claimEventsChain } = setupVerificationMocks({
      campaign: { id: "camp-1", status: "claim_verified" },
    });
    claimEventsChain.insert.mockRejectedValueOnce(new Error("db down"));
    const result = await markReadyToPayAction("camp-1");
    expect(result).toEqual({ success: true });
  });
});

// -------------------------------------------------------
// markAsPaidAction
// -------------------------------------------------------

type PaidCampaign = {
  id: string;
  status: string;
  name: string;
  claim_amount: number | null;
  distributor_id: string | null;
};

function setupMarkAsPaidMocks({
  userId = "fin-1",
  role = "finance",
  isActive = true,
  campaign = {
    id: "camp-1",
    status: "ready_to_pay",
    name: "Promo A",
    claim_amount: 1_500_000,
    distributor_id: "dist-co-1",
  } as PaidCampaign | null,
  updateError = null as { message: string } | null,
  distributorUsers = [{ id: "dist-user-1", full_name: "Dist User One" }],
  authUsers = [{ id: "dist-user-1", email: "distuser1@example.com" }],
}: {
  userId?: string | null;
  role?: string;
  isActive?: boolean;
  campaign?: PaidCampaign | null;
  updateError?: { message: string } | null;
  distributorUsers?: { id: string; full_name: string }[];
  authUsers?: { id: string; email: string | undefined }[];
} = {}) {
  const campaignsChain = makeCampaignsChain(campaign, updateError);

  const mockClient = {
    auth: {
      getUser: vi
        .fn()
        .mockResolvedValue({ data: { user: userId ? { id: userId } : null } }),
    },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") return makeQueryChain({ role, is_active: isActive });
      if (table === "campaigns") return campaignsChain;
      return {};
    }),
  };

  const distributorUsersChain: Record<string, unknown> = { data: distributorUsers };
  distributorUsersChain.select = vi.fn().mockReturnValue(distributorUsersChain);
  distributorUsersChain.eq = vi.fn().mockReturnValue(distributorUsersChain);

  const mockAdminClient = {
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") return distributorUsersChain;
      return {};
    }),
    auth: {
      admin: {
        listUsers: vi.fn().mockResolvedValue({ data: { users: authUsers } }),
      },
    },
  };

  vi.mocked(createClient).mockResolvedValue(mockClient as never);
  vi.mocked(createAdminClient).mockReturnValue(mockAdminClient as never);

  return { campaignsChain, mockAdminClient, distributorUsersChain };
}

describe("markAsPaidAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns error when user is not finance, admin, or superadmin", async () => {
    setupMarkAsPaidMocks({ role: "manager" });
    const result = await markAsPaidAction("camp-1");
    expect(result).toEqual({
      error: "Hanya Finance atau Admin yang dapat menandai SKP sebagai Paid",
    });
  });

  it("admin can mark a claim as paid (newly allowed role)", async () => {
    setupMarkAsPaidMocks({ userId: "admin-1", role: "admin" });
    const result = await markAsPaidAction("camp-1");
    expect(result).toEqual({ success: true });
  });

  it("finance can NOT mark paid from claim_submitted (must go through verification)", async () => {
    setupMarkAsPaidMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        claim_amount: 1_500_000,
        distributor_id: "dist-co-1",
      },
    });
    const result = await markAsPaidAction("camp-1");
    expect(result).toEqual({
      error: "Hanya SKP berstatus Akan Segera Dibayar yang dapat ditandai Paid",
    });
  });

  it("finance can NOT mark paid from claim_verified", async () => {
    setupMarkAsPaidMocks({
      campaign: {
        id: "camp-1",
        status: "claim_verified",
        name: "Promo A",
        claim_amount: 1_500_000,
        distributor_id: "dist-co-1",
      },
    });
    const result = await markAsPaidAction("camp-1");
    expect(result).toEqual({
      error: "Hanya SKP berstatus Akan Segera Dibayar yang dapat ditandai Paid",
    });
  });

  it.each(["claim_submitted", "claim_verified"])(
    "admin can still mark paid from %s (transition fallback)",
    async (status) => {
      setupMarkAsPaidMocks({
        userId: "admin-1",
        role: "admin",
        campaign: {
          id: "camp-1",
          status,
          name: "Promo A",
          claim_amount: 1_500_000,
          distributor_id: "dist-co-1",
        },
      });
      const result = await markAsPaidAction("camp-1");
      expect(result).toEqual({ success: true });
    }
  );

  it("returns error when campaign is not in a payable status (admin)", async () => {
    setupMarkAsPaidMocks({
      userId: "admin-1",
      role: "admin",
      campaign: {
        id: "camp-1",
        status: "ongoing",
        name: "Promo A",
        claim_amount: null,
        distributor_id: "dist-co-1",
      },
    });
    const result = await markAsPaidAction("camp-1");
    expect(result).toEqual({
      error:
        "Hanya SKP berstatus Klaim Diajukan, Terverifikasi, atau Akan Segera Dibayar yang dapat ditandai Paid",
    });
  });

  it("returns error when db update fails", async () => {
    setupMarkAsPaidMocks({ updateError: { message: "DB constraint violation" } });
    const result = await markAsPaidAction("camp-1");
    expect(result).toEqual({ error: "DB constraint violation" });
  });

  it("returns error when paidDate is in the future", async () => {
    setupMarkAsPaidMocks();
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const result = await markAsPaidAction("camp-1", future);
    expect(result.error).toMatch(/tanggal bayar/i);
  });

  it("happy path: defaults paid_at to now and paid_note to null when omitted", async () => {
    const { campaignsChain } = setupMarkAsPaidMocks();

    const result = await markAsPaidAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(campaignsChain.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "paid", paid_note: null })
    );
    const updateArg = (campaignsChain.update as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(typeof updateArg.paid_at).toBe("string");

    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith("/campaigns/camp-1");
    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith("/campaigns");
  });

  it("stores the provided paidDate and note", async () => {
    const { campaignsChain } = setupMarkAsPaidMocks();

    const result = await markAsPaidAction("camp-1", "2026-08-10", "Dibayar via transfer BCA");

    expect(result).toEqual({ success: true });
    expect(campaignsChain.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "paid",
        paid_at: new Date("2026-08-10").toISOString(),
        paid_note: "Dibayar via transfer BCA",
      })
    );
  });

  it("notifies the campaign's distributor users by email", async () => {
    setupMarkAsPaidMocks();

    await markAsPaidAction("camp-1");

    expect(sendMarkedAsPaidEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignId: "camp-1",
        campaignName: "Promo A",
        claimAmount: 1_500_000,
        to: [DIST_RECIPIENT],
      })
    );
    expect(getDistributorNotificationRecipients).toHaveBeenCalledWith(
      expect.anything(),
      "camp-1",
      "after_claim"
    );
  });

  it("skips notification when the campaign has no distributor", async () => {
    setupMarkAsPaidMocks({
      campaign: {
        id: "camp-1",
        status: "ready_to_pay",
        name: "Promo A",
        claim_amount: 1_500_000,
        distributor_id: null,
      },
    });

    const result = await markAsPaidAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(sendMarkedAsPaidEmail).not.toHaveBeenCalled();
  });

  it("still succeeds even if the notification step fails", async () => {
    setupMarkAsPaidMocks();
    vi.mocked(sendMarkedAsPaidEmail).mockRejectedValueOnce(new Error("resend down"));

    const result = await markAsPaidAction("camp-1");
    expect(result).toEqual({ success: true });
  });
});

// -------------------------------------------------------
// updateClaimAmountAction (Phase 3 — distributor edits the claimed
// nominal while its verification item is revision_requested)
// -------------------------------------------------------

function makeAmountItemChain(item: { id: string; status: string } | null) {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue(chain);
  chain.maybeSingle = vi.fn().mockResolvedValue({ data: item });
  return chain;
}

function setupUpdateClaimAmountMocks({
  userId = "dist-1",
  role = "distributor",
  isActive = true,
  userDistributorId = "dist-co-1" as string | null,
  campaign = { id: "camp-1", status: "claim_submitted", distributor_id: "dist-co-1", claim_submitted_by: "dist-1" } as
    | { id: string; status: string; distributor_id?: string | null; claim_submitted_by?: string | null }
    | null,
  item = { id: "item-amount-1", status: "revision_requested" } as
    | { id: string; status: string }
    | null,
  updateError = null as { message: string } | null,
} = {}) {
  const campaignsChain = makeCampaignsChain(campaign, updateError);
  const itemChain = makeAmountItemChain(item);

  const mockClient = {
    auth: {
      getUser: vi
        .fn()
        .mockResolvedValue({ data: { user: userId ? { id: userId } : null } }),
    },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users")
        return makeQueryChain({
          role,
          is_active: isActive,
          distributor_id: userDistributorId,
          distributor_scope: "pusat",
        });
      if (table === "campaigns") return campaignsChain;
      if (table === "claim_item_verifications") return itemChain;
      return {};
    }),
  };

  const claimItemVerificationsAdminChain = makeThenableAdminChain({ error: null });
  const mockAdminClient = {
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "claim_item_verifications") return claimItemVerificationsAdminChain;
      return {};
    }),
  };

  vi.mocked(createClient).mockResolvedValue(mockClient as never);
  vi.mocked(createAdminClient).mockReturnValue(mockAdminClient as never);

  return { campaignsChain, itemChain, claimItemVerificationsAdminChain };
}

describe("updateClaimAmountAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns error when user is not distributor, admin, or superadmin", async () => {
    setupUpdateClaimAmountMocks({ role: "manager" });
    const result = await updateClaimAmountAction("camp-1", 2_000_000);
    expect(result).toEqual({
      error: "Hanya distributor atau admin yang dapat mengedit nominal klaim",
    });
  });

  it("returns error when the new amount is zero or negative", async () => {
    setupUpdateClaimAmountMocks();
    const result = await updateClaimAmountAction("camp-1", 0);
    expect(result.error).toMatch(/nominal/i);
  });

  it("klaim ber-invoice: nominal tidak dapat diubah cabang (angkanya Nilai Invoice dari Pusat)", async () => {
    const { campaignsChain } = setupUpdateClaimAmountMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        distributor_id: "dist-co-1",
        claim_submitted_by: "dist-1",
        claim_invoice_realization_id: "real-1",
      } as never,
    });
    const result = await updateClaimAmountAction("camp-1", 2_000_000);
    expect(result.error).toMatch(/nilai invoice/i);
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });

  it("returns error when campaign is not claim_submitted", async () => {
    setupUpdateClaimAmountMocks({ campaign: { id: "camp-1", status: "ongoing", distributor_id: "dist-co-1" } });
    const result = await updateClaimAmountAction("camp-1", 2_000_000);
    expect(result.error).toMatch(/klaim diajukan/i);
  });

  it("rejects a distributor from another company before touching the campaign", async () => {
    const { campaignsChain } = setupUpdateClaimAmountMocks({
      userDistributorId: "co-bir",
      campaign: { id: "camp-1", status: "claim_submitted", distributor_id: "co-edm" },
    });
    const result = await updateClaimAmountAction("camp-1", 2_000_000);
    expect(result).toEqual({ error: "SKP ini bukan milik distributor Anda" });
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });

  it("rejects a distributor account with no company", async () => {
    setupUpdateClaimAmountMocks({
      userDistributorId: null,
      campaign: { id: "camp-1", status: "claim_submitted", distributor_id: null },
    });
    const result = await updateClaimAmountAction("camp-1", 2_000_000);
    expect(result).toEqual({ error: "Akun Anda belum terhubung ke perusahaan distributor" });
  });

  it("does not block admin on another company's campaign", async () => {
    setupUpdateClaimAmountMocks({
      role: "admin",
      userDistributorId: null,
      campaign: { id: "camp-1", status: "claim_submitted", distributor_id: "co-edm" },
    });
    const result = await updateClaimAmountAction("camp-1", 2_000_000);
    expect(result).toEqual({ success: true });
  });

  it("rejects a same-company colleague who is not the claim holder (Fase 9)", async () => {
    const { campaignsChain } = setupUpdateClaimAmountMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        distributor_id: "dist-co-1",
        claim_submitted_by: "dist-other",
      },
    });
    const result = await updateClaimAmountAction("camp-1", 2_000_000);
    expect(result.error).toMatch(/pemegang klaim/i);
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });

  it("returns error when the amount item is not revision_requested", async () => {
    setupUpdateClaimAmountMocks({ item: { id: "item-amount-1", status: "pending" } });
    const result = await updateClaimAmountAction("camp-1", 2_000_000);
    expect(result.error).toMatch(/revisi/i);
  });

  it("returns error when no amount item exists yet", async () => {
    setupUpdateClaimAmountMocks({ item: null });
    const result = await updateClaimAmountAction("camp-1", 2_000_000);
    expect(result.error).toMatch(/revisi/i);
  });

  it("returns error when db update fails", async () => {
    setupUpdateClaimAmountMocks({ updateError: { message: "DB constraint violation" } });
    const result = await updateClaimAmountAction("camp-1", 2_000_000);
    expect(result).toEqual({ error: "DB constraint violation" });
  });

  it("distributor happy path: updates claim_amount and resets the item to pending", async () => {
    const { campaignsChain, claimItemVerificationsAdminChain } = setupUpdateClaimAmountMocks();

    const result = await updateClaimAmountAction("camp-1", 2_500_000);

    expect(result).toEqual({ success: true });
    expect(campaignsChain.update).toHaveBeenCalledWith({ claim_amount: 2_500_000 });
    expect(claimItemVerificationsAdminChain.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "pending" })
    );
    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith("/campaigns/camp-1");
  });

  it("admin can also edit the claim amount as a fallback", async () => {
    setupUpdateClaimAmountMocks({ userId: "admin-1", role: "admin" });
    const result = await updateClaimAmountAction("camp-1", 3_000_000);
    expect(result).toEqual({ success: true });
  });

  it("still succeeds even if resetting the item fails", async () => {
    const { claimItemVerificationsAdminChain } = setupUpdateClaimAmountMocks();
    claimItemVerificationsAdminChain.then = (_resolve: unknown, reject: (e: unknown) => void) =>
      reject(new Error("db down"));

    const result = await updateClaimAmountAction("camp-1", 2_500_000);
    expect(result).toEqual({ success: true });
  });
});

// -------------------------------------------------------
// addRealizationAction — claim cycle reset (Phase 3: a new realization
// moving a paid campaign back to ongoing resets the previous cycle's
// claim_item_verifications rows)
// -------------------------------------------------------

function setupAddRealizationMocks({
  role = "admin",
  campaign = {
    id: "camp-1",
    status: "paid",
    actual_spent: 1_000_000,
    requested_budget: 5_000_000,
  } as { id: string; status: string; actual_spent: number; requested_budget: number } | null,
  insertError = null as { message: string } | null,
  updateError = null as { message: string } | null,
} = {}) {
  const campaignsChain: Record<string, unknown> = {};
  campaignsChain.select = vi.fn().mockReturnValue(campaignsChain);
  campaignsChain.update = vi.fn().mockReturnValue(campaignsChain);
  campaignsChain.eq = vi.fn().mockReturnValue({
    single: vi.fn().mockResolvedValue({ data: campaign }),
    error: updateError,
  });

  const realizationsChain = { insert: vi.fn().mockResolvedValue({ error: insertError }) };

  const mockClient = {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "admin-1" } } }) },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") return makeQueryChain({ role, is_active: true });
      if (table === "campaigns") return campaignsChain;
      if (table === "realizations") return realizationsChain;
      return {};
    }),
  };

  const claimItemVerificationsAdminChain = makeThenableAdminChain({ error: null });
  const mockAdminClient = {
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "claim_item_verifications") return claimItemVerificationsAdminChain;
      return {};
    }),
  };

  vi.mocked(createClient).mockResolvedValue(mockClient as never);
  vi.mocked(createAdminClient).mockReturnValue(mockAdminClient as never);

  return { campaignsChain, realizationsChain, claimItemVerificationsAdminChain };
}

describe("addRealizationAction — claim cycle reset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resets claim_item_verifications when a new realization moves a paid campaign back to ongoing", async () => {
    const { campaignsChain, claimItemVerificationsAdminChain } = setupAddRealizationMocks();

    const result = await addRealizationAction({
      campaignId: "11111111-1111-4111-8111-111111111111",
      invoiceNumber: "INV-001",
      amount: 500_000,
      realizationDate: "2026-01-01",
    });

    expect(result.success).toBe(true);
    expect(campaignsChain.update).toHaveBeenCalledWith({ status: "ongoing" });
    expect(claimItemVerificationsAdminChain.delete).toHaveBeenCalled();
    expect(claimItemVerificationsAdminChain.eq).toHaveBeenCalledWith(
      "campaign_id",
      "11111111-1111-4111-8111-111111111111"
    );
  });

  it("does not reset claim_item_verifications when the campaign was already ongoing", async () => {
    const { claimItemVerificationsAdminChain } = setupAddRealizationMocks({
      campaign: {
        id: "camp-1",
        status: "ongoing",
        actual_spent: 1_000_000,
        requested_budget: 5_000_000,
      },
    });

    await addRealizationAction({
      campaignId: "11111111-1111-4111-8111-111111111111",
      invoiceNumber: "INV-001",
      amount: 500_000,
      realizationDate: "2026-01-01",
    });

    expect(claimItemVerificationsAdminChain.delete).not.toHaveBeenCalled();
  });

  it("still succeeds even if resetting claim_item_verifications fails", async () => {
    const { claimItemVerificationsAdminChain } = setupAddRealizationMocks();
    claimItemVerificationsAdminChain.then = (_resolve: unknown, reject: (e: unknown) => void) =>
      reject(new Error("db down"));

    const result = await addRealizationAction({
      campaignId: "11111111-1111-4111-8111-111111111111",
      invoiceNumber: "INV-001",
      amount: 500_000,
      realizationDate: "2026-01-01",
    });

    expect(result.success).toBe(true);
  });
});

// -------------------------------------------------------
// SKP Nasional Fase 1 — induk nasional menolak realisasi dan pengajuan klaim
// -------------------------------------------------------

const NATIONAL_PARENT_ERROR =
  "SKP Nasional tidak menerima realisasi, klaim, checklist, dokumen klaim, atau tanda terima secara langsung — aktivitas klaim dilakukan di klaim turunan";

describe("SKP induk nasional — realisasi dan klaim ditolak", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("addRealizationAction menolak induk nasional tanpa mencatat realisasi, termasuk untuk admin", async () => {
    const { realizationsChain, campaignsChain } = setupAddRealizationMocks({
      role: "admin",
      campaign: {
        id: "camp-1",
        status: "approved",
        actual_spent: 0,
        requested_budget: 5_000_000,
        is_national: true,
      } as never,
    });

    const result = await addRealizationAction({
      campaignId: "11111111-1111-4111-8111-111111111111",
      invoiceNumber: "INV-001",
      amount: 500_000,
      realizationDate: "2026-01-01",
    });

    expect(result).toEqual({ error: NATIONAL_PARENT_ERROR });
    expect(realizationsChain.insert).not.toHaveBeenCalled();
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });

  it("submitKlaimAction menolak induk nasional tanpa mengubah SKP, termasuk untuk admin", async () => {
    const { campaignsChain } = setupMocks({
      role: "admin",
      campaign: {
        id: "camp-1",
        status: "ongoing",
        name: "Promo Nasional",
        created_by: "creator-1",
        distributor_id: null,
        is_national: true,
      } as never,
    });

    const result = await submitKlaimAction("camp-1", 1_000_000);

    expect(result).toEqual({ error: NATIONAL_PARENT_ERROR });
    expect(campaignsChain.update).not.toHaveBeenCalled();
  });
});

describe("klaim turunan SKP nasional — hanya pemilik yang bertindak", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const turunan = {
    id: "camp-1",
    status: "ongoing",
    name: "Promo Nasional – klaim Cabang A",
    created_by: "dist-1",
    distributor_id: "dist-co-1",
    region_id: "region-wcj",
    parent_campaign_id: "induk-1",
    claim_owner_id: "dist-1",
  };

  it("pemilik mengajukan klaim turunannya", async () => {
    const { campaignsChain } = setupMocks({
      userId: "dist-1",
      userScope: "cabang",
      userRegionId: "region-wcj",
      campaign: turunan,
    });
    expect(await submitKlaimAction("camp-1", 500000)).toEqual({ success: true });
    expect(campaignsChain.update).toHaveBeenCalled();
  });

  it("rekan seperusahaan seregion yang bukan pemilik ditolak di submit, batal, dan ubah nominal", async () => {
    const rekan = { userId: "dist-2", userScope: "cabang" as const, userRegionId: "region-wcj" };

    let mocks = setupMocks({ ...rekan, campaign: turunan });
    expect(await submitKlaimAction("camp-1", 500000)).toEqual({
      error: DISTRIBUTOR_GUARD_MESSAGES.notClaimOwner,
    });
    expect(mocks.campaignsChain.update).not.toHaveBeenCalled();

    const diajukan = { ...turunan, status: "claim_submitted", claim_submitted_by: "dist-1" };
    mocks = setupMocks({ ...rekan, campaign: diajukan });
    expect(await cancelKlaimAction("camp-1")).toEqual({
      error: DISTRIBUTOR_GUARD_MESSAGES.notClaimOwner,
    });
    expect(mocks.campaignsChain.update).not.toHaveBeenCalled();

    mocks = setupMocks({ ...rekan, campaign: diajukan });
    expect(await updateClaimAmountAction("camp-1", 400000)).toEqual({
      error: DISTRIBUTOR_GUARD_MESSAGES.notClaimOwner,
    });
    expect(mocks.campaignsChain.update).not.toHaveBeenCalled();
  });

  it("email klaim diajukan untuk turunan → Finance + pembuat SKP induk, bukan pembuat turunan (Fase 4)", async () => {
    const { usersAdminChain, parentCampaignAdminChain } = setupMocks({
      userId: "dist-1",
      userScope: "cabang",
      userRegionId: "region-wcj",
      campaign: turunan,
      parentCampaign: { created_by: "admin-induk" },
      creatorProfile: { id: "admin-induk", full_name: "Admin Induk" },
      authUsers: [
        { id: "fin-1", email: "fin1@example.com" },
        { id: "admin-induk", email: "admin-induk@example.com" },
        { id: "dist-1", email: "dist1@example.com" },
      ],
    });
    expect(await submitKlaimAction("camp-1", 500000)).toEqual({ success: true });

    expect(parentCampaignAdminChain.eq).toHaveBeenCalledWith("id", "induk-1");
    expect(usersAdminChain.eq).toHaveBeenCalledWith("id", "admin-induk");
    expect(usersAdminChain.eq).not.toHaveBeenCalledWith("id", "dist-1");
    const to = vi.mocked(sendClaimSubmittedEmail).mock.calls[0][0].to;
    expect(to).toEqual(
      expect.arrayContaining([
        { email: "fin1@example.com", name: "Finance One" },
        { email: "admin-induk@example.com", name: "Admin Induk" },
      ])
    );
    expect(to).toHaveLength(2);
  });

  it("email klaim diajukan untuk turunan yang induknya tidak terbaca → hanya Finance", async () => {
    const { usersAdminChain } = setupMocks({
      userId: "dist-1",
      userScope: "cabang",
      userRegionId: "region-wcj",
      campaign: turunan,
      parentCampaign: null,
    });
    expect(await submitKlaimAction("camp-1", 500000)).toEqual({ success: true });
    expect(usersAdminChain.single).not.toHaveBeenCalled();
    expect(vi.mocked(sendClaimSubmittedEmail).mock.calls[0][0].to).toEqual([
      { email: "fin1@example.com", name: "Finance One" },
    ]);
  });

  it("pusat perusahaan yang sama hanya melihat — tidak bertindak atas turunan akun lain", async () => {
    const mocks = setupMocks({ userId: "dist-pusat", userScope: "pusat", campaign: turunan });
    expect(await submitKlaimAction("camp-1", 500000)).toEqual({
      error: DISTRIBUTOR_GUARD_MESSAGES.childClaimViewOnly,
    });
    expect(mocks.campaignsChain.update).not.toHaveBeenCalled();
  });
});
