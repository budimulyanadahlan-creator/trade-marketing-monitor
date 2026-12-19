import { describe, it, expect, vi } from "vitest";
import {
  buildClaimApprovedNotification,
  buildClaimForwardedToFinanceNotification,
  buildClaimPaidNotification,
  buildClaimInvoiceUpdatedNotification,
  buildClaimPulledBackToPusatNotification,
  buildClaimRevisionNotification,
  buildClaimSentToPusatNotification,
  insertNotifications,
} from "./notifications";

describe("buildClaimRevisionNotification", () => {
  it("memuat No. SKP, nama item, dan catatan Finance", () => {
    const n = buildClaimRevisionNotification({
      skpNumber: "0012/WWI/12/2026",
      campaignName: "Promo Natal",
      itemLabel: "Faktur Pajak",
      note: "File buram, unggah ulang",
    });
    expect(n.type).toBe("claim_revision_requested");
    expect(n.title).toContain("Faktur Pajak");
    expect(n.body).toContain("0012/WWI/12/2026");
    expect(n.body).toContain("Promo Natal");
    expect(n.body).toContain("File buram, unggah ulang");
  });

  it("tanpa No. SKP tetap menyebut nama SKP", () => {
    const n = buildClaimRevisionNotification({
      skpNumber: null,
      campaignName: "Promo Natal",
      itemLabel: "Nominal Klaim",
      note: "Tidak sesuai",
    });
    expect(n.body.startsWith("Promo Natal")).toBe(true);
    expect(n.body).not.toContain("null");
  });
});

function makeAdmin(error: { message: string } | null = null) {
  const insert = vi.fn().mockResolvedValue({ error });
  const from = vi.fn().mockReturnValue({ insert });
  return { admin: { from } as never, from, insert };
}

describe("insertNotifications", () => {
  const content = { type: "claim_revision_requested", title: "T", body: "B" };

  it("menyimpan satu baris per penerima tanpa duplikat", async () => {
    const { admin, from, insert } = makeAdmin();
    await insertNotifications(admin, {
      recipientIds: ["u1", "u2", "u1"],
      campaignId: "camp-1",
      actorId: "fin-1",
      ...content,
    });
    expect(from).toHaveBeenCalledWith("notifications");
    expect(insert).toHaveBeenCalledWith([
      { user_id: "u1", campaign_id: "camp-1", actor_id: "fin-1", type: "claim_revision_requested", title: "T", body: "B" },
      { user_id: "u2", campaign_id: "camp-1", actor_id: "fin-1", type: "claim_revision_requested", title: "T", body: "B" },
    ]);
  });

  it("tidak menulis apa pun bila penerima kosong", async () => {
    const { admin, from } = makeAdmin();
    await insertNotifications(admin, { recipientIds: [], campaignId: "c", actorId: null, ...content });
    expect(from).not.toHaveBeenCalled();
  });

  it("melempar error database agar pemanggil bisa mencatatnya", async () => {
    const { admin } = makeAdmin({ message: "boom" });
    await expect(
      insertNotifications(admin, { recipientIds: ["u1"], campaignId: "c", actorId: null, ...content })
    ).rejects.toThrow("boom");
  });
});

describe("buildClaimSentToPusatNotification", () => {
  it("memuat No. SKP, nama SKP, dan pengirim", () => {
    const n = buildClaimSentToPusatNotification({
      skpNumber: "0012/WWI/12/2026",
      campaignName: "Promo Natal",
      senderName: "Handoko",
      missingDocumentNames: [],
    });
    expect(n.type).toBe("claim_sent_to_pusat");
    expect(n.title).toBe("Klaim menunggu Pusat");
    expect(n.body).toContain("0012/WWI/12/2026");
    expect(n.body).toContain("Promo Natal");
    expect(n.body).toContain("Handoko");
    expect(n.body).not.toContain("belum ada");
  });

  it("menyebut dokumen wajib yang belum ada", () => {
    const n = buildClaimSentToPusatNotification({
      skpNumber: null,
      campaignName: "Promo Natal",
      senderName: null,
      missingDocumentNames: ["Faktur Pajak", "Kwitansi"],
    });
    expect(n.body.startsWith("Promo Natal")).toBe(true);
    expect(n.body).toContain("2 dokumen wajib belum ada: Faktur Pajak, Kwitansi");
    expect(n.body).not.toContain("null");
  });
});

describe("buildClaimForwardedToFinanceNotification", () => {
  it("memuat No. SKP, penerus, No. Invoice, dan Nilai Invoice", () => {
    const n = buildClaimForwardedToFinanceNotification({
      skpNumber: "0012/WWI/12/2026",
      campaignName: "Promo Natal",
      forwarderName: "Meriana",
      invoiceNumber: "INV-001",
      invoiceAmount: 1_500_000,
    });
    expect(n.type).toBe("claim_forwarded_to_finance");
    expect(n.body).toContain("0012/WWI/12/2026");
    expect(n.body).toContain("Promo Natal");
    expect(n.body).toContain("Meriana");
    expect(n.body).toContain("INV-001");
    expect(n.body).toContain("Rp 1.500.000");
  });

  it("tanpa No. SKP dan nama penerus tetap terbaca", () => {
    const n = buildClaimForwardedToFinanceNotification({
      skpNumber: null,
      campaignName: "Promo Natal",
      forwarderName: null,
      invoiceNumber: "INV-001",
      invoiceAmount: 1_500_000,
    });
    expect(n.body.startsWith("Promo Natal")).toBe(true);
    expect(n.body).not.toContain("null");
    expect(n.body).not.toContain("Diteruskan oleh");
  });
});

describe("buildClaimPulledBackToPusatNotification", () => {
  it("memuat No. SKP, nama campaign, dan penariknya", () => {
    const n = buildClaimPulledBackToPusatNotification({
      skpNumber: "0012/WWI/12/2026",
      campaignName: "Promo Natal",
      pullerName: "Meriana",
    });
    expect(n.type).toBe("claim_pulled_back_to_pusat");
    expect(n.title).toBe("Klaim ditarik ke Pusat");
    expect(n.body).toContain("0012/WWI/12/2026");
    expect(n.body).toContain("Promo Natal");
    expect(n.body).toContain("oleh Meriana");
  });

  it("tanpa No. SKP dan nama penarik tetap terbaca", () => {
    const n = buildClaimPulledBackToPusatNotification({
      skpNumber: null,
      campaignName: "Promo Natal",
      pullerName: null,
    });
    expect(n.body.startsWith("Promo Natal")).toBe(true);
    expect(n.body).not.toContain("null");
    expect(n.body).not.toContain("oleh");
  });
});

describe("buildClaimInvoiceUpdatedNotification", () => {
  it("menyebut SKP, pelaku, No. Invoice, dan nilai baru", () => {
    const n = buildClaimInvoiceUpdatedNotification({
      skpNumber: "0012/WWI/12/2026",
      campaignName: "Promo Natal",
      updaterName: "Meriana",
      invoiceNumber: "INV-2",
      invoiceAmount: 900000,
    });
    expect(n.type).toBe("claim_invoice_updated");
    expect(n.title).toBe("Invoice klaim diperbaiki");
    expect(n.body).toContain("0012/WWI/12/2026 — Promo Natal");
    expect(n.body).toContain("Meriana");
    expect(n.body).toContain("INV-2");
    expect(n.body).toContain("Rp 900.000");
  });

  it("tanpa No. SKP dan nama pelaku tetap terbaca", () => {
    const n = buildClaimInvoiceUpdatedNotification({
      skpNumber: null,
      campaignName: "Promo Natal",
      updaterName: null,
      invoiceNumber: "INV-2",
      invoiceAmount: 900000,
    });
    expect(n.body.startsWith("Promo Natal. Diperbaiki:")).toBe(true);
  });
});

describe("buildClaimApprovedNotification (Fase 9)", () => {
  it("menyebut No. SKP dan meminta hardcopy dikirim", () => {
    const n = buildClaimApprovedNotification({
      skpNumber: "0012/WWI/12/2026",
      campaignName: "Promo Natal",
    });
    expect(n.type).toBe("claim_verified");
    expect(n.title).toBe("Klaim disetujui Finance");
    expect(n.body).toContain("0012/WWI/12/2026 — Promo Natal.");
    expect(n.body).toContain("hardcopy");
  });

  it("tanpa No. SKP tetap menyebut nama SKP", () => {
    const n = buildClaimApprovedNotification({ skpNumber: null, campaignName: "Promo Natal" });
    expect(n.body.startsWith("Promo Natal.")).toBe(true);
  });
});

describe("buildClaimPaidNotification (Fase 9)", () => {
  const base = {
    skpNumber: "0012/WWI/12/2026",
    campaignName: "Promo Natal",
    claimAmount: 1500000,
    paidAt: "2026-12-18T17:30:00.000Z", // 19 Des 2026 dini hari WIB
    paidNote: "Transfer BCA",
  };

  it("memuat nominal, tanggal bayar (WIB), dan catatan Finance", () => {
    const n = buildClaimPaidNotification(base);
    expect(n.type).toBe("claim_paid");
    expect(n.title).toBe("Klaim dibayar");
    expect(n.body).toContain("0012/WWI/12/2026 — Promo Natal.");
    expect(n.body).toContain("Rp 1.500.000");
    expect(n.body).toContain("19 Desember 2026");
    expect(n.body).toContain("Catatan Finance: Transfer BCA");
  });

  it("tanpa nominal dan catatan: keduanya tidak disebut", () => {
    const n = buildClaimPaidNotification({ ...base, claimAmount: null, paidNote: null });
    expect(n.body).not.toContain("Rp");
    expect(n.body).not.toContain("Catatan");
    expect(n.body).not.toContain("null");
    expect(n.body).toContain("19 Desember 2026");
  });
});
