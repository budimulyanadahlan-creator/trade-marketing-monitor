import { describe, it, expect } from "vitest";
import {
  CLAIM_FLOW_MESSAGES,
  cancelClaimPusatRouteError,
  claimFlowRoute,
  claimInvoiceDraft,
  claimInvoiceOverBudget,
  manualRealizationError,
  type CycleRealization,
  claimInvoiceError,
  claimInvoiceOwner,
  forwardToFinanceError,
  isPusatDocumentTypeName,
  missingRequiredDocuments,
  isPusatRouteClaim,
  todayInJakarta,
  pullBackToPusatError,
  mayPusatCompleteDocument,
  pusatCompletionOpen,
  pusatOfficerIds,
  pusatReviewBranchLockError,
  pusatRouteOutcomeRecipientIds,
  pusatRouteRevisionRecipientIds,
  pusatWorklistPriority,
  returnToCabangError,
  sendToPusatError,
  submitClaimDirectError,
  updateClaimInvoiceError,
  withdrawFromPusatError,
} from "./claim-flow-route";
import type { AppointedUploader } from "./claim-document-uploaders";

const EDM = "edm";
const MMS = "mms"; // anak perusahaan EDM

const meriana: AppointedUploader = {
  id: "meriana",
  role: "distributor",
  is_active: true,
  distributor_id: EDM,
};

describe("isPusatDocumentTypeName", () => {
  it("mengenali Surat Pengantar Klaim tanpa peduli huruf besar dan spasi tepi", () => {
    expect(isPusatDocumentTypeName("Surat Pengantar Klaim")).toBe(true);
    expect(isPusatDocumentTypeName("  surat pengantar klaim ")).toBe(true);
  });

  it("menolak jenis dokumen lain", () => {
    expect(isPusatDocumentTypeName("Faktur Pajak")).toBe(false);
    expect(isPusatDocumentTypeName(null)).toBe(false);
  });
});

describe("pusatOfficerIds", () => {
  it("petugas Pusat = pengunggah khusus efektif di perusahaan SKP", () => {
    expect(pusatOfficerIds({ distributor_id: EDM }, [meriana])).toEqual(["meriana"]);
  });

  it("menjangkau SKP anak perusahaan lewat induknya", () => {
    expect(
      pusatOfficerIds({ distributor_id: MMS, distributor_parent_id: EDM }, [meriana])
    ).toEqual(["meriana"]);
  });

  it("akun nonaktif tidak dihitung", () => {
    expect(pusatOfficerIds({ distributor_id: EDM }, [{ ...meriana, is_active: false }])).toEqual(
      []
    );
  });

  it("perusahaan lain tidak punya petugas Pusat", () => {
    expect(pusatOfficerIds({ distributor_id: "lain" }, [meriana])).toEqual([]);
  });

  it("klaim turunan Nasional mengikuti perusahaan pemilik klaim (distributor_id turunan)", () => {
    // Baris turunan membawa distributor_id perusahaan pemiliknya.
    expect(
      pusatOfficerIds({ distributor_id: MMS, distributor_parent_id: EDM }, [meriana])
    ).toEqual(["meriana"]);
    expect(pusatOfficerIds({ distributor_id: "tanpa-pusat" }, [meriana])).toEqual([]);
  });
});

describe("claimFlowRoute", () => {
  it("ada petugas Pusat efektif → jalur Pusat", () => {
    expect(claimFlowRoute(["meriana"])).toBe("pusat");
  });

  it("tanpa petugas Pusat efektif → jalur langsung", () => {
    expect(claimFlowRoute([])).toBe("direct");
  });
});

describe("sendToPusatError", () => {
  const base = {
    actor: { id: "cabang", role: "distributor" },
    campaign: { status: "approved", is_national: false },
    officerIds: ["meriana"],
    accessError: null,
  };

  it("cabang yang boleh bertindak mengirim dari Disetujui, Berjalan, dan Dibayar", () => {
    for (const status of ["approved", "ongoing", "paid"]) {
      expect(sendToPusatError({ ...base, campaign: { status, is_national: false } })).toBeNull();
    }
  });

  it("admin dan superadmin boleh mengirim", () => {
    expect(sendToPusatError({ ...base, actor: { id: "a", role: "admin" } })).toBeNull();
    expect(sendToPusatError({ ...base, actor: { id: "a", role: "superadmin" } })).toBeNull();
  });

  it("Finance dan role internal lain ditolak", () => {
    for (const role of ["finance", "manager", "user"]) {
      expect(sendToPusatError({ ...base, actor: { id: "x", role } })).toBe(
        CLAIM_FLOW_MESSAGES.notAllowedRole
      );
    }
  });

  it("akun tanpa hak bertindak ditolak dengan alasan aksesnya", () => {
    expect(sendToPusatError({ ...base, accessError: "SKP ini di luar region akun Anda" })).toBe(
      "SKP ini di luar region akun Anda"
    );
  });

  it("SKP induk nasional tidak dikirim ke Pusat", () => {
    expect(
      sendToPusatError({ ...base, campaign: { status: "approved", is_national: true } })
    ).toBe(CLAIM_FLOW_MESSAGES.nationalParent);
  });

  it("tanpa petugas Pusat efektif → bukan jalur Pusat", () => {
    expect(sendToPusatError({ ...base, officerIds: [] })).toBe(CLAIM_FLOW_MESSAGES.noPusatStage);
  });

  it("status lain ditolak", () => {
    for (const status of ["draft", "pusat_review", "claim_submitted", "claim_verified", "completed"]) {
      expect(sendToPusatError({ ...base, campaign: { status, is_national: false } })).toBe(
        status === "pusat_review"
          ? CLAIM_FLOW_MESSAGES.alreadyAtPusat
          : CLAIM_FLOW_MESSAGES.sendStatusClosed
      );
    }
  });

  it("Aktivitas Klaim wajib tetapi kosong → ditolak", () => {
    expect(sendToPusatError({ ...base, activityMissing: true })).toBe(
      CLAIM_FLOW_MESSAGES.activityMissing
    );
  });
});

describe("todayInJakarta", () => {
  it("memakai tanggal WIB, bukan UTC", () => {
    // 18 Des 23:30 UTC = 19 Des 06:30 WIB
    expect(todayInJakarta(new Date("2026-12-18T23:30:00Z"))).toBe("2026-12-19");
    expect(todayInJakarta(new Date("2026-12-18T10:00:00Z"))).toBe("2026-12-18");
  });
});

describe("claimInvoiceError", () => {
  const today = "2026-12-18";
  const ok = { number: "INV-001", amount: 1_500_000, date: "2026-12-17" };

  it("isian lengkap diterima, termasuk tanggal hari ini", () => {
    expect(claimInvoiceError(ok, today)).toBeNull();
    expect(claimInvoiceError({ ...ok, date: today }, today)).toBeNull();
  });

  it("No. Invoice kosong atau hanya spasi ditolak", () => {
    for (const number of ["", "   ", null, undefined]) {
      expect(claimInvoiceError({ ...ok, number }, today)).toBe(
        CLAIM_FLOW_MESSAGES.invoiceNumberRequired
      );
    }
  });

  it("Nilai Invoice harus bilangan bulat lebih dari 0", () => {
    for (const amount of [0, -1, 1.5, Number.NaN, null, undefined]) {
      expect(claimInvoiceError({ ...ok, amount }, today)).toBe(
        CLAIM_FLOW_MESSAGES.invoiceAmountInvalid
      );
    }
  });

  it("Tanggal Invoice kosong atau tidak valid ditolak", () => {
    for (const date of ["", null, undefined, "17-12-2026", "2026-13-40"]) {
      expect(claimInvoiceError({ ...ok, date }, today)).toBe(
        CLAIM_FLOW_MESSAGES.invoiceDateRequired
      );
    }
  });

  it("Tanggal Invoice setelah hari ini ditolak", () => {
    expect(claimInvoiceError({ ...ok, date: "2026-12-19" }, today)).toBe(
      CLAIM_FLOW_MESSAGES.invoiceDateFuture
    );
  });
});

describe("forwardToFinanceError", () => {
  const base = {
    actor: { id: "meriana", role: "distributor" },
    campaign: { status: "pusat_review" },
    officerIds: ["meriana"],
    invoice: { number: "INV-001", amount: 1_500_000, date: "2026-12-17" },
    today: "2026-12-18",
    missingPusatDocuments: [],
  };

  it("petugas Pusat efektif meneruskan klaim Menunggu Pusat", () => {
    expect(forwardToFinanceError(base)).toBeNull();
  });

  it("admin dan superadmin boleh walaupun bukan petugas Pusat", () => {
    for (const role of ["admin", "superadmin"]) {
      expect(forwardToFinanceError({ ...base, actor: { id: "adm", role } })).toBeNull();
    }
  });

  it("akun Pusat lain, cabang pengirim, dan Finance ditolak", () => {
    for (const actor of [
      { id: "pusat-lain", role: "distributor" },
      { id: "handoko", role: "distributor" },
      { id: "rara", role: "finance" },
    ]) {
      expect(forwardToFinanceError({ ...base, actor })).toBe(
        CLAIM_FLOW_MESSAGES.forwardNotOfficer
      );
    }
  });

  it("hanya dari Menunggu Pusat", () => {
    for (const status of ["approved", "ongoing", "claim_submitted", "claim_verified", "paid"]) {
      expect(forwardToFinanceError({ ...base, campaign: { status } })).toBe(
        CLAIM_FLOW_MESSAGES.forwardStatusClosed
      );
    }
  });

  it("isian invoice yang belum lengkap menolak penerusan", () => {
    expect(
      forwardToFinanceError({ ...base, invoice: { ...base.invoice, number: " " } })
    ).toBe(CLAIM_FLOW_MESSAGES.invoiceNumberRequired);
    expect(forwardToFinanceError({ ...base, invoice: { ...base.invoice, amount: 0 } })).toBe(
      CLAIM_FLOW_MESSAGES.invoiceAmountInvalid
    );
    expect(forwardToFinanceError({ ...base, invoice: { ...base.invoice, date: "" } })).toBe(
      CLAIM_FLOW_MESSAGES.invoiceDateRequired
    );
  });

  it("dokumen Pusat yang kosong menahan, sekalipun admin, dan semua namanya disebut", () => {
    const missingPusatDocuments = ["Surat Pengantar Klaim", "VAT Document", "WHT 23"];
    for (const actor of [base.actor, { id: "adm", role: "admin" }]) {
      expect(forwardToFinanceError({ ...base, actor, missingPusatDocuments })).toBe(
        "Surat Pengantar Klaim, VAT Document, WHT 23 belum diunggah — unggah dulu sebelum meneruskan ke Finance"
      );
    }
  });

  it("Aktivitas Klaim wajib tetapi kosong → ditolak, sekalipun oleh admin", () => {
    for (const actor of [base.actor, { id: "adm", role: "admin" }]) {
      expect(forwardToFinanceError({ ...base, actor, activityMissing: true })).toBe(
        CLAIM_FLOW_MESSAGES.activityMissing
      );
    }
  });
});

describe("missingRequiredDocuments", () => {
  const doc = (
    name: string,
    over: Partial<{ isRequired: boolean; hasFile: boolean; locked: boolean }> = {}
  ) => ({ name, isRequired: true, hasFile: false, locked: false, ...over });

  it("dokumen terkunci = tugas Pusat, sisanya tugas cabang; urutan dipertahankan", () => {
    expect(
      missingRequiredDocuments([
        doc("Kwitansi Outlet"),
        doc("Surat Pengantar Klaim", { locked: true }),
        doc("VAT Document", { locked: true }),
        doc("Agreement Store"),
      ])
    ).toEqual({
      pusat: ["Surat Pengantar Klaim", "VAT Document"],
      cabang: ["Kwitansi Outlet", "Agreement Store"],
    });
  });

  it("VAT Rafaksi yang opsional tidak menahan walaupun terkunci", () => {
    expect(
      missingRequiredDocuments([doc("VAT Document", { locked: true, isRequired: false })])
    ).toEqual({ pusat: [], cabang: [] });
  });

  it("file siapa pun memenuhi syarat, termasuk VAT lama dari cabang", () => {
    expect(
      missingRequiredDocuments([doc("VAT Document", { locked: true, hasFile: true })])
    ).toEqual({ pusat: [], cabang: [] });
  });

  it("perusahaan tanpa petugas Pusat: tidak ada yang terkunci, tidak ada yang menahan", () => {
    expect(
      missingRequiredDocuments([doc("Surat Pengantar Klaim"), doc("VAT Document")])
    ).toEqual({ pusat: [], cabang: ["Surat Pengantar Klaim", "VAT Document"] });
  });
});

describe("returnToCabangError", () => {
  const base = {
    actor: { id: "meriana", role: "distributor" },
    campaign: { status: "pusat_review" },
    officerIds: ["meriana"],
    note: "Faktur Pajak belum ada",
  };

  it("petugas Pusat efektif mengembalikan klaim dengan catatan", () => {
    expect(returnToCabangError(base)).toBeNull();
  });

  it("admin boleh mengembalikan walau bukan petugas Pusat", () => {
    for (const role of ["admin", "superadmin"]) {
      expect(returnToCabangError({ ...base, actor: { id: "adm", role } })).toBeNull();
    }
  });

  it("akun Pusat lain, cabang pengirim, dan Finance ditolak", () => {
    for (const actor of [
      { id: "pusat-lain", role: "distributor" },
      { id: "handoko", role: "distributor" },
      { id: "rara", role: "finance" },
    ]) {
      expect(returnToCabangError({ ...base, actor })).toBe(CLAIM_FLOW_MESSAGES.returnNotOfficer);
    }
  });

  it("hanya dari Menunggu Pusat", () => {
    for (const status of ["approved", "ongoing", "claim_submitted", "claim_verified", "paid"]) {
      expect(returnToCabangError({ ...base, campaign: { status } })).toBe(
        CLAIM_FLOW_MESSAGES.returnStatusClosed
      );
    }
  });

  it("catatan wajib — kosong atau spasi saja ditolak", () => {
    for (const note of ["", "   ", null, undefined]) {
      expect(returnToCabangError({ ...base, note })).toBe(CLAIM_FLOW_MESSAGES.returnNoteRequired);
    }
  });

  it("catatan lebih dari 1.000 karakter ditolak; tepat 1.000 diterima", () => {
    expect(returnToCabangError({ ...base, note: "x".repeat(1001) })).toBe(
      CLAIM_FLOW_MESSAGES.returnNoteTooLong
    );
    expect(returnToCabangError({ ...base, note: "x".repeat(1000) })).toBeNull();
  });
});

describe("withdrawFromPusatError", () => {
  const base = {
    actor: { id: "handoko", role: "distributor" },
    campaign: { status: "pusat_review", claim_submitted_by: "handoko" },
    accessError: null,
  };

  it("cabang pengirim menarik klaimnya selama Menunggu Pusat", () => {
    expect(withdrawFromPusatError(base)).toBeNull();
  });

  it("hanya selama Menunggu Pusat — setelah diteruskan atau dipulihkan ditolak", () => {
    for (const status of ["approved", "ongoing", "claim_submitted", "claim_verified", "paid"]) {
      expect(
        withdrawFromPusatError({ ...base, campaign: { ...base.campaign, status } })
      ).toBe(CLAIM_FLOW_MESSAGES.withdrawStatusClosed);
    }
  });

  it("rekan cabang dan petugas Pusat yang bukan pengirim ditolak", () => {
    for (const id of ["rekan", "meriana"]) {
      expect(withdrawFromPusatError({ ...base, actor: { id, role: "distributor" } })).toBe(
        CLAIM_FLOW_MESSAGES.withdrawNotSender
      );
    }
  });

  it("klaim tanpa pengirim tercatat hanya bisa ditarik admin", () => {
    const campaign = { status: "pusat_review", claim_submitted_by: null };
    expect(withdrawFromPusatError({ ...base, campaign })).toBe(
      CLAIM_FLOW_MESSAGES.withdrawNotSender
    );
    expect(
      withdrawFromPusatError({ ...base, campaign, actor: { id: "adm", role: "admin" } })
    ).toBeNull();
  });

  it("pengirim yang tidak lagi boleh bertindak atas SKP ditolak dengan alasan aksesnya", () => {
    expect(
      withdrawFromPusatError({ ...base, accessError: "SKP ini di luar region akun Anda" })
    ).toBe("SKP ini di luar region akun Anda");
  });

  it("admin menarik klaim mana pun; alasan akses distributor tidak berlaku baginya", () => {
    expect(
      withdrawFromPusatError({
        ...base,
        actor: { id: "adm", role: "superadmin" },
        accessError: "tidak relevan",
      })
    ).toBeNull();
  });

  it("Finance dan peran internal lain ditolak", () => {
    for (const role of ["finance", "sales", "manager"]) {
      expect(withdrawFromPusatError({ ...base, actor: { id: "x", role } })).toBe(
        CLAIM_FLOW_MESSAGES.withdrawNotSender
      );
    }
  });
});

describe("isPusatRouteClaim", () => {
  it("Klaim Diajukan dengan status asal tercatat = diteruskan lewat Pusat", () => {
    expect(isPusatRouteClaim({ status: "claim_submitted", pre_pusat_status: "approved" })).toBe(true);
    expect(isPusatRouteClaim({ status: "claim_submitted", pre_pusat_status: "paid" })).toBe(true);
  });

  it("Klaim Diajukan lama / jalur langsung (tanpa status asal) bukan jalur Pusat", () => {
    expect(isPusatRouteClaim({ status: "claim_submitted", pre_pusat_status: null })).toBe(false);
    expect(isPusatRouteClaim({ status: "claim_submitted" })).toBe(false);
  });

  it("status lain tidak dihitung, walau status asal masih tercatat", () => {
    for (const status of ["pusat_review", "claim_verified", "ready_to_pay", "paid", "ongoing"]) {
      expect(isPusatRouteClaim({ status, pre_pusat_status: "approved" })).toBe(false);
    }
  });
});

describe("pullBackToPusatError", () => {
  const base = {
    actor: { id: "meriana", role: "distributor" },
    campaign: { status: "claim_submitted", pre_pusat_status: "approved" },
    officerIds: ["meriana"],
  };

  it("petugas Pusat efektif menarik klaim yang sudah diteruskan", () => {
    expect(pullBackToPusatError(base)).toBeNull();
  });

  it("admin dan superadmin boleh walau bukan petugas Pusat", () => {
    for (const role of ["admin", "superadmin"]) {
      expect(pullBackToPusatError({ ...base, actor: { id: "adm", role } })).toBeNull();
    }
  });

  it("cabang pengirim, akun Pusat lain, dan Finance ditolak", () => {
    for (const actor of [
      { id: "handoko", role: "distributor" },
      { id: "pusat-lain", role: "distributor" },
      { id: "rara", role: "finance" },
    ]) {
      expect(pullBackToPusatError({ ...base, actor })).toBe(CLAIM_FLOW_MESSAGES.pullNotOfficer);
    }
  });

  it("ditolak setelah Finance menyetujui klaim (Terverifikasi dan seterusnya)", () => {
    for (const status of ["claim_verified", "ready_to_pay", "paid", "completed"]) {
      expect(
        pullBackToPusatError({ ...base, campaign: { ...base.campaign, status } })
      ).toBe(CLAIM_FLOW_MESSAGES.pullAlreadyVerified);
      // Admin pun tidak lewat jalur ini.
      expect(
        pullBackToPusatError({
          ...base,
          actor: { id: "adm", role: "admin" },
          campaign: { ...base.campaign, status },
        })
      ).toBe(CLAIM_FLOW_MESSAGES.pullAlreadyVerified);
    }
  });

  it("hanya dari Klaim Diajukan — belum dikirim atau masih Menunggu Pusat ditolak", () => {
    for (const status of ["approved", "ongoing", "pusat_review"]) {
      expect(
        pullBackToPusatError({ ...base, campaign: { ...base.campaign, status } })
      ).toBe(CLAIM_FLOW_MESSAGES.pullStatusClosed);
    }
  });

  it("Klaim Diajukan yang tidak lewat Pusat (klaim lama / jalur langsung) ditolak", () => {
    expect(
      pullBackToPusatError({
        ...base,
        campaign: { status: "claim_submitted", pre_pusat_status: null },
      })
    ).toBe(CLAIM_FLOW_MESSAGES.pullNotPusatRoute);
  });
});

describe("cancelClaimPusatRouteError", () => {
  it("klaim jalur Pusat yang sudah diteruskan tidak dibatalkan lewat Batalkan Klaim", () => {
    expect(
      cancelClaimPusatRouteError({ status: "claim_submitted", pre_pusat_status: "ongoing" })
    ).toBe(CLAIM_FLOW_MESSAGES.cancelPusatRoute);
  });

  it("klaim lama tetap boleh dibatalkan seperti biasa", () => {
    expect(cancelClaimPusatRouteError({ status: "claim_submitted", pre_pusat_status: null })).toBeNull();
    expect(cancelClaimPusatRouteError({ status: "claim_submitted" })).toBeNull();
  });
});

describe("pusatReviewBranchLockError", () => {
  it("di luar Menunggu Pusat tidak berpendapat", () => {
    expect(pusatReviewBranchLockError("approved")).toBeNull();
    expect(pusatReviewBranchLockError("claim_submitted")).toBeNull();
  });

  it("selama Menunggu Pusat dokumen cabang terkunci", () => {
    expect(pusatReviewBranchLockError("pusat_review")).toBe(CLAIM_FLOW_MESSAGES.branchLocked);
  });
});

describe("pusatWorklistPriority", () => {
  it("Menunggu Pusat milik petugas ini → prioritas 2", () => {
    expect(pusatWorklistPriority({ status: "pusat_review" }, true, undefined)).toBe(2);
  });

  it("Menunggu Pusat milik petugas lain tidak masuk", () => {
    expect(pusatWorklistPriority({ status: "pusat_review" }, false, undefined)).toBeNull();
  });

  it("klaim yang sudah di Finance: revisi tetap prioritas 1, dokumen belum ada jadi 3", () => {
    expect(pusatWorklistPriority({ status: "claim_submitted" }, true, 1)).toBe(1);
    expect(pusatWorklistPriority({ status: "claim_submitted" }, true, 2)).toBe(3);
    expect(pusatWorklistPriority({ status: "claim_submitted" }, true, undefined)).toBeNull();
  });

  it("SKP yang belum dikirim cabang (Disetujui/Berjalan) tidak lagi masuk daftar kerja", () => {
    expect(pusatWorklistPriority({ status: "approved" }, true, 3)).toBeNull();
    expect(pusatWorklistPriority({ status: "ongoing" }, true, 3)).toBeNull();
  });

  it("SKP induk nasional tidak pernah masuk", () => {
    expect(
      pusatWorklistPriority({ status: "pusat_review", is_national: true }, true, undefined)
    ).toBeNull();
  });
});

// ============================================================
// Fase 6: rute revisi ke pemilik item + Ubah Invoice
// ============================================================

describe("pusatRouteRevisionRecipientIds", () => {
  const base = { holderId: "handoko", officerIds: ["meriana"] };

  it("dokumen cabang → pemegang klaim, dengan salinan ke petugas Pusat", () => {
    expect(
      pusatRouteRevisionRecipientIds({
        ...base,
        item: { type: "document", specialUploaderIds: [] },
      })
    ).toEqual(["handoko", "meriana"]);
  });

  it("Surat Pengantar (dokumen terkunci) → pengunggah khususnya; cabang tidak menerima", () => {
    expect(
      pusatRouteRevisionRecipientIds({
        ...base,
        item: { type: "document", specialUploaderIds: ["meriana"] },
      })
    ).toEqual(["meriana"]);
  });

  it("Nilai Invoice → petugas Pusat; cabang tidak menerima", () => {
    expect(pusatRouteRevisionRecipientIds({ ...base, item: { type: "amount" } })).toEqual([
      "meriana",
    ]);
  });

  it("dokumen terkunci jenis lain: pengunggahnya + salinan petugas Pusat, tanpa duplikat", () => {
    expect(
      pusatRouteRevisionRecipientIds({
        holderId: "handoko",
        officerIds: ["meriana", "budi"],
        item: { type: "document", specialUploaderIds: ["sari", "meriana"] },
      })
    ).toEqual(["sari", "meriana", "budi"]);
  });

  it("petugas Pusat yang juga pemegang klaim hanya sekali", () => {
    expect(
      pusatRouteRevisionRecipientIds({
        holderId: "meriana",
        officerIds: ["meriana"],
        item: { type: "document", specialUploaderIds: [] },
      })
    ).toEqual(["meriana"]);
  });

  it("dokumen cabang tanpa pemegang klaim tercatat → hanya petugas Pusat", () => {
    expect(
      pusatRouteRevisionRecipientIds({
        holderId: null,
        officerIds: ["meriana"],
        item: { type: "document", specialUploaderIds: [] },
      })
    ).toEqual(["meriana"]);
  });
});

describe("updateClaimInvoiceError", () => {
  const m = CLAIM_FLOW_MESSAGES;
  const today = "2026-12-19";
  const saved = { number: "INV-1", amount: 1_000_000, date: "2026-12-10" };
  const ok = {
    actor: { id: "meriana", role: "distributor" },
    campaign: {
      status: "claim_submitted",
      pre_pusat_status: "approved" as string | null,
      claim_submitted_by: "handoko" as string | null,
    },
    officerIds: ["meriana"],
    hasInvoice: true,
    amountItemStatus: "revision_requested",
    savedInvoice: saved,
    invoice: { number: "INV-1", amount: 900_000, date: "2026-12-10" },
    today,
  };

  it("petugas Pusat boleh saat Nilai Invoice diminta revisi", () => {
    expect(updateClaimInvoiceError(ok)).toBeNull();
  });

  it("admin boleh sebagai jalan terakhir", () => {
    expect(
      updateClaimInvoiceError({ ...ok, actor: { id: "adm", role: "admin" }, officerIds: [] })
    ).toBeNull();
  });

  it("klaim jalur Pusat: cabang pengirim, akun Pusat lain, dan Finance ditolak", () => {
    for (const actor of [
      { id: "handoko", role: "distributor" },
      { id: "pusat-lain", role: "distributor" },
      { id: "rara", role: "finance" },
    ]) {
      expect(updateClaimInvoiceError({ ...ok, actor })).toBe(m.invoiceEditNotOfficer);
    }
  });

  it("hanya saat Klaim Diajukan", () => {
    for (const status of ["pusat_review", "claim_verified", "paid", "approved"]) {
      expect(
        updateClaimInvoiceError({ ...ok, campaign: { ...ok.campaign, status } })
      ).toBe(m.invoiceEditStatusClosed);
    }
  });

  it("klaim tanpa invoice (nominal ketikan cabang) ditolak", () => {
    expect(updateClaimInvoiceError({ ...ok, hasInvoice: false })).toBe(m.invoiceEditNoInvoice);
  });

  describe("jalur tanpa Pusat (Fase 7)", () => {
    const direct = {
      ...ok,
      actor: { id: "handoko", role: "distributor" },
      campaign: { ...ok.campaign, pre_pusat_status: null },
      officerIds: [] as string[],
      accessError: null as string | null,
    };

    it("pemegang klaim memperbaiki invoicenya sendiri", () => {
      expect(updateClaimInvoiceError(direct)).toBeNull();
    });

    it("rekan seregion yang bukan pemegang, akun Pusat, dan Finance ditolak", () => {
      for (const actor of [
        { id: "rekan", role: "distributor" },
        { id: "meriana", role: "distributor" },
        { id: "rara", role: "finance" },
      ]) {
        expect(updateClaimInvoiceError({ ...direct, actor })).toBe(m.invoiceEditNotHolder);
      }
    });

    it("pemegang klaim yang tidak lagi boleh bertindak atas SKP itu ditolak", () => {
      expect(updateClaimInvoiceError({ ...direct, accessError: "Bukan region Anda" })).toBe(
        "Bukan region Anda"
      );
    });

    it("admin boleh, juga tanpa pemegang klaim tercatat", () => {
      expect(
        updateClaimInvoiceError({
          ...direct,
          actor: { id: "adm", role: "superadmin" },
          campaign: { ...direct.campaign, claim_submitted_by: null },
          accessError: "apa pun",
        })
      ).toBeNull();
    });

    it("syarat revisi, isian, dan invoice tak berubah tetap berlaku", () => {
      expect(updateClaimInvoiceError({ ...direct, amountItemStatus: "pending" })).toBe(
        m.invoiceEditNotRevision
      );
      expect(updateClaimInvoiceError({ ...direct, invoice: { ...saved, amount: 0 } })).toBe(
        m.invoiceAmountInvalid
      );
      expect(updateClaimInvoiceError({ ...direct, invoice: saved })).toBe(m.invoiceUnchanged);
    });

    it("klaim jalur Pusat yang petugasnya sudah dicabut → pemegang klaim yang memperbaiki", () => {
      const orphaned = { ...direct, campaign: { ...direct.campaign, pre_pusat_status: "approved" } };
      expect(updateClaimInvoiceError(orphaned)).toBeNull();
      expect(
        updateClaimInvoiceError({ ...orphaned, actor: { id: "meriana", role: "distributor" } })
      ).toBe(m.invoiceEditNotHolder);
    });

    it("klaim jalur langsung di perusahaan yang kini punya petugas Pusat tetap milik pemegang klaim", () => {
      const later = { ...direct, officerIds: ["meriana"] };
      expect(updateClaimInvoiceError(later)).toBeNull();
      expect(
        updateClaimInvoiceError({ ...later, actor: { id: "meriana", role: "distributor" } })
      ).toBe(m.invoiceEditNotHolder);
    });
  });

  it("hanya selama item Nilai Invoice berstatus Revisi Diminta", () => {
    for (const amountItemStatus of ["pending", "accepted", null, undefined]) {
      expect(updateClaimInvoiceError({ ...ok, amountItemStatus })).toBe(m.invoiceEditNotRevision);
    }
  });

  it("isian invoice divalidasi seperti saat Teruskan", () => {
    expect(updateClaimInvoiceError({ ...ok, invoice: { ...ok.invoice, number: " " } })).toBe(
      m.invoiceNumberRequired
    );
    expect(updateClaimInvoiceError({ ...ok, invoice: { ...ok.invoice, amount: 0 } })).toBe(
      m.invoiceAmountInvalid
    );
    expect(
      updateClaimInvoiceError({ ...ok, invoice: { ...ok.invoice, date: "2026-12-20" } })
    ).toBe(m.invoiceDateFuture);
  });

  it("invoice yang sama persis ditolak; satu isian berubah saja sudah cukup", () => {
    expect(updateClaimInvoiceError({ ...ok, invoice: { ...saved, number: " INV-1 " } })).toBe(
      m.invoiceUnchanged
    );
    expect(updateClaimInvoiceError({ ...ok, invoice: { ...saved, number: "INV-2" } })).toBeNull();
    expect(updateClaimInvoiceError({ ...ok, invoice: { ...saved, date: "2026-12-11" } })).toBeNull();
  });

  it("baris invoice tersimpan sudah dihapus → isian apa pun yang sah diterima", () => {
    expect(updateClaimInvoiceError({ ...ok, savedInvoice: null, invoice: saved })).toBeNull();
  });
});

describe("claimInvoiceOwner", () => {
  it("petugas Pusat hanya bila klaim lewat Pusat dan petugasnya masih ada", () => {
    expect(claimInvoiceOwner({ pre_pusat_status: "approved" }, ["meriana"])).toBe("pusat");
    expect(claimInvoiceOwner({ pre_pusat_status: "approved" }, [])).toBe("holder");
    expect(claimInvoiceOwner({ pre_pusat_status: null }, ["meriana"])).toBe("holder");
    expect(claimInvoiceOwner({}, [])).toBe("holder");
  });
});

describe("submitClaimDirectError", () => {
  const m = CLAIM_FLOW_MESSAGES;
  const today = "2026-12-19";
  const ok = {
    actor: { id: "salma", role: "distributor" },
    campaign: { status: "approved", is_national: false },
    officerIds: [] as string[],
    accessError: null as string | null,
    invoice: { number: "INV-9", amount: 2_500_000, date: "2026-12-18" },
    today,
  };

  it("jalur tanpa Pusat dipilih saat tidak ada petugas Pusat efektif — termasuk bila ia dinonaktifkan", () => {
    expect(claimFlowRoute(pusatOfficerIds({ distributor_id: EDM }, []))).toBe("direct");
    const nonaktif = pusatOfficerIds({ distributor_id: EDM }, [{ ...meriana, is_active: false }]);
    expect(claimFlowRoute(nonaktif)).toBe("direct");
    expect(submitClaimDirectError({ ...ok, officerIds: nonaktif })).toBeNull();
  });

  it("cabang boleh mengajukan dari Disetujui, Berjalan, atau Dibayar", () => {
    for (const status of ["approved", "ongoing", "paid"]) {
      expect(submitClaimDirectError({ ...ok, campaign: { status } })).toBeNull();
    }
  });

  it("admin boleh walau tidak punya akses distributor", () => {
    expect(
      submitClaimDirectError({
        ...ok,
        actor: { id: "adm", role: "admin" },
        accessError: "bukan perusahaan Anda",
      })
    ).toBeNull();
  });

  it("perusahaan yang punya petugas Pusat ditolak — jalurnya Kirim ke Pusat", () => {
    expect(submitClaimDirectError({ ...ok, officerIds: ["meriana"] })).toBe(m.submitHasPusatStage);
    expect(
      submitClaimDirectError({
        ...ok,
        actor: { id: "adm", role: "admin" },
        officerIds: ["meriana"],
      })
    ).toBe(m.submitHasPusatStage);
  });

  it("Finance dan peran internal lain ditolak", () => {
    for (const role of ["finance", "user", "manager"]) {
      expect(submitClaimDirectError({ ...ok, actor: { id: "x", role } })).toBe(
        m.submitNotAllowedRole
      );
    }
  });

  it("SKP induk nasional ditolak, juga untuk admin", () => {
    expect(
      submitClaimDirectError({
        ...ok,
        actor: { id: "adm", role: "admin" },
        campaign: { status: "approved", is_national: true },
      })
    ).toBe(m.submitNationalParent);
  });

  it("distributor yang tidak boleh bertindak mendapat pesan aksesnya", () => {
    expect(submitClaimDirectError({ ...ok, accessError: "Bukan region Anda" })).toBe(
      "Bukan region Anda"
    );
  });

  it("status lain ditolak", () => {
    for (const status of ["draft", "pusat_review", "claim_submitted", "claim_verified", "completed"]) {
      expect(submitClaimDirectError({ ...ok, campaign: { status } })).toBe(m.submitStatusClosed);
    }
  });

  it("ditolak tanpa isian invoice lengkap", () => {
    expect(submitClaimDirectError({ ...ok, invoice: { ...ok.invoice, number: "  " } })).toBe(
      m.invoiceNumberRequired
    );
    expect(submitClaimDirectError({ ...ok, invoice: { ...ok.invoice, amount: 0 } })).toBe(
      m.invoiceAmountInvalid
    );
    expect(submitClaimDirectError({ ...ok, invoice: { ...ok.invoice, date: "" } })).toBe(
      m.invoiceDateRequired
    );
    expect(submitClaimDirectError({ ...ok, invoice: { ...ok.invoice, date: "2026-12-20" } })).toBe(
      m.invoiceDateFuture
    );
  });

  it("Aktivitas Klaim wajib tetapi kosong → ditolak", () => {
    expect(submitClaimDirectError({ ...ok, activityMissing: true })).toBe(m.activityMissing);
  });
});

// ============================================================
// Fase 8: realisasi di SKP distributor
// ============================================================

describe("manualRealizationError", () => {
  it("menolak Tambah Realisasi di SKP yang punya distributor", () => {
    expect(manualRealizationError({ distributor_id: "edm" })).toBe(
      CLAIM_FLOW_MESSAGES.manualRealizationDistributor
    );
  });

  it("SKP tanpa distributor tetap boleh", () => {
    expect(manualRealizationError({ distributor_id: null })).toBeNull();
    expect(manualRealizationError({})).toBeNull();
  });
});

describe("claimInvoiceDraft", () => {
  const row = (
    id: string,
    amount: number,
    created_at: string,
    extra: Partial<CycleRealization> = {}
  ): CycleRealization => ({
    id,
    invoice_number: `INV-${id}`,
    amount,
    realization_date: created_at.slice(0, 10),
    created_at,
    ...extra,
  });

  it("SKP tanpa realisasi: formulir kosong, tidak ada yang digantikan", () => {
    expect(
      claimInvoiceDraft({ realizations: [], pointerId: null, cycleStartedAt: null, newCycle: false })
    ).toEqual({ prefill: null, source: null, replacedCount: 0, replacedTotal: 0, keptTotal: 0 });
  });

  it("satu realisasi Finance pada SKP yang belum pernah dibayar menjadi isian awal dan digantikan", () => {
    const draft = claimInvoiceDraft({
      realizations: [row("a", 1_000_000, "2026-12-01T03:00:00Z")],
      pointerId: null,
      cycleStartedAt: null,
      newCycle: false,
    });
    expect(draft).toEqual({
      prefill: { number: "INV-a", amount: 1_000_000, date: "2026-12-01" },
      source: "realizations",
      replacedCount: 1,
      replacedTotal: 1_000_000,
      keptTotal: 0,
    });
  });

  it("beberapa realisasi siklus berjalan: Nilai = jumlahnya, No. dan Tanggal dari baris terbaru", () => {
    const draft = claimInvoiceDraft({
      realizations: [
        row("b", 300_000, "2026-12-05T03:00:00Z"),
        row("a", 700_000, "2026-12-01T03:00:00Z"),
      ],
      pointerId: null,
      cycleStartedAt: null,
      newCycle: false,
    });
    expect(draft.prefill).toEqual({ number: "INV-b", amount: 1_000_000, date: "2026-12-05" });
    expect(draft.replacedCount).toBe(2);
    expect(draft.replacedTotal).toBe(1_000_000);
  });

  it("realisasi siklus yang sudah dibayar tidak disentuh; hanya yang dibuat setelah awal siklus", () => {
    const draft = claimInvoiceDraft({
      realizations: [
        row("lama", 2_000_000, "2026-10-01T03:00:00Z"),
        row("baru", 500_000, "2026-12-10T03:00:00Z"),
      ],
      pointerId: null,
      cycleStartedAt: "2026-11-01T00:00:00Z",
      newCycle: false,
    });
    expect(draft.prefill).toEqual({ number: "INV-baru", amount: 500_000, date: "2026-12-10" });
    expect(draft.replacedCount).toBe(1);
    expect(draft.keptTotal).toBe(2_000_000);
  });

  it("baris yang dibuat tepat pada awal siklus dianggap siklus lama", () => {
    const draft = claimInvoiceDraft({
      realizations: [row("lama", 2_000_000, "2026-11-01T00:00:00Z")],
      pointerId: null,
      cycleStartedAt: "2026-11-01T00:00:00+00:00",
      newCycle: false,
    });
    expect(draft.prefill).toBeNull();
    expect(draft.keptTotal).toBe(2_000_000);
  });

  it("kiriman pertama setelah Dibayar: formulir kosong dan tidak ada yang digantikan", () => {
    const draft = claimInvoiceDraft({
      realizations: [row("lama", 2_000_000, "2026-10-01T03:00:00Z")],
      pointerId: null,
      cycleStartedAt: null,
      newCycle: true,
    });
    expect(draft).toEqual({
      prefill: null,
      source: null,
      replacedCount: 0,
      replacedTotal: 0,
      keptTotal: 2_000_000,
    });
  });

  it("invoice siklus ini yang sudah tersimpan menjadi isian awal, bukan realisasi lain", () => {
    const draft = claimInvoiceDraft({
      realizations: [
        row("lama", 2_000_000, "2026-10-01T03:00:00Z"),
        row("inv", 900_000, "2026-12-10T03:00:00Z"),
      ],
      pointerId: "inv",
      cycleStartedAt: "2026-11-01T00:00:00Z",
      newCycle: false,
    });
    expect(draft).toEqual({
      prefill: { number: "INV-inv", amount: 900_000, date: "2026-12-10" },
      source: "saved",
      replacedCount: 0,
      replacedTotal: 0,
      keptTotal: 2_000_000,
    });
  });

  it("invoice tersimpan + realisasi Finance lain di siklus yang sama: realisasi itu digantikan (tidak dobel)", () => {
    const draft = claimInvoiceDraft({
      realizations: [
        row("fin", 1_000_000, "2026-12-01T03:00:00Z"),
        row("inv", 1_000_000, "2026-12-10T03:00:00Z"),
      ],
      pointerId: "inv",
      cycleStartedAt: null,
      newCycle: false,
    });
    expect(draft.source).toBe("saved");
    expect(draft.prefill?.amount).toBe(1_000_000);
    expect(draft.replacedCount).toBe(1);
    expect(draft.replacedTotal).toBe(1_000_000);
    expect(draft.keptTotal).toBe(0);
  });

  it("penunjuk ke baris yang sudah dihapus dianggap kosong", () => {
    const draft = claimInvoiceDraft({
      realizations: [row("fin", 400_000, "2026-12-01T03:00:00Z")],
      pointerId: "hilang",
      cycleStartedAt: null,
      newCycle: false,
    });
    expect(draft.source).toBe("realizations");
    expect(draft.prefill?.amount).toBe(400_000);
  });
});

describe("claimInvoiceOverBudget", () => {
  it("0 selama total invoice tidak melebihi budget", () => {
    expect(
      claimInvoiceOverBudget({ keptTotal: 2_000_000, invoiceAmount: 3_000_000, requestedBudget: 5_000_000 })
    ).toBe(0);
  });

  it("mengembalikan kelebihannya saat total semua siklus melebihi budget", () => {
    expect(
      claimInvoiceOverBudget({ keptTotal: 2_000_000, invoiceAmount: 3_500_000, requestedBudget: 5_000_000 })
    ).toBe(500_000);
  });

  it("tanpa budget atau tanpa nilai invoice tidak ada peringatan", () => {
    expect(claimInvoiceOverBudget({ keptTotal: 9, invoiceAmount: 9, requestedBudget: 0 })).toBe(0);
    expect(claimInvoiceOverBudget({ keptTotal: 9, invoiceAmount: 9, requestedBudget: null })).toBe(0);
    expect(claimInvoiceOverBudget({ keptTotal: 9_000_000, invoiceAmount: 0, requestedBudget: 5 })).toBe(0);
  });
});

describe("pusatRouteOutcomeRecipientIds — disetujui / dibayar (Fase 9)", () => {
  it("cabang pemegang klaim dulu, lalu petugas Pusat", () => {
    expect(
      pusatRouteOutcomeRecipientIds({ holderId: "handoko", officerIds: ["meriana"] })
    ).toEqual(["handoko", "meriana"]);
  });

  it("tanpa duplikat bila petugas Pusat sendiri pemegang klaimnya", () => {
    expect(
      pusatRouteOutcomeRecipientIds({ holderId: "meriana", officerIds: ["meriana", "pusat-2"] })
    ).toEqual(["meriana", "pusat-2"]);
  });

  it("klaim tanpa pemegang tercatat: petugas Pusat saja", () => {
    expect(pusatRouteOutcomeRecipientIds({ holderId: null, officerIds: ["meriana"] })).toEqual([
      "meriana",
    ]);
  });
});

// ============================================================
// Fase 10: peralihan dan rilis
// ============================================================

describe("admin di setiap tahap (Fase 10)", () => {
  const invoice = { number: "INV-1", amount: 1_000_000, date: "2026-12-10" };
  const today = "2026-12-19";

  for (const role of ["admin", "superadmin"]) {
    const actor = { id: "adm", role };

    it(`${role} menjalankan seluruh alur jalur Pusat tanpa menjadi petugas Pusat`, () => {
      const officerIds = ["meriana"];
      expect(
        sendToPusatError({
          actor,
          campaign: { status: "approved", is_national: false },
          officerIds,
          accessError: "SKP ini di luar region akun Anda",
        })
      ).toBeNull();
      expect(
        withdrawFromPusatError({
          actor,
          campaign: { status: "pusat_review", claim_submitted_by: "handoko" },
          accessError: "SKP ini di luar region akun Anda",
        })
      ).toBeNull();
      expect(
        returnToCabangError({
          actor,
          campaign: { status: "pusat_review" },
          officerIds,
          note: "Faktur belum lengkap",
        })
      ).toBeNull();
      expect(
        forwardToFinanceError({
          actor,
          campaign: { status: "pusat_review" },
          officerIds,
          invoice,
          today,
          missingPusatDocuments: [],
        })
      ).toBeNull();
      expect(
        pullBackToPusatError({
          actor,
          campaign: { status: "claim_submitted", pre_pusat_status: "approved" },
          officerIds,
        })
      ).toBeNull();
      expect(
        updateClaimInvoiceError({
          actor,
          campaign: {
            status: "claim_submitted",
            pre_pusat_status: "approved",
            claim_submitted_by: "handoko",
          },
          officerIds,
          hasInvoice: true,
          amountItemStatus: "revision_requested",
          savedInvoice: invoice,
          invoice: { ...invoice, amount: 900_000 },
          today,
        })
      ).toBeNull();
    });

    it(`${role} membuka klaim macet yang petugas Pusatnya sudah dicabut`, () => {
      const officerIds: string[] = [];
      expect(
        forwardToFinanceError({
          actor,
          campaign: { status: "pusat_review" },
          officerIds,
          invoice,
          today,
          missingPusatDocuments: [],
        })
      ).toBeNull();
      expect(
        returnToCabangError({
          actor,
          campaign: { status: "pusat_review" },
          officerIds,
          note: "Dibuka admin",
        })
      ).toBeNull();
      expect(
        withdrawFromPusatError({
          actor,
          campaign: { status: "pusat_review", claim_submitted_by: "handoko" },
          accessError: null,
        })
      ).toBeNull();
      expect(
        pullBackToPusatError({
          actor,
          campaign: { status: "claim_submitted", pre_pusat_status: "ongoing" },
          officerIds,
        })
      ).toBeNull();
    });

    it(`${role} mengajukan dan memperbaiki invoice di jalur tanpa Pusat`, () => {
      expect(
        submitClaimDirectError({
          actor,
          campaign: { status: "ongoing", is_national: false },
          officerIds: [],
          accessError: "SKP ini di luar region akun Anda",
          invoice,
          today,
        })
      ).toBeNull();
      expect(
        updateClaimInvoiceError({
          actor,
          campaign: { status: "claim_submitted", pre_pusat_status: null, claim_submitted_by: "salma" },
          officerIds: [],
          accessError: "SKP ini di luar region akun Anda",
          hasInvoice: true,
          amountItemStatus: "revision_requested",
          savedInvoice: invoice,
          invoice: { ...invoice, number: "INV-2" },
          today,
        })
      ).toBeNull();
    });

    it(`${role} tetap terikat aturan tahap: status, catatan, dan isian invoice`, () => {
      const m = CLAIM_FLOW_MESSAGES;
      expect(
        returnToCabangError({ actor, campaign: { status: "pusat_review" }, officerIds: [], note: " " })
      ).toBe(m.returnNoteRequired);
      expect(
        forwardToFinanceError({
          actor,
          campaign: { status: "pusat_review" },
          officerIds: [],
          invoice: { ...invoice, amount: 0 },
          today,
          missingPusatDocuments: [],
        })
      ).toBe(m.invoiceAmountInvalid);
      expect(
        sendToPusatError({
          actor,
          campaign: { status: "approved", is_national: false },
          officerIds: [],
          accessError: null,
        })
      ).toBe(m.noPusatStage);
      expect(
        withdrawFromPusatError({
          actor,
          campaign: { status: "claim_submitted", claim_submitted_by: "handoko" },
          accessError: null,
        })
      ).toBe(m.withdrawStatusClosed);
    });
  }
});

describe("Klaim Diajukan lama setelah rilis (Fase 10)", () => {
  // Diajukan sebelum alur Pusat berlaku: nominal ketikan cabang, tanpa invoice,
  // tanpa status asal — di perusahaan yang kini punya petugas Pusat.
  const legacy = { status: "claim_submitted", pre_pusat_status: null, claim_submitted_by: "handoko" };
  const officerIds = ["meriana"];
  const m = CLAIM_FLOW_MESSAGES;

  it("bukan klaim jalur Pusat: tidak tertarik ke Pusat, juga oleh admin", () => {
    expect(isPusatRouteClaim(legacy)).toBe(false);
    for (const actor of [
      { id: "meriana", role: "distributor" },
      { id: "adm", role: "admin" },
    ]) {
      expect(pullBackToPusatError({ actor, campaign: legacy, officerIds })).toBe(m.pullNotPusatRoute);
    }
  });

  it("Batalkan Klaim jalur lama tetap berlaku", () => {
    expect(cancelClaimPusatRouteError(legacy)).toBeNull();
  });

  it("tidak bisa dikirim ke Pusat atau diajukan ulang selama masih di Finance", () => {
    expect(
      sendToPusatError({
        actor: { id: "handoko", role: "distributor" },
        campaign: { status: legacy.status, is_national: false },
        officerIds,
        accessError: null,
      })
    ).toBe(m.sendStatusClosed);
  });

  it("tidak punya Ubah Invoice — nominalnya tetap diubah lewat aturan lama", () => {
    // Pemiliknya pemegang klaim (bukan petugas Pusat): tidak ada invoice untuk diubah.
    expect(claimInvoiceOwner(legacy, officerIds)).toBe("holder");
    for (const actor of [
      { id: "handoko", role: "distributor" },
      { id: "adm", role: "admin" },
    ]) {
      expect(
        updateClaimInvoiceError({
          actor,
          campaign: legacy,
          officerIds,
          hasInvoice: false,
          amountItemStatus: "revision_requested",
          savedInvoice: null,
          invoice: { number: "INV-1", amount: 1_000_000, date: "2026-12-10" },
          today: "2026-12-19",
        })
      ).toBe(m.invoiceEditNoInvoice);
    }
  });

  it("daftar kerja Pusat: hanya muncul bila dokumen terkuncinya perlu dikerjakan", () => {
    const campaign = { status: legacy.status, is_national: false };
    expect(pusatWorklistPriority(campaign, true, undefined)).toBeNull();
    expect(pusatWorklistPriority(campaign, true, 1)).toBe(1);
    expect(pusatWorklistPriority(campaign, true, 2)).toBe(3);
  });

  it("setelah dibatalkan, pengajuan berikutnya memakai alur baru", () => {
    const actor = { id: "handoko", role: "distributor" };
    expect(
      submitClaimDirectError({
        actor,
        campaign: { status: "ongoing", is_national: false },
        officerIds,
        accessError: null,
        invoice: { number: "INV-1", amount: 1_000_000, date: "2026-12-10" },
        today: "2026-12-19",
      })
    ).toBe(m.submitHasPusatStage);
    expect(
      sendToPusatError({
        actor,
        campaign: { status: "ongoing", is_national: false },
        officerIds,
        accessError: null,
      })
    ).toBeNull();
  });
});

// ============================================================
// Aktivitas Klaim Fase 9: dokumen cabang yang boleh dilengkapi Pusat
// ============================================================

describe("mayPusatCompleteDocument", () => {
  const base = {
    actorId: "meriana",
    officerIds: ["meriana"],
    pusatCanComplete: true,
    locked: false,
  };

  it("petugas Pusat efektif, dokumen bertanda", () => {
    expect(mayPusatCompleteDocument(base)).toBe(true);
  });

  it("akun Pusat lain tidak bisa", () => {
    expect(mayPusatCompleteDocument({ ...base, actorId: "pusat-lain" })).toBe(false);
  });

  it("tidak meluas ke dokumen cabang tanpa tanda", () => {
    expect(mayPusatCompleteDocument({ ...base, pusatCanComplete: false })).toBe(false);
  });

  it("dokumen terkunci memakai aturan pengunggah khusus", () => {
    expect(mayPusatCompleteDocument({ ...base, locked: true })).toBe(false);
  });
});

describe("pusatCompletionOpen", () => {
  it("terbuka selama Menunggu Pusat", () => {
    expect(pusatCompletionOpen("pusat_review", null)).toBe(true);
    // Sisa keputusan Finance sebelum klaim ditarik ke Pusat tidak menahan.
    expect(pusatCompletionOpen("pusat_review", "accepted")).toBe(true);
  });

  it("di Finance hanya terbuka saat item diminta revisi", () => {
    expect(pusatCompletionOpen("claim_submitted", "revision_requested")).toBe(true);
    for (const status of ["pending", "accepted", null]) {
      expect(pusatCompletionOpen("claim_submitted", status)).toBe(false);
    }
  });

  it("tertutup di status lain", () => {
    for (const status of ["approved", "ongoing", "claim_verified", "ready_to_pay", "paid", "completed", "cancelled"]) {
      expect(pusatCompletionOpen(status, "revision_requested")).toBe(false);
    }
  });
});
