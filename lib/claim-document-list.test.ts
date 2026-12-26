import { describe, it, expect } from "vitest";
import {
  activityDocumentList,
  claimActivityMissing,
  claimDocumentLists,
  documentTypesOutsideList,
} from "./claim-document-list";
import { CLAIM_AT_FINANCE_STATUSES } from "./claim-activities";

const RAFAKSI = "act-rafaksi";
const DISCOUNT = "act-discount";

const activityDocuments = [
  { claim_activity_id: RAFAKSI, document_type_id: "skp", is_required: true },
  { claim_activity_id: RAFAKSI, document_type_id: "vat", is_required: false },
  { claim_activity_id: DISCOUNT, document_type_id: "skp", is_required: true },
  { claim_activity_id: DISCOUNT, document_type_id: "vat", is_required: true },
];

function listOf(
  campaign: { status: string; claim_activity_id: string | null; is_national?: boolean },
  items: { document_type_id: string | null; is_required: boolean }[] = []
) {
  return claimDocumentLists({
    campaigns: [{ id: "c", ...campaign }],
    activityDocuments,
    items: items.map((i) => ({ campaign_id: "c", ...i })),
  }).get("c");
}

describe("claimDocumentLists", () => {
  it("belum sampai Finance: daftar mengikuti aktivitas, item tersimpan diabaikan", () => {
    for (const status of ["approved", "ongoing", "pusat_review"]) {
      const stale = [{ document_type_id: "lama", is_required: true }];
      expect(listOf({ status, claim_activity_id: RAFAKSI }, stale)).toEqual([
        { documentTypeId: "skp", isRequired: true },
        { documentTypeId: "vat", isRequired: false },
      ]);
      expect(listOf({ status, claim_activity_id: DISCOUNT }, stale)).toEqual([
        { documentTypeId: "skp", isRequired: true },
        { documentTypeId: "vat", isRequired: true },
      ]);
    }
  });

  it("sudah sampai Finance: daftar = item tersimpan, tanpa item nominal", () => {
    for (const status of CLAIM_AT_FINANCE_STATUSES) {
      expect(
        listOf({ status, claim_activity_id: RAFAKSI }, [
          { document_type_id: "lama", is_required: true },
          { document_type_id: null, is_required: true },
        ])
      ).toEqual([{ documentTypeId: "lama", isRequired: true }]);
    }
  });

  it("tanpa aktivitas dan SKP induk nasional: daftar kosong", () => {
    expect(listOf({ status: "approved", claim_activity_id: null })).toEqual([]);
    expect(
      listOf({ status: "approved", claim_activity_id: RAFAKSI, is_national: true })
    ).toEqual([]);
  });

  it("item satu SKP tidak bocor ke SKP lain", () => {
    const lists = claimDocumentLists({
      campaigns: [
        { id: "a", status: "claim_submitted", claim_activity_id: RAFAKSI },
        { id: "b", status: "claim_submitted", claim_activity_id: RAFAKSI },
      ],
      activityDocuments,
      items: [{ campaign_id: "a", document_type_id: "skp", is_required: true }],
    });
    expect(lists.get("a")).toHaveLength(1);
    expect(lists.get("b")).toEqual([]);
  });
});

describe("activityDocumentList", () => {
  it("kosong bila aktivitas kosong", () => {
    expect(activityDocumentList(null, activityDocuments)).toEqual([]);
  });
});

describe("claimActivityMissing", () => {
  it("true hanya bila kategori punya pilihan dan aktivitas kosong", () => {
    const choices = [{ id: RAFAKSI, name: "Rafaksi" }];
    expect(claimActivityMissing(choices, null)).toBe(true);
    expect(claimActivityMissing(choices, RAFAKSI)).toBe(false);
    expect(claimActivityMissing([], null)).toBe(false);
    expect(claimActivityMissing(undefined, null)).toBe(false);
  });
});

describe("documentTypesOutsideList", () => {
  it("jenis dokumen berfile di luar daftar, tanpa duplikat; lampiran SKP biasa dilewati", () => {
    expect(
      documentTypesOutsideList(
        ["skp", "nota", "nota", null, "faktur"],
        [{ documentTypeId: "skp", isRequired: true }]
      )
    ).toEqual(["nota", "faktur"]);
  });
});
