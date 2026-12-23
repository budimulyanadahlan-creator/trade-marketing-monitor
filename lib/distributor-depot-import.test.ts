import { describe, it, expect } from "vitest";
import { planDepotImport, readDepotRows, type DepotImportRow } from "./distributor-depot-import";

const distributors = [
  { id: "d-arta", name: "Arta Jaya" },
  { id: "d-esham", name: "Esham Dima" },
];
const regions = [
  { id: "r-jabar", name: "West Java", is_active: true },
  { id: "r-jatim", name: "East Java", is_active: true },
  { id: "r-nas", name: "National", is_active: true },
  { id: "r-lama", name: "Region Lama", is_active: false },
];

const row = (
  rowNumber: number,
  distributor: string,
  region: string,
  name: string
): DepotImportRow => ({ rowNumber, distributor, region, name });

const plan = (
  rows: DepotImportRow[],
  existing: Parameters<typeof planDepotImport>[0]["existing"] = []
) => planDepotImport({ rows, distributors, regions, existing });

describe("planDepotImport", () => {
  it("mencocokkan tanpa membedakan huruf besar/kecil dan spasi tepi", () => {
    const result = plan([row(2, " ARTA jaya ", "west java", "  Depo Bogor ")]);
    expect(result.toCreate).toEqual([
      {
        rowNumber: 2,
        distributor_id: "d-arta",
        region_id: "r-jabar",
        name: "Depo Bogor",
        distributor: "Arta Jaya",
        region: "West Java",
      },
    ]);
    expect(result.existing).toEqual([]);
    expect(result.unmatched).toEqual([]);
  });

  it("melewati dan melaporkan nama yang mirip tetapi tidak persis, dengan nomor baris", () => {
    const result = plan([
      row(2, "Arta", "West Java", "Depo Bogor"),
      row(3, "Arta  Jaya", "West Java", "Depo Bogor"),
      row(4, "Arta Jaya", "Jawa Barat", "Depo Bogor"),
      row(5, "PT X", "Y", "Depo Bogor"),
    ]);
    expect(result.toCreate).toEqual([]);
    expect(result.unmatched.map((u) => [u.rowNumber, u.reasons.length])).toEqual([
      [2, 1],
      [3, 1],
      [4, 1],
      [5, 2],
    ]);
    expect(result.unmatched[0].reasons[0]).toContain("Distributor");
    expect(result.unmatched[2].reasons[0]).toContain("Region");
  });

  it("menolak sel kosong, region National, dan region nonaktif", () => {
    const result = plan([
      row(2, "", "West Java", "Depo A"),
      row(3, "Arta Jaya", " ", "Depo A"),
      row(4, "Arta Jaya", "West Java", "  "),
      row(5, "Arta Jaya", "National", "Depo A"),
      row(6, "Arta Jaya", "Region Lama", "Depo A"),
    ]);
    expect(result.toCreate).toEqual([]);
    expect(result.unmatched.map((u) => u.rowNumber)).toEqual([2, 3, 4, 5, 6]);
  });

  it("tidak menebak bila satu nama cocok dengan dua distributor", () => {
    const result = planDepotImport({
      rows: [row(2, "arta jaya", "West Java", "Depo A")],
      distributors: [...distributors, { id: "d-ganda", name: "ARTA JAYA " }],
      regions,
      existing: [],
    });
    expect(result.toCreate).toEqual([]);
    expect(result.unmatched[0].reasons[0]).toContain("lebih dari satu");
  });

  it("baris ganda di berkas hanya menghasilkan satu depo", () => {
    const result = plan([
      row(2, "Arta Jaya", "West Java", "Depo Bogor"),
      row(3, "arta jaya", "WEST JAVA", " depo bogor "),
      row(4, "Arta Jaya", "East Java", "Depo Bogor"),
      row(5, "Esham Dima", "West Java", "Depo Bogor"),
    ]);
    expect(result.toCreate.map((r) => r.rowNumber)).toEqual([2, 4, 5]);
    expect(result.existing).toEqual([expect.objectContaining({ rowNumber: 3, duplicateOfRow: 2 })]);
  });

  it("menjalankan ulang berkas yang sama tidak membuat depo baru, termasuk yang nonaktif", () => {
    const rows = [
      row(2, "Arta Jaya", "West Java", "Depo Bogor"),
      row(3, "Arta Jaya", "West Java", "Depo Bandung"),
    ];
    const stored = plan(rows).toCreate.map(({ distributor_id, region_id, name }, i) => ({
      distributor_id,
      region_id,
      name,
      is_active: i === 0,
    }));
    const rerun = plan(rows, stored);
    expect(rerun.toCreate).toEqual([]);
    expect(rerun.existing.map((e) => [e.rowNumber, e.duplicateOfRow, e.inactive])).toEqual([
      [2, null, false],
      [3, null, true],
    ]);
  });
});

describe("readDepotRows", () => {
  it("membaca kolom menurut judulnya, melewati baris kosong, dan menjaga nomor baris Excel", () => {
    expect(
      readDepotRows([
        ["Daftar depo 2026"],
        [],
        ["No", " REGION", "Distributor ", "Nama Depo"],
        [1, "West Java", "Arta Jaya", "Depo Bogor"],
        ["", "", "", " "],
        [2, "East Java", "Esham Dima", 88],
        [3, "East Java", "Esham Dima"],
      ])
    ).toEqual([
      { rowNumber: 4, distributor: "Arta Jaya", region: "West Java", name: "Depo Bogor" },
      { rowNumber: 6, distributor: "Esham Dima", region: "East Java", name: "88" },
      { rowNumber: 7, distributor: "Esham Dima", region: "East Java", name: "" },
    ]);
  });

  it("gagal dengan pesan jelas bila judul kolom tidak lengkap", () => {
    expect(() => readDepotRows([["Distributor", "Region"], ["Arta Jaya", "West Java"]])).toThrow(
      /Distributor, Region, Nama Depo/
    );
  });
});
