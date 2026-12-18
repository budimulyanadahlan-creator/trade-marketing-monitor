import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockSend } = vi.hoisted(() => ({ mockSend: vi.fn() }));

vi.mock("resend", () => ({
  Resend: vi.fn().mockImplementation(function (this: { emails: { send: typeof mockSend } }) {
    this.emails = { send: mockSend };
  }),
}));

import {
  sendSkpPendingDigestEmail,
  sendClaimSubmittedEmail,
  sendClaimRevisionRequestedEmail,
  sendClaimApprovedEmail,
  sendClaimHolderTransferredEmail,
  sendClaimSentToPusatEmail,
  sendClaimForwardedToFinanceEmail,
  sendClaimPulledBackToPusatEmail,
} from "./email";

describe("sendSkpPendingDigestEmail", () => {
  const originalEnv = process.env;

  const pendingItems = [
    {
      campaignId: "camp-1",
      campaignName: "Promo Lebaran",
      departmentName: "Sales",
      submittedAt: "2026-07-01T01:00:00.000Z",
    },
  ];

  const recipients = [
    { email: "admin1@example.com", name: "Admin One" },
    { email: "admin2@example.com", name: "Admin Two" },
  ];

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ data: { id: "email-1" }, error: null });
    process.env = {
      ...originalEnv,
      RESEND_API_KEY: "re_test_key",
      SKP_EMAIL_ENABLED: "true",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("does not send when pendingItems is empty", async () => {
    await sendSkpPendingDigestEmail({ to: recipients, pendingItems: [] });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("does not send when RESEND_API_KEY is not set", async () => {
    delete process.env.RESEND_API_KEY;
    await sendSkpPendingDigestEmail({ to: recipients, pendingItems });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("does not send when SKP_EMAIL_ENABLED is not set, even with a valid RESEND_API_KEY", async () => {
    delete process.env.SKP_EMAIL_ENABLED;
    await sendSkpPendingDigestEmail({ to: recipients, pendingItems });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("does not send when SKP_EMAIL_ENABLED is set to a non-true value", async () => {
    process.env.SKP_EMAIL_ENABLED = "false";
    await sendSkpPendingDigestEmail({ to: recipients, pendingItems });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("sends one email per recipient with correct subject", async () => {
    await sendSkpPendingDigestEmail({ to: recipients, pendingItems });

    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "admin1@example.com",
        subject: "[Pengingat SKP] 1 SKP menunggu persetujuan",
      })
    );
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "admin2@example.com",
        subject: "[Pengingat SKP] 1 SKP menunggu persetujuan",
      })
    );
  });

  it("continues sending to other recipients when one fails", async () => {
    mockSend
      .mockRejectedValueOnce(new Error("bounce"))
      .mockResolvedValueOnce({ data: { id: "email-2" }, error: null });

    await expect(
      sendSkpPendingDigestEmail({ to: recipients, pendingItems })
    ).resolves.not.toThrow();

    expect(mockSend).toHaveBeenCalledTimes(2);
  });
});

describe("sendClaimSubmittedEmail", () => {
  const originalEnv = process.env;

  const recipients = [
    { email: "finance1@example.com", name: "Finance One" },
    { email: "creator1@example.com", name: "Creator One" },
  ];

  const opts = {
    to: recipients,
    campaignName: "Promo Lebaran",
    campaignId: "camp-1",
    claimAmount: 1_500_000,
    submittedAt: "2026-08-15T01:00:00.000Z",
  };

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ data: { id: "email-1" }, error: null });
    process.env = {
      ...originalEnv,
      RESEND_API_KEY: "re_test_key",
      SKP_EMAIL_ENABLED: "true",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("does not send when SKP_EMAIL_ENABLED is not set", async () => {
    delete process.env.SKP_EMAIL_ENABLED;
    await sendClaimSubmittedEmail(opts);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("does not send when RESEND_API_KEY is not set", async () => {
    delete process.env.RESEND_API_KEY;
    await sendClaimSubmittedEmail(opts);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("sends one email per recipient with correct subject", async () => {
    await sendClaimSubmittedEmail(opts);

    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "finance1@example.com",
        subject: "[Klaim Diajukan] Promo Lebaran",
      })
    );
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "creator1@example.com",
        subject: "[Klaim Diajukan] Promo Lebaran",
      })
    );
  });

  it("includes the formatted claim amount in the email body", async () => {
    await sendClaimSubmittedEmail(opts);

    const call = mockSend.mock.calls[0][0];
    expect(call.html).toContain("Rp");
    expect(call.html).toContain("1.500.000");
  });

  it("continues sending to other recipients when one fails", async () => {
    mockSend
      .mockRejectedValueOnce(new Error("bounce"))
      .mockResolvedValueOnce({ data: { id: "email-2" }, error: null });

    await expect(sendClaimSubmittedEmail(opts)).resolves.not.toThrow();

    expect(mockSend).toHaveBeenCalledTimes(2);
  });
});

describe("sendClaimRevisionRequestedEmail", () => {
  const originalEnv = process.env;

  const recipients = [{ email: "dist1@example.com", name: "Distributor One" }];

  const opts = {
    to: recipients,
    campaignName: "Promo Lebaran",
    campaignId: "camp-1",
    itemLabel: "Invoice",
    note: "File buram, upload ulang yang lebih jelas",
  };

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ data: { id: "email-1" }, error: null });
    process.env = {
      ...originalEnv,
      RESEND_API_KEY: "re_test_key",
      CLAIM_FLOW_EMAIL_ENABLED: "true",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("tidak mengirim bila CLAIM_FLOW_EMAIL_ENABLED tidak aktif, walau SKP_EMAIL_ENABLED aktif", async () => {
    delete process.env.CLAIM_FLOW_EMAIL_ENABLED;
    process.env.SKP_EMAIL_ENABLED = "true";
    await sendClaimRevisionRequestedEmail(opts);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("mengirim bila CLAIM_FLOW_EMAIL_ENABLED aktif walau SKP_EMAIL_ENABLED mati", async () => {
    delete process.env.SKP_EMAIL_ENABLED;
    await sendClaimRevisionRequestedEmail(opts);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it("does not send when RESEND_API_KEY is not set", async () => {
    delete process.env.RESEND_API_KEY;
    await sendClaimRevisionRequestedEmail(opts);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("sends one email per recipient with correct subject", async () => {
    await sendClaimRevisionRequestedEmail(opts);

    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "dist1@example.com",
        subject: "[Revisi Klaim] Promo Lebaran",
      })
    );
  });

  it("includes the item label and finance note in the email body", async () => {
    await sendClaimRevisionRequestedEmail(opts);

    const call = mockSend.mock.calls[0][0];
    expect(call.html).toContain("Invoice");
    expect(call.html).toContain("File buram, upload ulang yang lebih jelas");
  });

  it("includes the SKP number, company, and region when given", async () => {
    await sendClaimRevisionRequestedEmail({
      ...opts,
      skpNumber: "SKP/2026/001",
      distributorName: "Mitra Monas Sejahtera",
      regionName: "East Java Bali",
    });

    const html = mockSend.mock.calls[0][0].html as string;
    expect(html).toContain("SKP/2026/001");
    expect(html).toContain("Mitra Monas Sejahtera");
    expect(html).toContain("East Java Bali");
  });

  it("omits the SKP number, company, and region rows when not given", async () => {
    await sendClaimRevisionRequestedEmail(opts);

    const html = mockSend.mock.calls[0][0].html as string;
    expect(html).not.toContain("No. SKP");
    expect(html).not.toContain("Perusahaan");
    expect(html).not.toContain("Region");
  });

  it("continues sending to other recipients when one fails", async () => {
    const twoRecipients = [
      { email: "dist1@example.com", name: "Distributor One" },
      { email: "dist2@example.com", name: "Distributor Two" },
    ];
    mockSend
      .mockRejectedValueOnce(new Error("bounce"))
      .mockResolvedValueOnce({ data: { id: "email-2" }, error: null });

    await expect(
      sendClaimRevisionRequestedEmail({ ...opts, to: twoRecipients })
    ).resolves.not.toThrow();

    expect(mockSend).toHaveBeenCalledTimes(2);
  });
});

describe("sendClaimApprovedEmail", () => {
  const originalEnv = process.env;

  const recipients = [{ email: "dist1@example.com", name: "Distributor One" }];

  const opts = {
    to: recipients,
    campaignName: "Promo Lebaran",
    campaignId: "camp-1",
  };

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ data: { id: "email-1" }, error: null });
    process.env = {
      ...originalEnv,
      RESEND_API_KEY: "re_test_key",
      SKP_EMAIL_ENABLED: "true",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("does not send when SKP_EMAIL_ENABLED is not set", async () => {
    delete process.env.SKP_EMAIL_ENABLED;
    await sendClaimApprovedEmail(opts);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("does not send when RESEND_API_KEY is not set", async () => {
    delete process.env.RESEND_API_KEY;
    await sendClaimApprovedEmail(opts);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("sends one email per recipient with correct subject and hardcopy instruction", async () => {
    await sendClaimApprovedEmail(opts);

    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "dist1@example.com",
        subject: "[Klaim Terverifikasi] Promo Lebaran",
      })
    );
    const call = mockSend.mock.calls[0][0];
    expect(call.html).toContain("hardcopy");
  });

  it("continues sending to other recipients when one fails", async () => {
    const twoRecipients = [
      { email: "dist1@example.com", name: "Distributor One" },
      { email: "dist2@example.com", name: "Distributor Two" },
    ];
    mockSend
      .mockRejectedValueOnce(new Error("bounce"))
      .mockResolvedValueOnce({ data: { id: "email-2" }, error: null });

    await expect(
      sendClaimApprovedEmail({ ...opts, to: twoRecipients })
    ).resolves.not.toThrow();

    expect(mockSend).toHaveBeenCalledTimes(2);
  });
});

describe("sendClaimHolderTransferredEmail", () => {
  const originalEnv = process.env;
  const opts = {
    to: [{ email: "budi@edm.co.id", name: "Budi", isNewHolder: true }],
    campaignId: "camp-1",
    campaignName: "Promo A",
    previousHolderName: "Ani",
    newHolderName: "Budi",
    transferredByName: "Admin Satu",
  };

  it("akun Pusat (bukan pemegang baru) mendapat teks pemberitahuan dengan nama pemegang baru", async () => {
    await sendClaimHolderTransferredEmail({
      ...opts,
      to: [
        { email: "budi@edm.co.id", name: "Budi", isNewHolder: true },
        { email: "pusat@edm.co.id", name: "Pusat EDM" },
      ],
    });
    expect(mockSend).toHaveBeenCalledTimes(2);
    const toHolder = mockSend.mock.calls[0][0];
    const toPusat = mockSend.mock.calls[1][0];
    expect(toHolder.html).toContain("kepada Anda");
    expect(toPusat.to).toBe("pusat@edm.co.id");
    expect(toPusat.html).not.toContain("kepada Anda");
    expect(toPusat.html).toContain("Pemegang Baru");
    expect(toPusat.html).toContain("Budi");
  });

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ data: { id: "email-1" }, error: null });
    process.env = { ...originalEnv, RESEND_API_KEY: "re_test_key", SKP_EMAIL_ENABLED: "true" };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("mengirim ke pemegang baru dengan nama pemegang lama dan admin pelaku", async () => {
    await sendClaimHolderTransferredEmail(opts);
    expect(mockSend).toHaveBeenCalledTimes(1);
    const sent = mockSend.mock.calls[0][0];
    expect(sent.to).toBe("budi@edm.co.id");
    expect(sent.subject).toBe("[Pemegang Klaim] Promo A");
    expect(sent.html).toContain("Ani");
    expect(sent.html).toContain("Admin Satu");
    expect(sent.html).toContain("/campaigns/camp-1");
  });

  it("tidak mengirim jika SKP_EMAIL_ENABLED tidak aktif", async () => {
    delete process.env.SKP_EMAIL_ENABLED;
    await sendClaimHolderTransferredEmail(opts);
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe("sendClaimSentToPusatEmail", () => {
  const originalEnv = process.env;

  const opts = {
    to: [{ email: "meriana@example.com", name: "Meriana" }],
    campaignName: "Promo Lebaran",
    campaignId: "camp-1",
    skpNumber: "0012/WWI/12/2026",
    distributorName: "Esham Dima Mandiri",
    regionName: "Jakarta",
    senderName: "Handoko",
    missingDocumentNames: ["Faktur Pajak", "Kwitansi"],
  };

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ data: { id: "email-1" }, error: null });
    process.env = {
      ...originalEnv,
      RESEND_API_KEY: "re_test_key",
      CLAIM_FLOW_EMAIL_ENABLED: "true",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("tidak mengirim bila CLAIM_FLOW_EMAIL_ENABLED tidak aktif, walau SKP_EMAIL_ENABLED aktif", async () => {
    delete process.env.CLAIM_FLOW_EMAIL_ENABLED;
    process.env.SKP_EMAIL_ENABLED = "true";
    await sendClaimSentToPusatEmail(opts);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("mengirim satu email per petugas Pusat dengan subjek Menunggu Pusat", async () => {
    await sendClaimSentToPusatEmail(opts);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "meriana@example.com",
        subject: "[Klaim Menunggu Pusat] Promo Lebaran",
      })
    );
  });

  it("memuat No. SKP, pengirim, dan dokumen yang belum ada", async () => {
    await sendClaimSentToPusatEmail(opts);
    const html = mockSend.mock.calls[0][0].html as string;
    expect(html).toContain("0012/WWI/12/2026");
    expect(html).toContain("Handoko");
    expect(html).toContain("Faktur Pajak, Kwitansi");
  });

  it("tanpa dokumen kurang, baris dokumen tidak ditampilkan", async () => {
    await sendClaimSentToPusatEmail({ ...opts, missingDocumentNames: [] });
    const html = mockSend.mock.calls[0][0].html as string;
    expect(html).not.toContain("Dokumen belum ada");
  });

  it("nama dari pengguna di-escape", async () => {
    await sendClaimSentToPusatEmail({ ...opts, senderName: "<b>Handoko</b>" });
    const html = mockSend.mock.calls[0][0].html as string;
    expect(html).not.toContain("<b>Handoko</b>");
    expect(html).toContain("&lt;b&gt;Handoko&lt;/b&gt;");
  });
});

describe("sendClaimForwardedToFinanceEmail", () => {
  const originalEnv = process.env;

  const opts = {
    to: [{ email: "finance_admin@example.com", name: "Rara" }],
    campaignName: "Promo Lebaran",
    campaignId: "camp-1",
    skpNumber: "0012/WWI/12/2026",
    distributorName: "Esham Dima Mandiri",
    regionName: "Jakarta",
    forwarderName: "Meriana",
    invoiceNumber: "INV-001",
    invoiceAmount: 1_500_000,
    invoiceDate: "2026-12-01",
    missingDocumentNames: ["Faktur Pajak"],
  };

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ data: { id: "email-1" }, error: null });
    process.env = {
      ...originalEnv,
      RESEND_API_KEY: "re_test_key",
      CLAIM_FLOW_EMAIL_ENABLED: "true",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("tidak mengirim bila CLAIM_FLOW_EMAIL_ENABLED tidak aktif, walau SKP_EMAIL_ENABLED aktif", async () => {
    delete process.env.CLAIM_FLOW_EMAIL_ENABLED;
    process.env.SKP_EMAIL_ENABLED = "true";
    await sendClaimForwardedToFinanceEmail(opts);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("mengirim ke Finance walau SKP_EMAIL_ENABLED mati", async () => {
    delete process.env.SKP_EMAIL_ENABLED;
    await sendClaimForwardedToFinanceEmail(opts);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "finance_admin@example.com",
        subject: "[Klaim Diajukan] Promo Lebaran",
      })
    );
  });

  it("memuat No., Nilai, dan Tanggal Invoice, penerus, serta dokumen yang belum ada", async () => {
    await sendClaimForwardedToFinanceEmail(opts);
    const html = mockSend.mock.calls[0][0].html as string;
    expect(html).toContain("INV-001");
    expect(html).toContain("1.500.000");
    expect(html).toContain("1 Desember 2026");
    expect(html).toContain("Meriana");
    expect(html).toContain("Faktur Pajak");
  });

  it("No. Invoice dari pengguna di-escape", async () => {
    await sendClaimForwardedToFinanceEmail({ ...opts, invoiceNumber: "<i>INV</i>" });
    const html = mockSend.mock.calls[0][0].html as string;
    expect(html).not.toContain("<i>INV</i>");
    expect(html).toContain("&lt;i&gt;INV&lt;/i&gt;");
  });
});

describe("sendClaimPulledBackToPusatEmail", () => {
  const originalEnv = process.env;

  const opts = {
    to: [{ email: "finance_admin@example.com", name: "Rara" }],
    campaignName: "Promo Lebaran",
    campaignId: "camp-1",
    skpNumber: "0012/WWI/12/2026",
    distributorName: "Esham Dima Mandiri",
    regionName: "Jakarta",
    pullerName: "Meriana",
  };

  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ data: { id: "email-1" }, error: null });
    process.env = {
      ...originalEnv,
      RESEND_API_KEY: "re_test_key",
      CLAIM_FLOW_EMAIL_ENABLED: "true",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("tidak mengirim bila CLAIM_FLOW_EMAIL_ENABLED tidak aktif, walau SKP_EMAIL_ENABLED aktif", async () => {
    delete process.env.CLAIM_FLOW_EMAIL_ENABLED;
    process.env.SKP_EMAIL_ENABLED = "true";
    await sendClaimPulledBackToPusatEmail(opts);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("mengirim ke Finance dengan No. SKP dan nama penariknya", async () => {
    delete process.env.SKP_EMAIL_ENABLED;
    await sendClaimPulledBackToPusatEmail(opts);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "finance_admin@example.com",
        subject: "[Klaim Ditarik ke Pusat] Promo Lebaran",
      })
    );
    const html = mockSend.mock.calls[0][0].html as string;
    expect(html).toContain("0012/WWI/12/2026");
    expect(html).toContain("Meriana");
  });
});
