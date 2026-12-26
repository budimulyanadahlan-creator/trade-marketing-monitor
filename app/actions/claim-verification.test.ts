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
  sendClaimRevisionRequestedEmail: vi.fn(),
}));
vi.mock("@/lib/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications")>()),
  insertNotifications: vi.fn(),
}));
vi.mock("@/lib/claim-document-uploaders-data", () => ({
  fetchAppointedUploadersByDocType: vi.fn(),
}));
vi.mock("@/lib/claim-flow-route-data", () => ({
  fetchPusatOfficerIds: vi.fn(),
  fetchUserRecipients: vi.fn(),
}));

import { acceptClaimItemAction, requestClaimItemRevisionAction } from "./claim-verification";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { sendClaimRevisionRequestedEmail } from "@/lib/email";
import { getDistributorNotificationRecipients } from "@/lib/distributor-notification-recipients";
import { fetchAppointedUploadersByDocType } from "@/lib/claim-document-uploaders-data";
import { insertNotifications } from "@/lib/notifications";
import { fetchPusatOfficerIds, fetchUserRecipients } from "@/lib/claim-flow-route-data";
import { SPECIAL_UPLOADER_MESSAGES } from "@/lib/claim-document-uploaders";

// Fase 11: penerima email distributor ditentukan modul penerima (diuji
// tersendiri); di sini cukup dipastikan aksi memakainya dengan tahap
// "after_claim".
const DIST_RECIPIENT = { id: "dist-user-1", email: "distuser1@example.com", name: "Dist User One" };
beforeEach(() => {
  vi.mocked(getDistributorNotificationRecipients).mockResolvedValue([DIST_RECIPIENT]);
  // Default: tidak ada pengunggah khusus → tidak ada item terkunci.
  vi.mocked(fetchAppointedUploadersByDocType).mockResolvedValue(new Map());
});

// Pengunggah Khusus Fase 5: "doc-1" ditunjuk ke akun Pusat perusahaan
// distributorId → item itu terkunci di SKP perusahaan tsb. dan anaknya.
function appointUploader(distributorId = "dist-co-1", isActive = true) {
  vi.mocked(fetchAppointedUploadersByDocType).mockResolvedValue(
    new Map([
      [
        "doc-1",
        [{ id: "meriana", role: "distributor" as const, is_active: isActive, distributor_id: distributorId }],
      ],
    ])
  );
}

function makeQueryChain(data: unknown) {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data }),
  };
}

// Supports select().eq().single() reads and update().eq() writes against the
// same "claim_item_verifications" table.
function makeItemsChain(
  item: unknown,
  updateError: { message: string } | null = null
) {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn().mockReturnValue(chain);
  chain.update = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue({
    single: vi.fn().mockResolvedValue({ data: item }),
    error: updateError,
  });
  return chain;
}

type SetupOptions = {
  userId?: string | null;
  role?: string;
  isActive?: boolean;
  campaign?: {
    id: string;
    status: string;
    name?: string;
    distributor_id?: string | null;
    skp_number?: string | null;
    pre_pusat_status?: string | null;
    claim_submitted_by?: string | null;
    claim_owner_id?: string | null;
    claim_invoice_realization_id?: string | null;
    distributor?: { name?: string; parent_distributor_id: string | null } | null;
    region?: { name: string } | null;
  } | null;
  item?:
    | {
        id: string;
        campaign_id: string;
        item_type: "document" | "amount";
        document_type_id?: string | null;
        is_required?: boolean;
        claim_document_types: { name: string } | null;
      }
    | null;
  updateError?: { message: string } | null;
  distributorUsers?: { id: string; full_name: string }[];
  authUsers?: { id: string; email: string | undefined }[];
  /** Jumlah file jenis dokumen item itu di SKP (dibaca lewat klien sistem). */
  fileCount?: number;
  fileCountError?: { message: string } | null;
};

function setupMocks({
  userId = "fin-1",
  role = "finance",
  isActive = true,
  campaign = { id: "camp-1", status: "claim_submitted", name: "Promo A", distributor_id: "dist-co-1" },
  item = {
    id: "item-1",
    campaign_id: "camp-1",
    item_type: "document",
    document_type_id: "doc-1",
    claim_document_types: { name: "Invoice" },
  },
  updateError = null,
  fileCount = 0,
  fileCountError = null,
  distributorUsers = [{ id: "dist-user-1", full_name: "Dist User One" }],
  authUsers = [{ id: "dist-user-1", email: "distuser1@example.com" }],
}: SetupOptions = {}) {
  const itemsChain = makeItemsChain(item && { is_required: true, ...item }, updateError);
  const claimEventsChain = { insert: vi.fn().mockResolvedValue({ error: null }) };

  const mockClient = {
    auth: {
      getUser: vi
        .fn()
        .mockResolvedValue({ data: { user: userId ? { id: userId } : null } }),
    },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") return makeQueryChain({ role, is_active: isActive });
      if (table === "campaigns") return makeQueryChain(campaign);
      if (table === "claim_item_verifications") return itemsChain;
      if (table === "claim_events") return claimEventsChain;
      return {};
    }),
  };

  const distributorUsersChain: Record<string, unknown> = { data: distributorUsers };
  distributorUsersChain.select = vi.fn().mockReturnValue(distributorUsersChain);
  distributorUsersChain.eq = vi.fn().mockReturnValue(distributorUsersChain);

  // select(..., { count, head }).eq().eq() → { count, error }
  const filesChain: Record<string, unknown> = { count: fileCount, error: fileCountError };
  filesChain.select = vi.fn().mockReturnValue(filesChain);
  filesChain.eq = vi.fn().mockReturnValue(filesChain);

  const mockAdminClient = {
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") return distributorUsersChain;
      if (table === "campaign_files") return filesChain;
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

  return { itemsChain, claimEventsChain, mockAdminClient, filesChain };
}

describe("acceptClaimItemAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns error when user is not finance, admin, or superadmin", async () => {
    setupMocks({ role: "distributor" });
    const result = await acceptClaimItemAction("camp-1", "item-1");
    expect(result).toEqual({
      error: "Hanya Finance atau Admin yang dapat memverifikasi item klaim",
    });
  });

  it("returns error when campaign is not claim_submitted", async () => {
    setupMocks({ campaign: { id: "camp-1", status: "claim_verified" } });
    const result = await acceptClaimItemAction("camp-1", "item-1");
    expect(result).toEqual({
      error: "Item hanya dapat diverifikasi saat SKP berstatus Klaim Diajukan",
    });
  });

  it("returns error when the item doesn't belong to the given campaign", async () => {
    setupMocks({
      item: {
        id: "item-1",
        campaign_id: "camp-other",
        item_type: "document",
        claim_document_types: { name: "Invoice" },
      },
    });
    const result = await acceptClaimItemAction("camp-1", "item-1");
    expect(result).toEqual({ error: "Item verifikasi tidak ditemukan" });
  });

  it("accepts without a note", async () => {
    const { itemsChain, claimEventsChain } = setupMocks();

    const result = await acceptClaimItemAction("camp-1", "item-1");

    expect(result).toEqual({ success: true });
    expect(itemsChain.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "accepted", note: null, actor_id: "fin-1" })
    );
    expect(claimEventsChain.insert).toHaveBeenCalledWith({
      campaign_id: "camp-1",
      actor_id: "fin-1",
      action: "item_accepted",
      claim_amount: null,
      note: null,
      item_label: "Invoice",
    });
    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith("/campaigns/camp-1");
  });

  it("accepts with an optional note", async () => {
    const { itemsChain } = setupMocks();

    const result = await acceptClaimItemAction("camp-1", "item-1", "Sudah sesuai");

    expect(result).toEqual({ success: true });
    expect(itemsChain.update).toHaveBeenCalledWith(
      expect.objectContaining({ note: "Sudah sesuai" })
    );
  });

  it("labels the amount item distinctly from document items", async () => {
    const { claimEventsChain } = setupMocks({
      item: { id: "item-2", campaign_id: "camp-1", item_type: "amount", claim_document_types: null },
    });

    await acceptClaimItemAction("camp-1", "item-2");

    expect(claimEventsChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ item_label: "Nominal Klaim" })
    );
  });

  it("klaim ber-invoice: item nominal dicatat sebagai Nilai Invoice", async () => {
    const { claimEventsChain } = setupMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        distributor_id: "dist-co-1",
        claim_invoice_realization_id: "real-1",
      } as never,
      item: { id: "item-2", campaign_id: "camp-1", item_type: "amount", claim_document_types: null },
    });

    await acceptClaimItemAction("camp-1", "item-2");

    expect(claimEventsChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ item_label: "Nilai Invoice" })
    );
  });

  it("admin can accept as a fallback", async () => {
    setupMocks({ userId: "admin-1", role: "admin" });
    const result = await acceptClaimItemAction("camp-1", "item-1");
    expect(result).toEqual({ success: true });
  });

  it("returns error when db update fails", async () => {
    setupMocks({ updateError: { message: "DB constraint violation" } });
    const result = await acceptClaimItemAction("camp-1", "item-1");
    expect(result).toEqual({ error: "DB constraint violation" });
  });

  it("still succeeds even if the claim_events insert fails", async () => {
    const { claimEventsChain } = setupMocks();
    claimEventsChain.insert.mockRejectedValueOnce(new Error("db down"));
    const result = await acceptClaimItemAction("camp-1", "item-1");
    expect(result).toEqual({ success: true });
  });

  it("does not send a revision-requested email on accept", async () => {
    setupMocks();
    await acceptClaimItemAction("camp-1", "item-1");
    expect(sendClaimRevisionRequestedEmail).not.toHaveBeenCalled();
  });
});

describe("acceptClaimItemAction — item terkunci (Pengunggah Khusus Fase 5)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects Accept on a locked document item that has no file yet", async () => {
    appointUploader();
    const { itemsChain, claimEventsChain, filesChain } = setupMocks({ fileCount: 0 });

    const result = await acceptClaimItemAction("camp-1", "item-1");

    expect(result).toEqual({ error: SPECIAL_UPLOADER_MESSAGES.awaitingPusat });
    expect(itemsChain.update).not.toHaveBeenCalled();
    expect(claimEventsChain.insert).not.toHaveBeenCalled();
    expect(filesChain.eq).toHaveBeenCalledWith("campaign_id", "camp-1");
    expect(filesChain.eq).toHaveBeenCalledWith("document_type_id", "doc-1");
  });

  it("accepts a locked item once a file exists", async () => {
    appointUploader();
    const { itemsChain } = setupMocks({ fileCount: 1 });

    const result = await acceptClaimItemAction("camp-1", "item-1");

    expect(result).toEqual({ success: true });
    expect(itemsChain.update).toHaveBeenCalledWith(expect.objectContaining({ status: "accepted" }));
  });

  it("locks through the parent company: uploader of the induk, SKP of the anak perusahaan", async () => {
    appointUploader("edm");
    setupMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        distributor_id: "mms",
        distributor: { parent_distributor_id: "edm" },
      },
    });

    const result = await acceptClaimItemAction("camp-1", "item-1");
    expect(result).toEqual({ error: SPECIAL_UPLOADER_MESSAGES.awaitingPusat });
  });

  it("admin is held to the same rule", async () => {
    appointUploader();
    setupMocks({ userId: "admin-1", role: "admin" });
    const result = await acceptClaimItemAction("camp-1", "item-1");
    expect(result).toEqual({ error: SPECIAL_UPLOADER_MESSAGES.awaitingPusat });
  });

  it("item opsional terkunci boleh di-Accept tanpa file (toko terkonfirmasi non-PKP)", async () => {
    appointUploader();
    const { itemsChain } = setupMocks({
      fileCount: 0,
      item: {
        id: "item-1",
        campaign_id: "camp-1",
        item_type: "document",
        document_type_id: "doc-1",
        is_required: false,
        claim_document_types: { name: "VAT Document" },
      },
    });

    expect(await acceptClaimItemAction("camp-1", "item-1")).toEqual({ success: true });
    expect(itemsChain.update).toHaveBeenCalledWith(expect.objectContaining({ status: "accepted" }));
  });

  it("unlocked item without a file is still accepted (old rule unchanged)", async () => {
    const { filesChain } = setupMocks({ fileCount: 0 });

    const result = await acceptClaimItemAction("camp-1", "item-1");

    expect(result).toEqual({ success: true });
    expect(filesChain.select).not.toHaveBeenCalled();
  });

  it("not locked when the only appointed uploader is inactive, or belongs to another group", async () => {
    appointUploader("dist-co-1", false);
    setupMocks();
    expect(await acceptClaimItemAction("camp-1", "item-1")).toEqual({ success: true });

    appointUploader("grup-lain");
    setupMocks();
    expect(await acceptClaimItemAction("camp-1", "item-1")).toEqual({ success: true });
  });

  it("the amount item is never subject to the locked-document rule", async () => {
    appointUploader();
    setupMocks({
      item: { id: "item-2", campaign_id: "camp-1", item_type: "amount", document_type_id: null, claim_document_types: null },
    });

    expect(await acceptClaimItemAction("camp-1", "item-2")).toEqual({ success: true });
    expect(fetchAppointedUploadersByDocType).not.toHaveBeenCalled();
  });

  it("Minta Revisi stays allowed on a locked item without a file", async () => {
    appointUploader();
    const { itemsChain } = setupMocks({ fileCount: 0 });

    const result = await requestClaimItemRevisionAction("camp-1", "item-1", "Surat belum ada");

    expect(result).toEqual({ success: true });
    expect(itemsChain.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "revision_requested" })
    );
  });

  it("fails closed when the file count cannot be read", async () => {
    appointUploader();
    const { itemsChain } = setupMocks({ fileCountError: { message: "db down" } });

    const result = await acceptClaimItemAction("camp-1", "item-1");

    expect(result).toEqual({ error: "db down" });
    expect(itemsChain.update).not.toHaveBeenCalled();
  });
});

describe("requestClaimItemRevisionAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects an empty note", async () => {
    setupMocks();
    const result = await requestClaimItemRevisionAction("camp-1", "item-1", "");
    expect(result.error).toMatch(/catatan wajib/i);
  });

  it("rejects a whitespace-only note", async () => {
    setupMocks();
    const result = await requestClaimItemRevisionAction("camp-1", "item-1", "   ");
    expect(result.error).toMatch(/catatan wajib/i);
  });

  it("returns error when user is not finance, admin, or superadmin", async () => {
    setupMocks({ role: "manager" });
    const result = await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");
    expect(result).toEqual({
      error: "Hanya Finance atau Admin yang dapat memverifikasi item klaim",
    });
  });

  it("returns error when campaign is not claim_submitted", async () => {
    setupMocks({ campaign: { id: "camp-1", status: "ongoing" } });
    const result = await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");
    expect(result).toEqual({
      error: "Item hanya dapat diverifikasi saat SKP berstatus Klaim Diajukan",
    });
  });

  it("finance happy path: sets revision_requested with the required note", async () => {
    const { itemsChain, claimEventsChain } = setupMocks();

    const result = await requestClaimItemRevisionAction("camp-1", "item-1", "File buram, upload ulang");

    expect(result).toEqual({ success: true });
    expect(itemsChain.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "revision_requested",
        note: "File buram, upload ulang",
        actor_id: "fin-1",
      })
    );
    expect(claimEventsChain.insert).toHaveBeenCalledWith({
      campaign_id: "camp-1",
      actor_id: "fin-1",
      action: "item_revision_requested",
      claim_amount: null,
      note: "File buram, upload ulang",
      item_label: "Invoice",
    });
  });

  it("still succeeds even if the claim_events insert fails", async () => {
    const { claimEventsChain } = setupMocks();
    claimEventsChain.insert.mockRejectedValueOnce(new Error("db down"));
    const result = await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");
    expect(result).toEqual({ success: true });
  });

  it("notifies the campaign's distributor users by email with the item label and note", async () => {
    setupMocks();

    await requestClaimItemRevisionAction("camp-1", "item-1", "File buram, upload ulang");

    expect(sendClaimRevisionRequestedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignId: "camp-1",
        campaignName: "Promo A",
        itemLabel: "Invoice",
        note: "File buram, upload ulang",
        to: [DIST_RECIPIENT],
      })
    );
    expect(getDistributorNotificationRecipients).toHaveBeenCalledWith(
      expect.anything(),
      "camp-1",
      "after_claim",
      { specialUploaderIds: [] }
    );
  });

  it("email mentions the SKP number, company, and region", async () => {
    setupMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        distributor_id: "dist-co-1",
        skp_number: "SKP/2026/001",
        distributor: { name: "Esham Dima", parent_distributor_id: null },
        region: { name: "West & Central Java" },
      },
    });

    await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");

    expect(sendClaimRevisionRequestedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        skpNumber: "SKP/2026/001",
        distributorName: "Esham Dima",
        regionName: "West & Central Java",
      })
    );
  });

  it("labels the amount item distinctly in the notification email", async () => {
    setupMocks({
      item: { id: "item-2", campaign_id: "camp-1", item_type: "amount", claim_document_types: null },
    });

    await requestClaimItemRevisionAction("camp-1", "item-2", "Nominal tidak sesuai invoice");

    expect(sendClaimRevisionRequestedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ itemLabel: "Nominal Klaim" })
    );
  });

  it("skips notification when the campaign has no distributor", async () => {
    setupMocks({
      campaign: { id: "camp-1", status: "claim_submitted", name: "Promo A", distributor_id: null },
    });

    await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");

    expect(sendClaimRevisionRequestedEmail).not.toHaveBeenCalled();
  });

  it("menyimpan notifikasi lonceng untuk penerima yang sama dengan email revisi", async () => {
    setupMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        distributor_id: "dist-co-1",
        skp_number: "SKP/2026/001",
      },
    });

    await requestClaimItemRevisionAction("camp-1", "item-1", "File buram");

    expect(insertNotifications).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(insertNotifications).mock.calls[0][1];
    expect(arg.recipientIds).toEqual([DIST_RECIPIENT.id]);
    expect(arg.campaignId).toBe("camp-1");
    expect(arg.actorId).toBe("fin-1");
    expect(arg.type).toBe("claim_revision_requested");
    expect(arg.title).toContain("Invoice");
    expect(arg.body).toContain("SKP/2026/001");
    expect(arg.body).toContain("File buram");
  });

  it("Accept tidak membuat notifikasi", async () => {
    setupMocks();
    await acceptClaimItemAction("camp-1", "item-1");
    expect(insertNotifications).not.toHaveBeenCalled();
  });

  it("notifikasi tetap tersimpan walau email gagal", async () => {
    setupMocks();
    vi.mocked(sendClaimRevisionRequestedEmail).mockRejectedValueOnce(new Error("resend down"));
    const result = await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");
    expect(result).toEqual({ success: true });
    expect(insertNotifications).toHaveBeenCalledTimes(1);
  });

  it("revisi tetap berhasil dan email tetap terkirim walau notifikasi gagal disimpan", async () => {
    setupMocks();
    vi.mocked(insertNotifications).mockRejectedValueOnce(new Error("db down"));
    const result = await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");
    expect(result).toEqual({ success: true });
    expect(sendClaimRevisionRequestedEmail).toHaveBeenCalledTimes(1);
  });

  it("still succeeds even if the notification step fails", async () => {
    setupMocks();
    vi.mocked(sendClaimRevisionRequestedEmail).mockRejectedValueOnce(new Error("resend down"));

    const result = await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");
    expect(result).toEqual({ success: true });
  });
});

describe("requestClaimItemRevisionAction — item terkunci (Pengunggah Khusus Fase 6)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const recipientOpts = () => vi.mocked(getDistributorNotificationRecipients).mock.calls[0]?.[3];

  it("revision on a locked document item routes the email to the effective special uploaders", async () => {
    appointUploader();
    setupMocks();

    await requestClaimItemRevisionAction("camp-1", "item-1", "Tanda tangan kurang");

    expect(recipientOpts()).toEqual({ specialUploaderIds: ["meriana"] });
    expect(fetchAppointedUploadersByDocType).toHaveBeenCalledWith(expect.anything(), ["doc-1"]);
    expect(sendClaimRevisionRequestedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ itemLabel: "Invoice", note: "Tanda tangan kurang", to: [DIST_RECIPIENT] })
    );
  });

  it("locks through the parent company on an anak-perusahaan SKP", async () => {
    appointUploader("edm");
    setupMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        name: "Promo A",
        distributor_id: "mms",
        distributor: { parent_distributor_id: "edm" },
      },
    });

    await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");

    expect(recipientOpts()).toEqual({ specialUploaderIds: ["meriana"] });
  });

  it("inactive or out-of-group uploader → old recipients", async () => {
    appointUploader("dist-co-1", false);
    setupMocks();
    await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");
    expect(recipientOpts()).toEqual({ specialUploaderIds: [] });

    vi.clearAllMocks();
    appointUploader("grup-lain");
    setupMocks();
    await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");
    expect(recipientOpts()).toEqual({ specialUploaderIds: [] });
  });

  it("revision on the amount item keeps the old recipients and never looks up uploaders", async () => {
    appointUploader();
    setupMocks({
      item: { id: "item-2", campaign_id: "camp-1", item_type: "amount", document_type_id: null, claim_document_types: null },
    });

    await requestClaimItemRevisionAction("camp-1", "item-2", "Nominal tidak sesuai");

    expect(recipientOpts()).toEqual({ specialUploaderIds: [] });
    expect(fetchAppointedUploadersByDocType).not.toHaveBeenCalled();
  });

  it("revision still succeeds when the uploader lookup fails; no email goes to the wrong people", async () => {
    setupMocks();
    vi.mocked(fetchAppointedUploadersByDocType).mockRejectedValueOnce(new Error("db down"));

    const result = await requestClaimItemRevisionAction("camp-1", "item-1", "Kurang jelas");

    expect(result).toEqual({ success: true });
    expect(sendClaimRevisionRequestedEmail).not.toHaveBeenCalled();
  });
});

describe("requestClaimItemRevisionAction — klaim jalur Pusat (Alur Klaim via Pusat Fase 6)", () => {
  const PUSAT_ROUTE = {
    id: "camp-1",
    status: "claim_submitted",
    name: "Promo A",
    distributor_id: "dist-co-1",
    pre_pusat_status: "approved",
    claim_submitted_by: "handoko",
    claim_invoice_realization_id: "real-1",
  };
  const AMOUNT_ITEM = {
    id: "item-2",
    campaign_id: "camp-1",
    item_type: "amount" as const,
    document_type_id: null,
    claim_document_types: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchPusatOfficerIds).mockResolvedValue(["meriana"]);
    vi.mocked(fetchUserRecipients).mockImplementation(async (_admin, ids) =>
      ids.map((id) => ({ id, email: `${id}@example.com`, name: id }))
    );
  });

  const recipientIds = () =>
    vi.mocked(insertNotifications).mock.calls[0]?.[1].recipientIds;

  it("dokumen cabang → pemegang klaim, dengan salinan ke petugas Pusat", async () => {
    setupMocks({ campaign: PUSAT_ROUTE });

    await requestClaimItemRevisionAction("camp-1", "item-1", "Faktur buram");

    expect(recipientIds()).toEqual(["handoko", "meriana"]);
    expect(getDistributorNotificationRecipients).not.toHaveBeenCalled();
    expect(sendClaimRevisionRequestedEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: [
          { id: "handoko", email: "handoko@example.com", name: "handoko" },
          { id: "meriana", email: "meriana@example.com", name: "meriana" },
        ],
        note: "Faktur buram",
      })
    );
  });

  it("Surat Pengantar (dokumen terkunci) → petugas Pusat saja; cabang tidak menerima", async () => {
    appointUploader();
    setupMocks({ campaign: PUSAT_ROUTE });

    await requestClaimItemRevisionAction("camp-1", "item-1", "Tanda tangan kurang");

    expect(recipientIds()).toEqual(["meriana"]);
  });

  it("Nilai Invoice → petugas Pusat saja; cabang tidak menerima", async () => {
    setupMocks({ campaign: PUSAT_ROUTE, item: AMOUNT_ITEM });

    await requestClaimItemRevisionAction("camp-1", "item-2", "Nilai tidak sesuai faktur");

    expect(recipientIds()).toEqual(["meriana"]);
    expect(sendClaimRevisionRequestedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ itemLabel: "Nilai Invoice" })
    );
  });

  it("klaim turunan Nasional: dokumen cabang ke pemilik klaim turunan", async () => {
    setupMocks({ campaign: { ...PUSAT_ROUTE, claim_owner_id: "salma" } });

    await requestClaimItemRevisionAction("camp-1", "item-1", "Faktur buram");

    expect(recipientIds()).toEqual(["salma", "meriana"]);
  });

  it("klaim Klaim Diajukan lama (tanpa tanda jalur Pusat): aturan lama, nominal ke pengaju asli", async () => {
    setupMocks({
      campaign: { ...PUSAT_ROUTE, pre_pusat_status: null, claim_invoice_realization_id: null },
      item: AMOUNT_ITEM,
    });

    await requestClaimItemRevisionAction("camp-1", "item-2", "Nominal tidak sesuai");

    expect(fetchPusatOfficerIds).not.toHaveBeenCalled();
    expect(getDistributorNotificationRecipients).toHaveBeenCalledWith(
      expect.anything(),
      "camp-1",
      "after_claim",
      { specialUploaderIds: [] }
    );
    expect(recipientIds()).toEqual(["dist-user-1"]);
  });

  it("tanpa petugas Pusat efektif (penunjukan dicabut) → aturan lama", async () => {
    vi.mocked(fetchPusatOfficerIds).mockResolvedValue([]);
    setupMocks({ campaign: PUSAT_ROUTE, item: AMOUNT_ITEM });

    await requestClaimItemRevisionAction("camp-1", "item-2", "Nominal tidak sesuai");

    expect(getDistributorNotificationRecipients).toHaveBeenCalled();
    expect(recipientIds()).toEqual(["dist-user-1"]);
  });

  it("revisi tetap berhasil walau pencarian petugas Pusat gagal; tidak ada yang salah alamat", async () => {
    vi.mocked(fetchPusatOfficerIds).mockRejectedValueOnce(new Error("db down"));
    setupMocks({ campaign: PUSAT_ROUTE, item: AMOUNT_ITEM });

    const result = await requestClaimItemRevisionAction("camp-1", "item-2", "Nominal tidak sesuai");

    expect(result).toEqual({ success: true });
    expect(insertNotifications).not.toHaveBeenCalled();
    expect(sendClaimRevisionRequestedEmail).not.toHaveBeenCalled();
  });
});
