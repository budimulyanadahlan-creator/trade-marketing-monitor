import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { claimApprovalReady, optionalDocumentReminder } from "./claim-approval";
import { claimDocumentLists, type ActivityDocument } from "./claim-document-list";
import {
  forwardToFinanceError,
  missingRequiredDocuments,
  submitClaimDirectError,
} from "./claim-flow-route";

/**
 * Aktivitas Klaim Fase 10 (penutup): tabel PRD dari ujung ke ujung.
 *
 * Masukannya isi awal migrasi 104 (yang benar-benar dimuat ke database),
 * harapannya tabel "Dokumen wajib per aktivitas" di PRD. Padanan di database:
 * supabase/tests/111_claim_activity_regression.sql.
 */

const ACTIVITIES = [
  "Add. Discount / Trade Promo",
  "Rafaksi",
  "Incentive Distributor",
  "Incentive Team",
  "Listing",
  "Gondola / Display",
  "Competition",
  "Sample/FOC",
];

/** Satu huruf per aktivitas, urut ACTIVITIES: V wajib, o opsional, - tidak diminta. */
const PRD: [document: string, provider: "pusat" | "cabang", marks: string][] = [
  ["SKP Number", "cabang", "VVVVVVVV"],
  ["Checklist Form (ASM Sign)", "cabang", "VVVVVVVV"],
  ["Surat Pengantar Klaim", "pusat", "VVVVVVVV"],
  ["VAT Document", "pusat", "VoV-VVVV"],
  ["WHT 23", "pusat", "----V---"],
  ["WHT Final 4(2)", "pusat", "-----V--"],
  ["Recap Sell In/Sell Out", "cabang", "VVVV--VV"],
  ["Delivery Note / Surat Jalan", "cabang", "V------V"],
  ["Kwitansi Outlet", "cabang", "-V--VVV-"],
  ["Transfer Slip", "cabang", "---VVV--"],
  ["ID Card & Phone No", "cabang", "---V----"],
  ["Agreement Store", "cabang", "-V--VV--"],
  ["Foto Timestamp", "cabang", "-V--VV-V"],
];

/** Dokumen PRD milik satu aktivitas, disaring menurut penyedia dan sifatnya. */
function prd(activity: string, provider: "pusat" | "cabang" | null, mark: "V" | "o"): string[] {
  const index = ACTIVITIES.indexOf(activity);
  return PRD.filter(
    ([, p, marks]) => (provider === null || p === provider) && marks[index] === mark
  ).map(([document]) => document);
}

function names(list: string): string[] {
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/** Isi awal claim_activity_documents dari migrasi 104, nama dipakai sebagai id. */
function seededDocuments(): ActivityDocument[] {
  const sql = readFileSync(
    join(process.cwd(), "supabase/migrations/104_claim_activities.sql"),
    "utf8"
  );
  const block = sql.slice(
    sql.indexOf("('SKP Number',"),
    sql.indexOf("as x(document, required, optional)")
  );
  return [
    ...block.matchAll(/\('([^']+)',\s*array\[([^\]]*)\],\s*(?:array\[([^\]]*)\]|'\{\}'(?:::text\[\])?)\)/g),
  ].flatMap(([, document, required, optional]) => [
    ...names(required).map((a) => ({
      claim_activity_id: a,
      document_type_id: document,
      is_required: true,
    })),
    ...names(optional ?? "").map((a) => ({
      claim_activity_id: a,
      document_type_id: document,
      is_required: false,
    })),
  ]);
}

const activityDocuments = seededDocuments();

function listFor(activity: string) {
  return claimDocumentLists({
    campaigns: [{ id: "skp", status: "pusat_review", claim_activity_id: activity }],
    activityDocuments,
    items: [],
  }).get("skp")!;
}

/** Dokumen yang kurang; `locked` mengikuti penyedia di PRD bila ada petugas Pusat. */
function missingFor(activity: string, uploaded: string[], hasOfficer: boolean) {
  const provider = new Map(PRD.map(([document, p]) => [document, p]));
  return missingRequiredDocuments(
    listFor(activity).map((d) => ({
      name: d.documentTypeId,
      isRequired: d.isRequired,
      hasFile: uploaded.includes(d.documentTypeId),
      locked: hasOfficer && provider.get(d.documentTypeId) === "pusat",
    }))
  );
}

const invoice = { number: "INV-1", amount: 1_000_000, date: "2026-12-27" };

function forward(missingPusatDocuments: string[]) {
  return forwardToFinanceError({
    actor: { id: "meriana", role: "distributor" },
    campaign: { status: "pusat_review" },
    officerIds: ["meriana"],
    invoice,
    today: "2026-12-27",
    missingPusatDocuments,
  });
}

describe.each(ACTIVITIES)("Aktivitas Klaim %s dari checklist sampai Approve", (activity) => {
  it("daftar dokumennya sama dengan tabel PRD", () => {
    const list = listFor(activity);
    const pick = (required: boolean) =>
      list.filter((d) => d.isRequired === required).map((d) => d.documentTypeId);
    expect(pick(true)).toEqual(prd(activity, null, "V"));
    expect(pick(false)).toEqual(prd(activity, null, "o"));
  });

  it("dokumen Pusat yang wajib menahan Teruskan, dokumen cabang tidak", () => {
    const pusat = prd(activity, "pusat", "V");
    const missing = missingFor(activity, [], true);
    expect(missing).toEqual({ pusat, cabang: prd(activity, "cabang", "V") });
    for (const name of pusat) expect(forward(missing.pusat)).toContain(name);

    const complete = missingFor(activity, pusat, true);
    expect(complete.cabang).toEqual(prd(activity, "cabang", "V"));
    expect(forward(complete.pusat)).toBeNull();
  });

  it("tanpa petugas Pusat semuanya tugas cabang dan tidak menahan Submit Klaim", () => {
    expect(missingFor(activity, [], false)).toEqual({ pusat: [], cabang: prd(activity, null, "V") });
    expect(
      submitClaimDirectError({
        actor: { id: "cabang", role: "distributor" },
        campaign: { status: "approved", is_national: false },
        accessError: null,
        officerIds: [],
        invoice,
        today: "2026-12-27",
      })
    ).toBeNull();
  });

  it("Approve terbuka setelah semua yang wajib di-Accept, dokumen opsional boleh kosong", () => {
    const items = listFor(activity).map((d) => ({
      status: d.isRequired ? ("accepted" as const) : ("pending" as const),
      isRequired: d.isRequired,
      hasFile: d.isRequired,
      revisionRequestedBefore: false,
    }));
    expect(claimApprovalReady(items)).toBe(true);
    for (const index of items.keys()) {
      if (!items[index].isRequired) continue;
      const one = items.map((item, i) => (i === index ? { ...item, status: "pending" as const } : item));
      expect(claimApprovalReady(one)).toBe(false);
    }
  });
});

describe("Isi awal Aktivitas Klaim", () => {
  it("tidak memuat aktivitas atau dokumen di luar PRD", () => {
    expect(new Set(activityDocuments.map((d) => d.claim_activity_id))).toEqual(new Set(ACTIVITIES));
    expect(new Set(activityDocuments.map((d) => d.document_type_id))).toEqual(
      new Set(PRD.map(([document]) => document))
    );
  });

  it("satu-satunya dokumen opsional adalah VAT Rafaksi, dengan pengingat toko non-PKP", () => {
    expect(activityDocuments.filter((d) => !d.is_required)).toEqual([
      { claim_activity_id: "Rafaksi", document_type_id: "VAT Document", is_required: false },
    ]);
    expect(optionalDocumentReminder("VAT Document")).toBe(
      "VAT Document belum ada. Lanjutkan jika toko non-PKP."
    );
  });
});
