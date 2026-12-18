import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendClaimSentToPusatEmail: vi.fn() }));
vi.mock("@/lib/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications")>()),
  insertNotifications: vi.fn(),
}));
vi.mock("@/lib/claim-flow-route-data", () => ({
  fetchPusatOfficerIds: vi.fn(),
  fetchMissingClaimDocumentNames: vi.fn(),
  fetchUserRecipients: vi.fn(),
}));

import { sendToPusatAction } from "./claim-flow";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { sendClaimSentToPusatEmail } from "@/lib/email";
import { insertNotifications } from "@/lib/notifications";
import {
  fetchMissingClaimDocumentNames,
  fetchPusatOfficerIds,
  fetchUserRecipients,
} from "@/lib/claim-flow-route-data";
import { CLAIM_FLOW_MESSAGES } from "@/lib/claim-flow-route";

const CABANG = {
  role: "distributor",
  is_active: true,
  full_name: "Handoko",
  distributor_id: "edm",
  distributor_scope: "cabang",
  region_id: "jkt",
};

const CAMPAIGN = {
  id: "camp-1",
  status: "approved",
  name: "Promo Natal",
  skp_number: "0012/WWI/12/2026",
  promotion_category_id: "cat-1",
  distributor_id: "edm",
  region_id: "jkt",
  is_national: false,
  parent_campaign_id: null,
  claim_owner_id: null,
  distributor: { name: "Esham Dima Mandiri", parent_distributor_id: null },
  region: { name: "Jakarta" },
};

function chain(data: unknown) {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data }),
  };
}

function setup(
  opts: {
    userId?: string | null;
    profile?: Record<string, unknown> | null;
    campaign?: Record<string, unknown> | null;
    officerIds?: string[];
    rpcError?: { message: string } | null;
  } = {}
) {
  const {
    userId = "cabang-1",
    profile = CABANG,
    campaign = CAMPAIGN,
    officerIds = ["meriana"],
    rpcError = null,
  } = opts;

  const client = {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: userId ? { id: userId } : null } }) },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") return chain(profile);
      if (table === "campaigns") return chain(campaign);
      return {};
    }),
  };
  const rpc = vi.fn().mockResolvedValue({ error: rpcError });
  vi.mocked(createClient).mockResolvedValue(client as never);
  vi.mocked(createAdminClient).mockReturnValue({ rpc } as never);

  vi.mocked(fetchPusatOfficerIds).mockResolvedValue(officerIds);
  vi.mocked(fetchMissingClaimDocumentNames).mockResolvedValue(["Faktur Pajak"]);
  vi.mocked(fetchUserRecipients).mockResolvedValue([
    { id: "meriana", email: "meriana@example.com", name: "Meriana" },
  ]);
  return { rpc };
}

describe("sendToPusatAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("cabang yang boleh bertindak mengirim SKP Disetujui ke Pusat lewat fungsi database", async () => {
    const { rpc } = setup();
    const result = await sendToPusatAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledWith("send_claim_to_pusat", {
      p_campaign_id: "camp-1",
      p_actor_id: "cabang-1",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns/camp-1");
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns");
  });

  it("petugas Pusat mendapat notifikasi lonceng dan email berisi dokumen yang kurang", async () => {
    setup();
    await sendToPusatAction("camp-1");

    expect(insertNotifications).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: "claim_sent_to_pusat",
        recipientIds: ["meriana"],
        campaignId: "camp-1",
        actorId: "cabang-1",
        body: expect.stringContaining("Faktur Pajak"),
      })
    );
    expect(sendClaimSentToPusatEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: [{ id: "meriana", email: "meriana@example.com", name: "Meriana" }],
        campaignId: "camp-1",
        skpNumber: "0012/WWI/12/2026",
        senderName: "Handoko",
        missingDocumentNames: ["Faktur Pajak"],
      })
    );
  });

  it("hanya petugas Pusat efektif yang diberi tahu — pengirim sendiri dilewati", async () => {
    setup({ userId: "meriana", profile: { ...CABANG, distributor_scope: "pusat" } });
    await sendToPusatAction("camp-1");

    expect(insertNotifications).not.toHaveBeenCalled();
    expect(sendClaimSentToPusatEmail).not.toHaveBeenCalled();
  });

  it("perusahaan tanpa petugas Pusat efektif ditolak, fungsi database tidak dipanggil", async () => {
    const { rpc } = setup({ officerIds: [] });
    const result = await sendToPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.noPusatStage });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("status selain Disetujui/Berjalan/Dibayar ditolak", async () => {
    const { rpc } = setup({ campaign: { ...CAMPAIGN, status: "claim_submitted" } });
    const result = await sendToPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.sendStatusClosed });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("cabang di luar region SKP ditolak", async () => {
    const { rpc } = setup({ profile: { ...CABANG, region_id: "bdg" } });
    const result = await sendToPusatAction("camp-1");

    expect(result.error).toBe("SKP ini di luar region akun Anda");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("Finance ditolak", async () => {
    const { rpc } = setup({ profile: { ...CABANG, role: "finance", distributor_id: null } });
    const result = await sendToPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.notAllowedRole });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("admin boleh mengirim SKP mana pun di jalur Pusat", async () => {
    const { rpc } = setup({
      userId: "admin-1",
      profile: { ...CABANG, role: "admin", distributor_id: null, region_id: null },
    });
    const result = await sendToPusatAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalled();
  });

  it("SKP induk nasional ditolak", async () => {
    const { rpc } = setup({ campaign: { ...CAMPAIGN, is_national: true, distributor_id: null } });
    const result = await sendToPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.nationalParent });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("penolakan database diteruskan sebagai error, tanpa notifikasi", async () => {
    setup({ rpcError: { message: "Klaim ini sudah dikirim dan sedang menunggu Pusat" } });
    const result = await sendToPusatAction("camp-1");

    expect(result).toEqual({ error: "Klaim ini sudah dikirim dan sedang menunggu Pusat" });
    expect(insertNotifications).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("gagal menyimpan notifikasi atau mengirim email tidak menggagalkan pengiriman", async () => {
    setup();
    vi.mocked(insertNotifications).mockRejectedValueOnce(new Error("db down"));
    vi.mocked(sendClaimSentToPusatEmail).mockRejectedValueOnce(new Error("resend down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sendToPusatAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(sendClaimSentToPusatEmail).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("akun nonaktif ditolak", async () => {
    setup({ profile: { ...CABANG, is_active: false } });
    const result = await sendToPusatAction("camp-1");
    expect(result).toEqual({ error: "Akun tidak aktif" });
  });
});
