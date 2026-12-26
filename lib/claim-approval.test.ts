import { describe, it, expect } from "vitest";
import {
  claimApprovalReady,
  claimItemHoldsApproval,
  optionalDocumentReminder,
  type ApprovalItem,
} from "./claim-approval";

const item = (over: Partial<ApprovalItem> = {}): ApprovalItem => ({
  status: "pending",
  isRequired: true,
  revisionRequestedBefore: false,
  hasFile: false,
  ...over,
});
const optional = (over: Partial<ApprovalItem> = {}) => item({ isRequired: false, ...over });

describe("claimItemHoldsApproval", () => {
  it("item wajib menahan sampai di-Accept, ada maupun tanpa file", () => {
    expect(claimItemHoldsApproval(item())).toBe(true);
    expect(claimItemHoldsApproval(item({ hasFile: true }))).toBe(true);
    expect(claimItemHoldsApproval(item({ status: "revision_requested" }))).toBe(true);
    expect(claimItemHoldsApproval(item({ status: "accepted" }))).toBe(false);
  });

  it("item opsional tanpa file tidak menahan", () => {
    expect(claimItemHoldsApproval(optional())).toBe(false);
  });

  it("item opsional yang ada filenya menahan sampai di-Accept", () => {
    expect(claimItemHoldsApproval(optional({ hasFile: true }))).toBe(true);
    expect(claimItemHoldsApproval(optional({ hasFile: true, status: "accepted" }))).toBe(false);
  });

  it("item opsional yang diminta revisi menahan sampai di-Accept, dengan atau tanpa file", () => {
    expect(claimItemHoldsApproval(optional({ status: "revision_requested" }))).toBe(true);
    expect(
      claimItemHoldsApproval(optional({ status: "accepted", revisionRequestedBefore: true }))
    ).toBe(false);
  });

  it("tetap menahan bila file perbaikannya diunggah lalu dihapus lagi", () => {
    expect(claimItemHoldsApproval(optional({ revisionRequestedBefore: true }))).toBe(true);
  });
});

describe("claimApprovalReady", () => {
  it("siap bila tidak ada item yang menahan", () => {
    expect(claimApprovalReady([item({ status: "accepted" }), optional()])).toBe(true);
    expect(claimApprovalReady([item({ status: "accepted" }), optional({ hasFile: true })])).toBe(false);
  });

  it("klaim tanpa item sama sekali tidak pernah siap", () => {
    expect(claimApprovalReady([])).toBe(false);
  });
});

describe("optionalDocumentReminder", () => {
  it("VAT Document memakai kalimat toko non-PKP", () => {
    expect(optionalDocumentReminder("VAT Document")).toBe(
      "VAT Document belum ada. Lanjutkan jika toko non-PKP."
    );
  });

  it("dokumen opsional lain tidak menyebut PKP", () => {
    expect(optionalDocumentReminder("WHT 23")).toBe(
      "WHT 23 belum ada. Dokumen ini opsional, Anda tetap bisa melanjutkan."
    );
  });
});
