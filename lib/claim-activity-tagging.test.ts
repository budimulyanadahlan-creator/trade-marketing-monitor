import { describe, expect, it } from "vitest";
import {
  findTaggingGaps,
  planChildSync,
  planTaggingApply,
  planTaggingPreview,
  readTaggingApproval,
  readTaggingDecisions,
  suggestClaimActivity,
  type TaggingCampaign,
  type TaggingDecision,
} from "./claim-activity-tagging";

const ADD = "Add. Discount / Trade Promo";
const options = {
  tpf: [
    { id: "a-add", name: ADD },
    { id: "a-raf", name: "Rafaksi" },
    { id: "a-comp", name: "Competition" },
  ],
  tt: [
    { id: "a-add", name: ADD },
    { id: "a-raf", name: "Rafaksi" },
  ],
  foc: [{ id: "a-foc", name: "Sample/FOC" }],
};

const skp = (over: Partial<TaggingCampaign> = {}): TaggingCampaign => ({
  id: "c1",
  skp_number: "0001/WWI/12/2026",
  name: "Rafraksi - AEON - National",
  mechanism: "",
  status: "approved",
  parent_campaign_id: null,
  promotion_category_id: "tpf",
  claim_activity_id: null,
  distributor_name: "Esham Dima",
  ...over,
});

const suggest = (name: string, mechanism = "", distributor_name: string | null = null) =>
  suggestClaimActivity({ name, mechanism, distributor_name });

describe("suggestClaimActivity", () => {
  it.each(["Surat Promosi Rafaksi November", "RAFRAKSI - AEON", "SKP refaksi Bilka"])(
    "%s → Rafaksi tanpa keraguan",
    (name) => {
      expect(suggest(name)).toMatchObject({ activityName: "Rafaksi", doubts: [] });
    }
  );

  it.each(["Ekstra Trade Promo - Toko Laksana", "Disc On Faktur - Brastagi Group", "Referensi harga KKV"])(
    "%s → Add. Discount tanpa keraguan",
    (name) => {
      expect(suggest(name)).toMatchObject({ activityName: ADD, doubts: [] });
    }
  );

  it("rafaksi hanya di mekanisme → meragukan, usulan Add. Discount", () => {
    const s = suggest("Ria Swalayan Sedati", "Klaim rafaksi 10%");
    expect(s.activityName).toBe(ADD);
    expect(s.doubts).toHaveLength(1);
    expect(s.doubts[0]).toContain("mekanisme");
  });

  it.each(["Diskon tanpa rafaksi Toko A", "Promo non-rafaksi", "Diskon tidak termasuk biaya refaksi"])(
    "%s → meragukan, bukan Rafaksi",
    (name) => {
      const s = suggest(name);
      expect(s.activityName).toBe(ADD);
      expect(s.doubts).toHaveLength(1);
    }
  );

  it.each(["07 Raf Nov '26 Mitra Mart", "09_Raf_Dec '26 Mitra Mart", "Surat Promosi Rafakasi Bilka"])(
    "singkatan atau salah ketik (%s) → meragukan, usulan Rafaksi",
    (name) => {
      const s = suggest(name);
      expect(s.activityName).toBe("Rafaksi");
      expect(s.doubts).toHaveLength(1);
    }
  );

  it.each(["3333333333", "0108/ASM/WWI/MNH/IX/2026", "No. 12/ASM/WWI/2026"])(
    "%s → meragukan karena hanya nomor surat",
    (name) => {
      expect(suggest(name).doubts.join()).toContain("nomor surat");
    }
  );

  it.each(["0132/ASM/WWI/MNH/X/2026 Promo Khusus Toko Anto", "AVIA", "EUK_002_Prog Strata Disc"])(
    "%s bukan sekadar nomor surat",
    (name) => {
      expect(suggest(name).doubts).toEqual([]);
    }
  );

  it("contoh/demo dikenali dari nama maupun distributornya", () => {
    expect(suggest("Contoh SKP Refaksi").doubts).toHaveLength(1);
    expect(suggest("TUTORIAL DEMO 3 - User Guide (jangan dihapus)").doubts).toHaveLength(1);
    expect(suggest("Rafaksi Oktober", "", "DEMO Distributor Pusat (jangan dipakai)").doubts).toHaveLength(1);
    expect(suggest("Rafaksi Demokrasi Mart").doubts).toEqual([]);
  });

  it("menyebut semua keraguan sekaligus", () => {
    expect(suggest("3333333333", "contoh rafaksi").doubts).toHaveLength(2);
  });
});

describe("planTaggingPreview", () => {
  it("hanya mengusulkan SKP berjalan yang kategorinya punya beberapa aktivitas dan belum terisi", () => {
    const plan = planTaggingPreview({
      options,
      campaigns: [
        skp({ id: "raf" }),
        skp({ id: "approval", status: "approved_l2", promotion_category_id: "tt" }),
        skp({ id: "ragu", name: "3333333333" }),
        skp({ id: "terisi", claim_activity_id: "a-add" }),
        skp({ id: "finance", status: "claim_submitted" }),
        skp({ id: "draft", status: "draft" }),
        skp({ id: "ditolak", status: "rejected" }),
        skp({ id: "batal", status: "cancelled" }),
        skp({ id: "turunan", parent_campaign_id: "raf" }),
        skp({ id: "foc", promotion_category_id: "foc", claim_activity_id: "a-foc" }),
        skp({ id: "posm", promotion_category_id: "posm" }),
        skp({ id: "tanpa-kategori", promotion_category_id: null, status: "draft" }),
      ],
    });
    expect(plan.clear.map((r) => r.campaign.id)).toEqual(["raf", "approval"]);
    expect(plan.doubtful.map((r) => r.campaign.id)).toEqual(["ragu"]);
    expect(plan.clear[0].childCount).toBe(1);
    expect(plan.clear[1].childCount).toBe(0);
    expect(plan.excluded).toEqual({ alreadyTagged: 1, atFinance: 1, notRunning: 3, children: 1 });
  });

  it("usulan yang tidak ditawarkan kategorinya masuk meragukan tanpa usulan", () => {
    const plan = planTaggingPreview({
      options: { tpf: options.tpf.filter((o) => o.name !== "Rafaksi") },
      campaigns: [skp()],
    });
    expect(plan.clear).toEqual([]);
    expect(plan.doubtful[0].activityName).toBeNull();
  });
});

const sheet = (...rows: unknown[][]) => [
  ["Keputusan", "No. SKP", "Nama SKP", "ID SKP (jangan diubah)"],
  ...rows,
];

describe("readTaggingDecisions", () => {
  it("membaca menurut judul kolom dan mempertahankan nomor baris Excel", () => {
    expect(
      readTaggingDecisions("Usulan", [
        ["Judul"],
        ...sheet([" Rafaksi ", "0001", "A", "c1"], [], ["", null, "B", "c2"]),
      ])
    ).toEqual([
      { sheet: "Usulan", rowNumber: 3, id: "c1", skpNumber: "0001", name: "A", decision: "Rafaksi" },
      { sheet: "Usulan", rowNumber: 5, id: "c2", skpNumber: "", name: "B", decision: "" },
    ]);
  });

  it("menolak lembar tanpa kolom yang dibutuhkan", () => {
    expect(() => readTaggingDecisions("Usulan", [["No. SKP", "Nama SKP"]])).toThrow(/Usulan.*Keputusan/);
  });

  it("baris berkeputusan yang ID-nya terhapus tetap terbaca, supaya dilaporkan", () => {
    expect(readTaggingDecisions("Usulan", sheet(["Rafaksi", "0001", "A", ""]))).toHaveLength(1);
  });
});

describe("readTaggingApproval", () => {
  it("terisi hanya bila nama penyetuju ada", () => {
    expect(readTaggingApproval([["Petunjuk"], ["Disetujui oleh", " Budi "]])).toBe("Budi");
    expect(readTaggingApproval([["Disetujui oleh", ""]])).toBeNull();
    expect(readTaggingApproval([["Petunjuk"]])).toBeNull();
  });
});

const decide = (over: Partial<TaggingDecision> = {}): TaggingDecision => ({
  sheet: "Usulan",
  rowNumber: 2,
  id: "c1",
  skpNumber: "0001/WWI/12/2026",
  name: "Rafraksi - AEON - National",
  decision: "Rafaksi",
  ...over,
});

const apply = (decisions: TaggingDecision[], campaigns = [skp()]) =>
  planTaggingApply({ decisions, campaigns, options });

describe("planTaggingApply", () => {
  it("memakai keputusan Excel, bukan usulan otomatis", () => {
    const plan = apply([decide({ decision: "competition" })]);
    expect(plan.toApply).toMatchObject([{ id: "c1", activityId: "a-comp", activityName: "Competition" }]);
    expect(plan.problems).toEqual([]);
  });

  it("keputusan kosong tidak diterapkan", () => {
    const plan = apply([decide({ decision: "" })]);
    expect(plan.toApply).toEqual([]);
    expect(plan.undecided).toHaveLength(1);
  });

  it("aman dijalankan ulang: yang sudah terisi dilewati, termasuk bila isinya berbeda", () => {
    expect(apply([decide()], [skp({ claim_activity_id: "a-raf" })])).toMatchObject({
      toApply: [],
      problems: [],
      skipped: [{ reason: "sudah terisi" }],
    });
    const other = apply([decide()], [skp({ claim_activity_id: "a-add" })]);
    expect(other.toApply).toEqual([]);
    expect(other.skipped[0].reason).toContain(ADD);
  });

  it.each(["claim_submitted", "claim_verified", "ready_to_pay", "paid", "completed"])(
    "klaim di Finance (%s) dilewati",
    (status) => {
      const plan = apply([decide()], [skp({ status })]);
      expect(plan.toApply).toEqual([]);
      expect(plan.skipped[0].reason).toContain("Finance");
    }
  );

  it("SKP yang kini Ditolak atau Dibatalkan dilewati", () => {
    expect(apply([decide()], [skp({ status: "rejected" })]).skipped).toHaveLength(1);
    expect(apply([decide()], [skp({ status: "cancelled" })]).skipped).toHaveLength(1);
  });

  it.each([
    ["ID tidak ada di database", [decide({ id: "x" })], undefined],
    ["aktivitas tidak dikenal", [decide({ decision: "Rafaksii" })], undefined],
    ["aktivitas bukan pilihan kategorinya", [decide({ decision: "Competition" })], [skp({ promotion_category_id: "tt" })]],
    ["nomor SKP tidak cocok dengan ID (kolom tergeser)", [decide({ skpNumber: "0002/WWI/12/2026" })], undefined],
    ["nama tidak cocok dengan ID (kolom tergeser)", [decide({ name: "Lain" })], undefined],
    ["klaim turunan", [decide()], [skp({ parent_campaign_id: "p" })]],
  ])("%s → masalah, tidak diterapkan", (_label, decisions, campaigns) => {
    const plan = apply(decisions, campaigns);
    expect(plan.toApply).toEqual([]);
    expect(plan.problems).toHaveLength(1);
  });

  it("SKP yang muncul dua kali tidak diterapkan sama sekali", () => {
    const plan = apply([decide(), decide({ sheet: "Meragukan", decision: ADD })]);
    expect(plan.toApply).toEqual([]);
    expect(plan.problems).toHaveLength(2);
  });

  it("melaporkan SKP yang perlu ditandai tetapi tidak ada di Excel", () => {
    const plan = apply([decide()], [skp(), skp({ id: "baru" })]);
    expect(plan.notInFile.map((c) => c.id)).toEqual(["baru"]);
  });
});

describe("planChildSync", () => {
  it("menyamakan turunan yang berbeda dan belum sampai Finance", () => {
    const child = (id: string, over: Partial<TaggingCampaign>) =>
      skp({ id, parent_campaign_id: "p", ...over });
    const { toSync, atFinance } = planChildSync({
      parentIds: new Set(["p"]),
      campaigns: [
        skp({ id: "p", claim_activity_id: "a-raf" }),
        child("kosong", {}),
        child("beda", { claim_activity_id: "a-add" }),
        child("sama", { claim_activity_id: "a-raf" }),
        child("finance", { status: "claim_submitted" }),
        skp({ id: "p2", claim_activity_id: "a-raf" }),
        skp({ id: "bukan-di-excel", parent_campaign_id: "p2" }),
      ],
    });
    expect(toSync.map((t) => [t.id, t.activityId])).toEqual([
      ["kosong", "a-raf"],
      ["beda", "a-raf"],
    ]);
    expect(atFinance.map((c) => c.id)).toEqual(["finance"]);
  });

  it("induk yang masih kosong tidak mengosongkan turunannya", () => {
    const { toSync } = planChildSync({
      parentIds: new Set(["p"]),
      campaigns: [skp({ id: "p" }), skp({ id: "k", parent_campaign_id: "p", claim_activity_id: "a-raf" })],
    });
    expect(toSync).toEqual([]);
  });
});

describe("findTaggingGaps", () => {
  it("menghitung semua kategori beraktivitas, termasuk klaim turunan, kecuali yang memang tidak punya", () => {
    const gaps = findTaggingGaps({
      options,
      campaigns: [
        skp({ id: "kosong" }),
        skp({ id: "foc-kosong", promotion_category_id: "foc" }),
        skp({ id: "isi", claim_activity_id: "a-raf" }),
        skp({ id: "turunan-kosong", parent_campaign_id: "isi" }),
        skp({ id: "turunan-finance", parent_campaign_id: "isi", status: "claim_submitted" }),
        skp({ id: "posm", promotion_category_id: "posm" }),
        skp({ id: "draft", status: "draft" }),
      ],
    });
    expect(gaps.missing.map((c) => c.id)).toEqual(["kosong", "foc-kosong", "turunan-kosong"]);
    expect(gaps.mismatchedChildren.map((c) => c.id)).toEqual(["turunan-kosong"]);
    expect(gaps.atFinance.map((c) => c.id)).toEqual(["turunan-finance"]);
    expect(gaps.withoutActivityCategory).toBe(1);
  });
});
