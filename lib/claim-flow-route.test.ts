import { describe, it, expect } from "vitest";
import {
  CLAIM_FLOW_MESSAGES,
  claimFlowRoute,
  isPusatDocumentTypeName,
  pusatOfficerIds,
  pusatReviewBranchLockError,
  pusatWorklistPriority,
  sendToPusatError,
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
