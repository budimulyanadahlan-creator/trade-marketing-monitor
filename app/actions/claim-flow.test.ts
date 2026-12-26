import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/email", () => ({
  sendClaimSentToPusatEmail: vi.fn(),
  sendClaimForwardedToFinanceEmail: vi.fn(),
  sendClaimReturnedToCabangEmail: vi.fn(),
  sendClaimWithdrawnFromPusatEmail: vi.fn(),
  sendClaimPulledBackToPusatEmail: vi.fn(),
}));
vi.mock("@/lib/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications")>()),
  insertNotifications: vi.fn(),
}));
vi.mock("@/lib/claim-flow-route-data", () => ({
  fetchPusatOfficerIds: vi.fn(),
  fetchMissingClaimDocuments: vi.fn(),
  fetchUserRecipients: vi.fn(),
  fetchActiveFinanceIds: vi.fn(),
  fetchClaimActivityMissing: vi.fn(),
}));

import {
  forwardToFinanceAction,
  pullBackToPusatAction,
  returnToCabangAction,
  sendToPusatAction,
  submitClaimDirectAction,
  updateClaimInvoiceAction,
  withdrawFromPusatAction,
} from "./claim-flow";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import {
  sendClaimForwardedToFinanceEmail,
  sendClaimPulledBackToPusatEmail,
  sendClaimReturnedToCabangEmail,
  sendClaimSentToPusatEmail,
  sendClaimWithdrawnFromPusatEmail,
} from "@/lib/email";
import { insertNotifications } from "@/lib/notifications";
import {
  fetchActiveFinanceIds,
  fetchClaimActivityMissing,
  fetchMissingClaimDocuments,
  fetchPusatOfficerIds,
  fetchUserRecipients,
} from "@/lib/claim-flow-route-data";
import { CLAIM_FLOW_MESSAGES, todayInJakarta } from "@/lib/claim-flow-route";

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
  claim_activity_id: "act-1",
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
    activityMissing?: boolean;
    missingDocuments?: { pusat: string[]; cabang: string[] };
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
  vi.mocked(fetchClaimActivityMissing).mockResolvedValue(opts.activityMissing ?? false);
  vi.mocked(fetchMissingClaimDocuments).mockResolvedValue(
    opts.missingDocuments ?? { pusat: [], cabang: ["Faktur Pajak"] }
  );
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

  it("daftar dokumen kurang dihitung dari Aktivitas Klaim SKP", async () => {
    setup();
    await sendToPusatAction("camp-1");
    expect(fetchMissingClaimDocuments).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "camp-1", claim_activity_id: "act-1", distributor_id: "edm" })
    );
  });

  it("kabar ke petugas Pusat hanya menyebut kekurangan cabang, bukan dokumen Pusat", async () => {
    setup({ missingDocuments: { pusat: ["VAT Document"], cabang: ["Kwitansi Outlet"] } });
    await sendToPusatAction("camp-1");
    expect(sendClaimSentToPusatEmail).toHaveBeenCalledWith(
      expect.objectContaining({ missingDocumentNames: ["Kwitansi Outlet"] })
    );
  });

  it("Aktivitas Klaim yang wajib tetapi kosong menahan Kirim, Teruskan, dan Submit", async () => {
    const error = { error: CLAIM_FLOW_MESSAGES.activityMissing };
    const invoice = { invoiceNumber: "INV-1", invoiceAmount: 1000, invoiceDate: "2026-12-01" };

    const send = setup({ activityMissing: true });
    expect(await sendToPusatAction("camp-1")).toEqual(error);
    expect(send.rpc).not.toHaveBeenCalled();

    const submit = setup({ activityMissing: true, officerIds: [] });
    expect(await submitClaimDirectAction("camp-1", invoice)).toEqual(error);
    expect(submit.rpc).not.toHaveBeenCalled();

    const forward = setup({
      activityMissing: true,
      userId: "meriana",
      campaign: { ...CAMPAIGN, status: "pusat_review" },
    });
    expect(await forwardToFinanceAction("camp-1", invoice)).toEqual(error);
    expect(forward.rpc).not.toHaveBeenCalled();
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

describe("forwardToFinanceAction", () => {
  const MERIANA = { ...CABANG, full_name: "Meriana", distributor_scope: "pusat", region_id: null };
  const AT_PUSAT = { ...CAMPAIGN, status: "pusat_review" };
  const INVOICE = { invoiceNumber: "INV-001", invoiceAmount: 1_500_000, invoiceDate: "2026-12-01" };

  function setupForward(
    opts: Parameters<typeof setup>[0] & {
      financeIds?: string[];
    } = {}
  ) {
    const result = setup({ userId: "meriana", profile: MERIANA, campaign: AT_PUSAT, ...opts });
    vi.mocked(fetchActiveFinanceIds).mockResolvedValue(opts.financeIds ?? ["rara"]);
    vi.mocked(fetchUserRecipients).mockResolvedValue([
      { id: "rara", email: "finance_admin@example.com", name: "Rara" },
    ]);
    return result;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("petugas Pusat meneruskan klaim beserta invoice lewat fungsi database", async () => {
    const { rpc } = setupForward();
    const result = await forwardToFinanceAction("camp-1", INVOICE);

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledWith("forward_claim_to_finance", {
      p_campaign_id: "camp-1",
      p_actor_id: "meriana",
      p_invoice_number: "INV-001",
      p_invoice_amount: 1_500_000,
      p_invoice_date: "2026-12-01",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns/camp-1");
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns");
  });

  it("No. Invoice dirapikan dari spasi di tepinya", async () => {
    const { rpc } = setupForward();
    await forwardToFinanceAction("camp-1", { ...INVOICE, invoiceNumber: "  INV-001  " });

    expect(rpc).toHaveBeenCalledWith(
      "forward_claim_to_finance",
      expect.objectContaining({ p_invoice_number: "INV-001" })
    );
  });

  it("semua akun Finance aktif mendapat notifikasi lonceng dan email berisi invoice", async () => {
    setupForward();
    await forwardToFinanceAction("camp-1", INVOICE);

    expect(insertNotifications).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: "claim_forwarded_to_finance",
        recipientIds: ["rara"],
        campaignId: "camp-1",
        actorId: "meriana",
        body: expect.stringContaining("INV-001"),
      })
    );
    expect(sendClaimForwardedToFinanceEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: [{ id: "rara", email: "finance_admin@example.com", name: "Rara" }],
        campaignId: "camp-1",
        forwarderName: "Meriana",
        invoiceNumber: "INV-001",
        invoiceAmount: 1_500_000,
        invoiceDate: "2026-12-01",
        missingDocumentNames: ["Faktur Pajak"],
      })
    );
    // Petugas Pusat tidak diberi tahu soal aksinya sendiri.
    expect(sendClaimSentToPusatEmail).not.toHaveBeenCalled();
  });

  it("akun Pusat lain dan cabang pengirim ditolak", async () => {
    for (const userId of ["pusat-lain", "cabang-1"]) {
      const { rpc } = setupForward({ userId });
      const result = await forwardToFinanceAction("camp-1", INVOICE);

      expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.forwardNotOfficer });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("admin boleh meneruskan atas nama Pusat", async () => {
    const { rpc } = setupForward({
      userId: "admin-1",
      profile: { ...CABANG, role: "admin", distributor_id: null, region_id: null },
    });
    const result = await forwardToFinanceAction("camp-1", INVOICE);

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledWith(
      "forward_claim_to_finance",
      expect.objectContaining({ p_actor_id: "admin-1" })
    );
  });

  it("isian invoice yang belum lengkap ditolak sebelum menyentuh database", async () => {
    const cases: [Partial<typeof INVOICE>, string][] = [
      [{ invoiceNumber: "   " }, CLAIM_FLOW_MESSAGES.invoiceNumberRequired],
      [{ invoiceAmount: 0 }, CLAIM_FLOW_MESSAGES.invoiceAmountInvalid],
      [{ invoiceDate: "" }, CLAIM_FLOW_MESSAGES.invoiceDateRequired],
      [{ invoiceDate: "2999-01-01" }, CLAIM_FLOW_MESSAGES.invoiceDateFuture],
    ];
    for (const [patch, message] of cases) {
      const { rpc } = setupForward();
      const result = await forwardToFinanceAction("camp-1", { ...INVOICE, ...patch });

      expect(result).toEqual({ error: message });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("Tanggal Invoice hari ini (WIB) diterima", async () => {
    const { rpc } = setupForward();
    const result = await forwardToFinanceAction("camp-1", {
      ...INVOICE,
      invoiceDate: todayInJakarta(),
    });

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalled();
  });

  it("dokumen Pusat wajib yang kosong menolak penerusan dan menyebut semua namanya", async () => {
    const { rpc } = setupForward({
      missingDocuments: { pusat: ["Surat Pengantar Klaim", "VAT Document"], cabang: [] },
    });
    const result = await forwardToFinanceAction("camp-1", INVOICE);

    expect(result).toEqual({
      error:
        "Surat Pengantar Klaim, VAT Document belum diunggah — unggah dulu sebelum meneruskan ke Finance",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("dokumen cabang yang kurang tidak menahan penerusan", async () => {
    setupForward({ missingDocuments: { pusat: [], cabang: ["Kwitansi Outlet"] } });
    expect(await forwardToFinanceAction("camp-1", INVOICE)).toEqual({ success: true });
  });

  it("klaim yang tidak sedang Menunggu Pusat ditolak", async () => {
    const { rpc } = setupForward({ campaign: { ...CAMPAIGN, status: "claim_submitted" } });
    const result = await forwardToFinanceAction("camp-1", INVOICE);

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.forwardStatusClosed });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("penolakan database diteruskan sebagai error, tanpa notifikasi", async () => {
    setupForward({ rpcError: { message: "Surat Pengantar Klaim belum diunggah" } });
    const result = await forwardToFinanceAction("camp-1", INVOICE);

    expect(result).toEqual({ error: "Surat Pengantar Klaim belum diunggah" });
    expect(insertNotifications).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("gagal menyimpan notifikasi atau mengirim email tidak menggagalkan penerusan", async () => {
    setupForward();
    vi.mocked(insertNotifications).mockRejectedValueOnce(new Error("db down"));
    vi.mocked(sendClaimForwardedToFinanceEmail).mockRejectedValueOnce(new Error("resend down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await forwardToFinanceAction("camp-1", INVOICE);

    expect(result).toEqual({ success: true });
    expect(sendClaimForwardedToFinanceEmail).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe("returnToCabangAction", () => {
  const MERIANA = { ...CABANG, full_name: "Meriana", distributor_scope: "pusat", region_id: null };
  const AT_PUSAT = { ...CAMPAIGN, status: "pusat_review", claim_submitted_by: "cabang-1" };
  const NOTE = "Faktur Pajak belum ada";

  function setupReturn(opts: Parameters<typeof setup>[0] = {}) {
    const result = setup({ userId: "meriana", profile: MERIANA, campaign: AT_PUSAT, ...opts });
    vi.mocked(fetchUserRecipients).mockResolvedValue([
      { id: "cabang-1", email: "handoko@example.com", name: "Handoko" },
    ]);
    return result;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("petugas Pusat mengembalikan klaim beserta catatan lewat fungsi database", async () => {
    const { rpc } = setupReturn();
    const result = await returnToCabangAction("camp-1", `  ${NOTE}  `);

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledWith("return_claim_to_cabang", {
      p_campaign_id: "camp-1",
      p_actor_id: "meriana",
      p_note: NOTE,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns/camp-1");
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns");
  });

  it("cabang pengirim mendapat notifikasi lonceng dan email berisi catatan Pusat", async () => {
    setupReturn();
    await returnToCabangAction("camp-1", NOTE);

    expect(insertNotifications).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: "claim_returned_to_cabang",
        recipientIds: ["cabang-1"],
        campaignId: "camp-1",
        actorId: "meriana",
        body: expect.stringContaining(NOTE),
      })
    );
    expect(fetchUserRecipients).toHaveBeenCalledWith(expect.anything(), ["cabang-1"]);
    expect(sendClaimReturnedToCabangEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: [{ id: "cabang-1", email: "handoko@example.com", name: "Handoko" }],
        campaignId: "camp-1",
        returnerName: "Meriana",
        note: NOTE,
      })
    );
    // Finance tidak diberi tahu soal pengembalian.
    expect(fetchActiveFinanceIds).not.toHaveBeenCalled();
  });

  it("tanpa catatan ditolak sebelum menyentuh database", async () => {
    for (const note of ["", "   "]) {
      const { rpc } = setupReturn();
      const result = await returnToCabangAction("camp-1", note);

      expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.returnNoteRequired });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("akun Pusat lain dan cabang pengirim ditolak", async () => {
    for (const userId of ["pusat-lain", "cabang-1"]) {
      const { rpc } = setupReturn({ userId });
      const result = await returnToCabangAction("camp-1", NOTE);

      expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.returnNotOfficer });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("admin boleh mengembalikan atas nama Pusat", async () => {
    const { rpc } = setupReturn({
      userId: "admin-1",
      profile: { ...CABANG, role: "admin", distributor_id: null, region_id: null },
    });
    const result = await returnToCabangAction("camp-1", NOTE);

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledWith(
      "return_claim_to_cabang",
      expect.objectContaining({ p_actor_id: "admin-1" })
    );
  });

  it("klaim yang tidak sedang Menunggu Pusat ditolak", async () => {
    const { rpc } = setupReturn({ campaign: { ...AT_PUSAT, status: "claim_submitted" } });
    const result = await returnToCabangAction("camp-1", NOTE);

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.returnStatusClosed });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("petugas Pusat yang mengembalikan kirimannya sendiri tidak diberi tahu", async () => {
    setupReturn({ campaign: { ...AT_PUSAT, claim_submitted_by: "meriana" } });
    const result = await returnToCabangAction("camp-1", NOTE);

    expect(result).toEqual({ success: true });
    expect(insertNotifications).not.toHaveBeenCalled();
    expect(sendClaimReturnedToCabangEmail).not.toHaveBeenCalled();
  });

  it("penolakan database diteruskan sebagai error, tanpa notifikasi", async () => {
    setupReturn({ rpcError: { message: "Hanya klaim berstatus Menunggu Pusat" } });
    const result = await returnToCabangAction("camp-1", NOTE);

    expect(result).toEqual({ error: "Hanya klaim berstatus Menunggu Pusat" });
    expect(insertNotifications).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("gagal menyimpan notifikasi atau mengirim email tidak menggagalkan pengembalian", async () => {
    setupReturn();
    vi.mocked(insertNotifications).mockRejectedValueOnce(new Error("db down"));
    vi.mocked(sendClaimReturnedToCabangEmail).mockRejectedValueOnce(new Error("resend down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await returnToCabangAction("camp-1", NOTE);

    expect(result).toEqual({ success: true });
    expect(sendClaimReturnedToCabangEmail).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe("withdrawFromPusatAction", () => {
  const AT_PUSAT = { ...CAMPAIGN, status: "pusat_review", claim_submitted_by: "cabang-1" };

  function setupWithdraw(opts: Parameters<typeof setup>[0] = {}) {
    return setup({ campaign: AT_PUSAT, ...opts });
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("cabang pengirim menarik klaimnya lewat fungsi database", async () => {
    const { rpc } = setupWithdraw();
    const result = await withdrawFromPusatAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledWith("withdraw_claim_from_pusat", {
      p_campaign_id: "camp-1",
      p_actor_id: "cabang-1",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns/camp-1");
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns");
  });

  it("petugas Pusat mendapat notifikasi lonceng dan email penarikan", async () => {
    setupWithdraw();
    await withdrawFromPusatAction("camp-1");

    expect(insertNotifications).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: "claim_withdrawn_from_pusat",
        recipientIds: ["meriana"],
        campaignId: "camp-1",
        actorId: "cabang-1",
        body: expect.stringContaining("Handoko"),
      })
    );
    expect(sendClaimWithdrawnFromPusatEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: [{ id: "meriana", email: "meriana@example.com", name: "Meriana" }],
        campaignId: "camp-1",
        withdrawerName: "Handoko",
      })
    );
    expect(fetchActiveFinanceIds).not.toHaveBeenCalled();
  });

  it("rekan cabang seregion yang bukan pengirim ditolak", async () => {
    const { rpc } = setupWithdraw({ userId: "rekan-1" });
    const result = await withdrawFromPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.withdrawNotSender });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("petugas Pusat yang bukan pengirim ditolak — ia memakai Kembalikan ke Cabang", async () => {
    const { rpc } = setupWithdraw({
      userId: "meriana",
      profile: { ...CABANG, distributor_scope: "pusat", region_id: null },
    });
    const result = await withdrawFromPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.withdrawNotSender });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("setelah diteruskan ke Finance cabang tidak bisa menarik lagi", async () => {
    const { rpc } = setupWithdraw({ campaign: { ...AT_PUSAT, status: "claim_submitted" } });
    const result = await withdrawFromPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.withdrawStatusClosed });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("pengirim yang pindah region ditolak", async () => {
    const { rpc } = setupWithdraw({ profile: { ...CABANG, region_id: "bdg" } });
    const result = await withdrawFromPusatAction("camp-1");

    expect(result.error).toBe("SKP ini di luar region akun Anda");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("Finance ditolak", async () => {
    const { rpc } = setupWithdraw({
      userId: "rara",
      profile: { ...CABANG, role: "finance", distributor_id: null },
    });
    const result = await withdrawFromPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.withdrawNotSender });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("admin boleh menarik klaim mana pun", async () => {
    const { rpc } = setupWithdraw({
      userId: "admin-1",
      profile: { ...CABANG, role: "admin", distributor_id: null, region_id: null },
    });
    const result = await withdrawFromPusatAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledWith(
      "withdraw_claim_from_pusat",
      expect.objectContaining({ p_actor_id: "admin-1" })
    );
  });

  it("penolakan database diteruskan sebagai error, tanpa notifikasi", async () => {
    setupWithdraw({ rpcError: { message: "Klaim hanya dapat ditarik kembali selama menunggu Pusat" } });
    const result = await withdrawFromPusatAction("camp-1");

    expect(result).toEqual({ error: "Klaim hanya dapat ditarik kembali selama menunggu Pusat" });
    expect(insertNotifications).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("gagal menyimpan notifikasi atau mengirim email tidak menggagalkan penarikan", async () => {
    setupWithdraw();
    vi.mocked(insertNotifications).mockRejectedValueOnce(new Error("db down"));
    vi.mocked(sendClaimWithdrawnFromPusatEmail).mockRejectedValueOnce(new Error("resend down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await withdrawFromPusatAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(sendClaimWithdrawnFromPusatEmail).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe("pullBackToPusatAction", () => {
  const PUSAT = { ...CABANG, full_name: "Meriana", distributor_scope: "pusat", region_id: null };
  const FORWARDED = {
    ...CAMPAIGN,
    status: "claim_submitted",
    claim_submitted_by: "cabang-1",
    pre_pusat_status: "approved",
  };

  function setupPull(opts: Parameters<typeof setup>[0] = {}) {
    const result = setup({ userId: "meriana", profile: PUSAT, campaign: FORWARDED, ...opts });
    vi.mocked(fetchActiveFinanceIds).mockResolvedValue(["rara"]);
    vi.mocked(fetchUserRecipients).mockResolvedValue([
      { id: "rara", email: "finance_admin@example.com", name: "Rara" },
    ]);
    return result;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("petugas Pusat menarik klaim yang sudah diteruskan lewat fungsi database", async () => {
    const { rpc } = setupPull();
    const result = await pullBackToPusatAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledWith("pull_claim_back_to_pusat", {
      p_campaign_id: "camp-1",
      p_actor_id: "meriana",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns/camp-1");
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns");
  });

  it("Finance mendapat notifikasi lonceng dan email penarikan", async () => {
    setupPull();
    await pullBackToPusatAction("camp-1");

    expect(insertNotifications).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: "claim_pulled_back_to_pusat",
        recipientIds: ["rara"],
        campaignId: "camp-1",
        actorId: "meriana",
        body: expect.stringContaining("Meriana"),
      })
    );
    expect(sendClaimPulledBackToPusatEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: [{ id: "rara", email: "finance_admin@example.com", name: "Rara" }],
        campaignId: "camp-1",
        pullerName: "Meriana",
      })
    );
  });

  it("cabang pengirim ditolak — setelah diteruskan hanya Pusat yang menarik", async () => {
    const { rpc } = setupPull({ userId: "cabang-1", profile: CABANG });
    const result = await pullBackToPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.pullNotOfficer });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("akun Pusat lain yang bukan petugas efektif ditolak", async () => {
    const { rpc } = setupPull({ userId: "pusat-lain" });
    const result = await pullBackToPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.pullNotOfficer });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("Finance ditolak", async () => {
    const { rpc } = setupPull({
      userId: "rara",
      profile: { ...CABANG, role: "finance", distributor_id: null },
    });
    const result = await pullBackToPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.pullNotOfficer });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("ditolak setelah Finance menyetujui klaim", async () => {
    const { rpc } = setupPull({ campaign: { ...FORWARDED, status: "claim_verified" } });
    const result = await pullBackToPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.pullAlreadyVerified });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("Klaim Diajukan yang tidak lewat Pusat ditolak", async () => {
    const { rpc } = setupPull({ campaign: { ...FORWARDED, pre_pusat_status: null } });
    const result = await pullBackToPusatAction("camp-1");

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.pullNotPusatRoute });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("admin boleh menarik atas nama Pusat", async () => {
    const { rpc } = setupPull({
      userId: "admin-1",
      profile: { ...CABANG, role: "admin", distributor_id: null, region_id: null },
    });
    const result = await pullBackToPusatAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledWith(
      "pull_claim_back_to_pusat",
      expect.objectContaining({ p_actor_id: "admin-1" })
    );
  });

  it("penolakan database diteruskan sebagai error, tanpa notifikasi", async () => {
    setupPull({ rpcError: { message: "Klaim sudah disetujui Finance — tidak dapat ditarik ke Pusat" } });
    const result = await pullBackToPusatAction("camp-1");

    expect(result).toEqual({ error: "Klaim sudah disetujui Finance — tidak dapat ditarik ke Pusat" });
    expect(insertNotifications).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("gagal menyimpan notifikasi atau mengirim email tidak menggagalkan penarikan", async () => {
    setupPull();
    vi.mocked(insertNotifications).mockRejectedValueOnce(new Error("db down"));
    vi.mocked(sendClaimPulledBackToPusatEmail).mockRejectedValueOnce(new Error("resend down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await pullBackToPusatAction("camp-1");

    expect(result).toEqual({ success: true });
    expect(sendClaimPulledBackToPusatEmail).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe("updateClaimInvoiceAction", () => {
  const PUSAT = { ...CABANG, full_name: "Meriana", distributor_scope: "pusat", region_id: null };
  const FORWARDED = {
    ...CAMPAIGN,
    status: "claim_submitted",
    claim_submitted_by: "cabang-1",
    pre_pusat_status: "approved",
    claim_invoice_realization_id: "real-1",
  };
  const SAVED = { invoice_number: "INV-1", amount: 1000000, realization_date: "2026-12-01" };
  const INPUT = { invoiceNumber: " INV-1R ", invoiceAmount: 900000, invoiceDate: "2026-12-01" };

  function adminChain(data: unknown) {
    const c: Record<string, unknown> = {};
    c.select = vi.fn().mockReturnValue(c);
    c.eq = vi.fn().mockReturnValue(c);
    c.maybeSingle = vi.fn().mockResolvedValue({ data });
    return c;
  }

  function setupEdit(
    opts: Parameters<typeof setup>[0] & {
      itemStatus?: string | null;
      saved?: Record<string, unknown> | null;
    } = {}
  ) {
    const { itemStatus = "revision_requested", saved = SAVED, ...rest } = opts;
    setup({ userId: "meriana", profile: PUSAT, campaign: FORWARDED, ...rest });
    const rpc = vi.fn().mockResolvedValue({ error: rest.rpcError ?? null });
    vi.mocked(createAdminClient).mockReturnValue({
      rpc,
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "claim_item_verifications") {
          return adminChain(itemStatus ? { status: itemStatus } : null);
        }
        if (table === "realizations") return adminChain(saved);
        return {};
      }),
    } as never);
    vi.mocked(fetchActiveFinanceIds).mockResolvedValue(["rara"]);
    return { rpc };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("petugas Pusat memperbaiki invoice lewat fungsi database; klaim tidak dipindah", async () => {
    const { rpc } = setupEdit();
    const result = await updateClaimInvoiceAction("camp-1", INPUT);

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("update_claim_invoice", {
      p_campaign_id: "camp-1",
      p_actor_id: "meriana",
      p_invoice_number: "INV-1R",
      p_invoice_amount: 900000,
      p_invoice_date: "2026-12-01",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns/camp-1");
  });

  it("Finance mendapat notifikasi lonceng berisi invoice baru", async () => {
    setupEdit();
    await updateClaimInvoiceAction("camp-1", INPUT);

    expect(insertNotifications).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: "claim_invoice_updated",
        recipientIds: ["rara"],
        campaignId: "camp-1",
        actorId: "meriana",
        body: expect.stringContaining("INV-1R"),
      })
    );
  });

  it("klaim jalur Pusat: cabang pengirim ditolak", async () => {
    const { rpc } = setupEdit({ userId: "cabang-1", profile: CABANG });
    const result = await updateClaimInvoiceAction("camp-1", INPUT);

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.invoiceEditNotOfficer });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("akun Pusat lain yang bukan petugas efektif ditolak", async () => {
    const { rpc } = setupEdit({ userId: "pusat-lain" });
    const result = await updateClaimInvoiceAction("camp-1", INPUT);

    expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.invoiceEditNotOfficer });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("admin boleh walau bukan petugas Pusat", async () => {
    const { rpc } = setupEdit({
      userId: "adm",
      profile: { ...CABANG, role: "admin", distributor_id: null },
    });
    const result = await updateClaimInvoiceAction("camp-1", INPUT);

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalled();
  });

  it("ditolak bila item Nilai Invoice tidak sedang diminta revisi", async () => {
    for (const itemStatus of ["pending", "accepted", null]) {
      const { rpc } = setupEdit({ itemStatus });
      const result = await updateClaimInvoiceAction("camp-1", INPUT);
      expect(result).toEqual({ error: CLAIM_FLOW_MESSAGES.invoiceEditNotRevision });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("ditolak pada klaim tanpa invoice dan saat masih Menunggu Pusat", async () => {
    let r = setupEdit({ campaign: { ...FORWARDED, claim_invoice_realization_id: null } });
    expect(await updateClaimInvoiceAction("camp-1", INPUT)).toEqual({
      error: CLAIM_FLOW_MESSAGES.invoiceEditNoInvoice,
    });
    expect(r.rpc).not.toHaveBeenCalled();

    r = setupEdit({ campaign: { ...FORWARDED, status: "pusat_review" } });
    expect(await updateClaimInvoiceAction("camp-1", INPUT)).toEqual({
      error: CLAIM_FLOW_MESSAGES.invoiceEditStatusClosed,
    });
    expect(r.rpc).not.toHaveBeenCalled();
  });

  it("invoice yang sama persis dan isian tidak lengkap ditolak", async () => {
    let r = setupEdit();
    expect(
      await updateClaimInvoiceAction("camp-1", {
        invoiceNumber: "INV-1",
        invoiceAmount: 1000000,
        invoiceDate: "2026-12-01",
      })
    ).toEqual({ error: CLAIM_FLOW_MESSAGES.invoiceUnchanged });
    expect(r.rpc).not.toHaveBeenCalled();

    r = setupEdit();
    expect(await updateClaimInvoiceAction("camp-1", { ...INPUT, invoiceAmount: 0 })).toEqual({
      error: CLAIM_FLOW_MESSAGES.invoiceAmountInvalid,
    });
    expect(r.rpc).not.toHaveBeenCalled();
  });

  it("penolakan database diteruskan sebagai pesan, tanpa notifikasi", async () => {
    setupEdit({ rpcError: { message: "Invoice hanya dapat diubah saat Finance meminta revisi" } });
    const result = await updateClaimInvoiceAction("camp-1", INPUT);

    expect(result).toEqual({ error: "Invoice hanya dapat diubah saat Finance meminta revisi" });
    expect(insertNotifications).not.toHaveBeenCalled();
  });

  it("invoice tetap tersimpan walau notifikasi gagal", async () => {
    setupEdit();
    vi.mocked(insertNotifications).mockRejectedValueOnce(new Error("db down"));
    const result = await updateClaimInvoiceAction("camp-1", INPUT);

    expect(result).toEqual({ success: true });
  });

  describe("jalur tanpa Pusat (Fase 7)", () => {
    const DIRECT = { ...FORWARDED, pre_pusat_status: null };

    it("pemegang klaim memperbaiki invoicenya sendiri; Finance diberi tahu", async () => {
      const { rpc } = setupEdit({
        userId: "cabang-1",
        profile: CABANG,
        campaign: DIRECT,
        officerIds: [],
      });
      const result = await updateClaimInvoiceAction("camp-1", INPUT);

      expect(result).toEqual({ success: true });
      expect(rpc).toHaveBeenCalledWith("update_claim_invoice", {
        p_campaign_id: "camp-1",
        p_actor_id: "cabang-1",
        p_invoice_number: "INV-1R",
        p_invoice_amount: 900000,
        p_invoice_date: "2026-12-01",
      });
      expect(insertNotifications).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ type: "claim_invoice_updated", recipientIds: ["rara"] })
      );
    });

    it("rekan seregion yang bukan pemegang klaim ditolak", async () => {
      const { rpc } = setupEdit({
        userId: "cabang-2",
        profile: CABANG,
        campaign: DIRECT,
        officerIds: [],
      });
      expect(await updateClaimInvoiceAction("camp-1", INPUT)).toEqual({
        error: CLAIM_FLOW_MESSAGES.invoiceEditNotHolder,
      });
      expect(rpc).not.toHaveBeenCalled();
    });

    it("pemegang klaim yang pindah region ditolak", async () => {
      const { rpc } = setupEdit({
        userId: "cabang-1",
        profile: { ...CABANG, region_id: "bdg" },
        campaign: DIRECT,
        officerIds: [],
      });
      const result = await updateClaimInvoiceAction("camp-1", INPUT);

      expect(result.error).toBeTruthy();
      expect(rpc).not.toHaveBeenCalled();
    });

    it("akun Pusat yang bukan pemegang klaim ditolak", async () => {
      const { rpc } = setupEdit({ campaign: DIRECT, officerIds: [] });
      expect(await updateClaimInvoiceAction("camp-1", INPUT)).toEqual({
        error: CLAIM_FLOW_MESSAGES.invoiceEditNotHolder,
      });
      expect(rpc).not.toHaveBeenCalled();
    });
  });
});

describe("submitClaimDirectAction", () => {
  const INPUT = { invoiceNumber: " INV-7 ", invoiceAmount: 2500000, invoiceDate: "2026-12-01" };

  function setupSubmit(opts: Parameters<typeof setup>[0] = {}) {
    const r = setup({ officerIds: [], ...opts });
    vi.mocked(fetchActiveFinanceIds).mockResolvedValue(["rara"]);
    vi.mocked(fetchUserRecipients).mockResolvedValue([
      { id: "rara", email: "rara@example.com", name: "Rara" },
    ]);
    return r;
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("cabang mengajukan SKP Disetujui langsung ke Finance lewat fungsi database", async () => {
    const { rpc } = setupSubmit();
    const result = await submitClaimDirectAction("camp-1", INPUT);

    expect(result).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("submit_claim_direct", {
      p_campaign_id: "camp-1",
      p_actor_id: "cabang-1",
      p_invoice_number: "INV-7",
      p_invoice_amount: 2500000,
      p_invoice_date: "2026-12-01",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns/camp-1");
    expect(revalidatePath).toHaveBeenCalledWith("/campaigns");
  });

  it("boleh dari Berjalan dan Dibayar, tanpa menunggu realisasi Finance", async () => {
    for (const status of ["ongoing", "paid"]) {
      const { rpc } = setupSubmit({ campaign: { ...CAMPAIGN, status } });
      expect(await submitClaimDirectAction("camp-1", INPUT)).toEqual({ success: true });
      expect(rpc).toHaveBeenCalled();
    }
  });

  it("Finance mendapat notifikasi lonceng dan email berisi invoice", async () => {
    setupSubmit();
    await submitClaimDirectAction("camp-1", INPUT);

    expect(insertNotifications).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: "claim_submitted",
        recipientIds: ["rara"],
        campaignId: "camp-1",
        actorId: "cabang-1",
        body: expect.stringContaining("INV-7"),
      })
    );
    expect(sendClaimForwardedToFinanceEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        direct: true,
        to: [{ id: "rara", email: "rara@example.com", name: "Rara" }],
        invoiceNumber: "INV-7",
        invoiceAmount: 2500000,
        forwarderName: "Handoko",
        missingDocumentNames: ["Faktur Pajak"],
      })
    );
  });

  it("ditolak tanpa isian invoice lengkap, sebelum menyentuh database", async () => {
    for (const [input, error] of [
      [{ ...INPUT, invoiceNumber: " " }, CLAIM_FLOW_MESSAGES.invoiceNumberRequired],
      [{ ...INPUT, invoiceAmount: 0 }, CLAIM_FLOW_MESSAGES.invoiceAmountInvalid],
      [{ ...INPUT, invoiceDate: "" }, CLAIM_FLOW_MESSAGES.invoiceDateRequired],
      [{ ...INPUT, invoiceDate: "2999-01-01" }, CLAIM_FLOW_MESSAGES.invoiceDateFuture],
    ] as const) {
      const { rpc } = setupSubmit();
      expect(await submitClaimDirectAction("camp-1", input)).toEqual({ error });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("perusahaan yang punya petugas Pusat ditolak — jalurnya Kirim ke Pusat", async () => {
    const { rpc } = setupSubmit({ officerIds: ["meriana"] });
    expect(await submitClaimDirectAction("camp-1", INPUT)).toEqual({
      error: CLAIM_FLOW_MESSAGES.submitHasPusatStage,
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("cabang region lain, Finance, dan SKP induk nasional ditolak", async () => {
    let r = setupSubmit({ profile: { ...CABANG, region_id: "bdg" } });
    expect((await submitClaimDirectAction("camp-1", INPUT)).error).toBeTruthy();
    expect(r.rpc).not.toHaveBeenCalled();

    r = setupSubmit({ profile: { ...CABANG, role: "finance", distributor_id: null } });
    expect(await submitClaimDirectAction("camp-1", INPUT)).toEqual({
      error: CLAIM_FLOW_MESSAGES.submitNotAllowedRole,
    });
    expect(r.rpc).not.toHaveBeenCalled();

    r = setupSubmit({
      userId: "adm",
      profile: { ...CABANG, role: "admin", distributor_id: null },
      campaign: { ...CAMPAIGN, is_national: true, distributor_id: null },
    });
    expect(await submitClaimDirectAction("camp-1", INPUT)).toEqual({
      error: CLAIM_FLOW_MESSAGES.submitNationalParent,
    });
    expect(r.rpc).not.toHaveBeenCalled();
  });

  it("status selain Disetujui / Berjalan / Dibayar ditolak", async () => {
    const { rpc } = setupSubmit({ campaign: { ...CAMPAIGN, status: "claim_submitted" } });
    expect(await submitClaimDirectAction("camp-1", INPUT)).toEqual({
      error: CLAIM_FLOW_MESSAGES.submitStatusClosed,
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("admin boleh mengajukan sebagai jalan terakhir", async () => {
    const { rpc } = setupSubmit({
      userId: "adm",
      profile: { ...CABANG, role: "admin", distributor_id: null },
    });
    expect(await submitClaimDirectAction("camp-1", INPUT)).toEqual({ success: true });
    expect(rpc).toHaveBeenCalled();
  });

  it("klaim turunan SKP nasional: hanya pemiliknya yang mengajukan", async () => {
    const CHILD = { ...CAMPAIGN, parent_campaign_id: "induk-1", claim_owner_id: "cabang-1" };
    let r = setupSubmit({ campaign: CHILD });
    expect(await submitClaimDirectAction("camp-1", INPUT)).toEqual({ success: true });
    expect(r.rpc).toHaveBeenCalled();

    r = setupSubmit({ userId: "cabang-2", campaign: CHILD });
    expect((await submitClaimDirectAction("camp-1", INPUT)).error).toBeTruthy();
    expect(r.rpc).not.toHaveBeenCalled();
  });

  it("penolakan database diteruskan sebagai error, tanpa notifikasi", async () => {
    setupSubmit({ rpcError: { message: "No. Invoice harus diisi" } });
    const result = await submitClaimDirectAction("camp-1", INPUT);

    expect(result).toEqual({ error: "No. Invoice harus diisi" });
    expect(insertNotifications).not.toHaveBeenCalled();
    expect(sendClaimForwardedToFinanceEmail).not.toHaveBeenCalled();
  });

  it("gagal menyimpan notifikasi atau mengirim email tidak menggagalkan pengajuan", async () => {
    setupSubmit();
    vi.mocked(insertNotifications).mockRejectedValueOnce(new Error("db down"));
    vi.mocked(sendClaimForwardedToFinanceEmail).mockRejectedValueOnce(new Error("smtp down"));
    const result = await submitClaimDirectAction("camp-1", INPUT);

    expect(result).toEqual({ success: true });
  });
});
