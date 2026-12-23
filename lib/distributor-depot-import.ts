/**
 * Impor daftar depo awal (plans/plan-depo-skp.md, Fase 3): membaca baris berkas
 * dan mengelompokkannya menjadi akan dibuat / sudah ada / tidak cocok.
 *
 * Murni, tanpa I/O. Dipakai scripts/import-distributor-depots.mjs.
 */

import { isDepotRegion, type DepotListRow, type DepotRegion } from "@/lib/distributor-depots";

/** rowNumber = nomor baris seperti terlihat di Excel (judul kolom biasanya baris 1). */
export type DepotImportRow = {
  rowNumber: number;
  distributor: string;
  region: string;
  name: string;
};

export type DepotToCreate = DepotImportRow & { distributor_id: string; region_id: string };

export type DepotAlreadyThere = DepotImportRow & {
  /** Baris sebelumnya di berkas yang sama; null bila depo sudah ada di Master Data. */
  duplicateOfRow: number | null;
  /** Depo di Master Data berstatus nonaktif; impor tidak mengaktifkannya kembali. */
  inactive: boolean;
};

export type DepotUnmatched = DepotImportRow & { reasons: string[] };

export type DepotImportPlan = {
  toCreate: DepotToCreate[];
  existing: DepotAlreadyThere[];
  unmatched: DepotUnmatched[];
};

/** Sama dengan indeks unik di migrasi 097: huruf kecil, tanpa spasi tepi. */
const normalize = (value: string) => value.trim().toLowerCase();

const depotKey = (distributorId: string, regionId: string, name: string) =>
  JSON.stringify([distributorId, regionId, normalize(name)]);

function matchByName<T extends { name: string }>(
  label: string,
  value: string,
  candidates: T[]
): { match: T } | { reason: string } {
  if (!normalize(value)) return { reason: `${label} kosong` };
  const matches = candidates.filter((c) => normalize(c.name) === normalize(value));
  if (matches.length === 0) return { reason: `${label} "${value.trim()}" tidak ada di Master Data` };
  if (matches.length > 1) {
    return { reason: `${label} "${value.trim()}" cocok dengan lebih dari satu data di Master Data` };
  }
  return { match: matches[0] };
}

export function planDepotImport(input: {
  rows: DepotImportRow[];
  distributors: { id: string; name: string }[];
  regions: DepotRegion[];
  existing: Pick<DepotListRow, "distributor_id" | "region_id" | "name" | "is_active">[];
}): DepotImportPlan {
  const plan: DepotImportPlan = { toCreate: [], existing: [], unmatched: [] };
  const stored = new Map(
    input.existing.map((d) => [depotKey(d.distributor_id, d.region_id, d.name), d])
  );
  const plannedRow = new Map<string, number>();

  for (const row of input.rows) {
    const distributor = matchByName("Distributor", row.distributor, input.distributors);
    const region = matchByName("Region", row.region, input.regions);
    const reasons: string[] = [];
    if ("reason" in distributor) reasons.push(distributor.reason);
    if ("reason" in region) reasons.push(region.reason);
    else if (!isDepotRegion(region.match)) {
      reasons.push(`Region "${region.match.name}" tidak bisa dipakai untuk depo (National atau nonaktif)`);
    }
    if (!row.name.trim()) reasons.push("Nama depo kosong");

    if (reasons.length > 0 || "reason" in distributor || "reason" in region) {
      plan.unmatched.push({ ...row, reasons });
      continue;
    }

    const matched: DepotImportRow = {
      rowNumber: row.rowNumber,
      distributor: distributor.match.name,
      region: region.match.name,
      name: row.name.trim(),
    };
    const key = depotKey(distributor.match.id, region.match.id, row.name);
    const storedDepot = stored.get(key);
    const duplicateOfRow = plannedRow.get(key) ?? null;
    if (storedDepot || duplicateOfRow !== null) {
      plan.existing.push({
        ...matched,
        duplicateOfRow,
        inactive: storedDepot ? !storedDepot.is_active : false,
      });
      continue;
    }

    plannedRow.set(key, row.rowNumber);
    plan.toCreate.push({
      ...matched,
      distributor_id: distributor.match.id,
      region_id: region.match.id,
    });
  }
  return plan;
}

const NAME_HEADERS = ["nama depo", "depo"];

/**
 * Isi sheet (baris × kolom, mulai dari baris 1) menjadi baris impor. Baris
 * judul dicari menurut nama kolomnya, jadi judul berkas di atasnya dan kolom
 * lain (mis. "No") boleh ada. Baris yang ketiga kolomnya kosong dilewati.
 */
export function readDepotRows(sheet: unknown[][]): DepotImportRow[] {
  const cell = (cells: unknown[], index: number) => String(cells[index] ?? "").trim();

  for (let h = 0; h < sheet.length; h++) {
    const headers = Array.from(sheet[h], (value) => normalize(String(value ?? "")));
    const distributorCol = headers.indexOf("distributor");
    const regionCol = headers.indexOf("region");
    const nameCol = headers.findIndex((header) => NAME_HEADERS.includes(header));
    if (distributorCol < 0 || regionCol < 0 || nameCol < 0) continue;

    return sheet
      .map((cells, index) => ({
        rowNumber: index + 1,
        distributor: cell(cells, distributorCol),
        region: cell(cells, regionCol),
        name: cell(cells, nameCol),
      }))
      .slice(h + 1)
      .filter((row) => row.distributor || row.region || row.name);
  }
  throw new Error("Baris judul tidak ditemukan. Berkas harus punya kolom: Distributor, Region, Nama Depo.");
}
