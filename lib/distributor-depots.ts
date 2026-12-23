/**
 * Master depo (plans/prd-depo-skp.md). Depo = cabang/gudang milik persis satu
 * perusahaan distributor di satu region; depo induk tidak diwariskan ke anak.
 *
 * Murni, tanpa I/O. Padanan di database: migrasi 097 (master) dan 099 (depo SKP).
 */

import { isNationalRegionName } from "./national-skp";
import type { DistributorDepotRow, RegionRow } from "@/types/database";

export type DepotListRow = Pick<
  DistributorDepotRow,
  "id" | "distributor_id" | "region_id" | "name" | "is_active"
>;
export type DepotRegion = Pick<RegionRow, "id" | "name" | "is_active">;

const compareNames = (a: string, b: string) => a.localeCompare(b, "id", { sensitivity: "base" });

export function depotsOfDistributor(
  depots: DepotListRow[],
  regions: DepotRegion[],
  distributorId: string
): (DepotListRow & { region_name: string })[] {
  const regionName = new Map(regions.map((r) => [r.id, r.name]));
  return depots
    .filter((d) => d.distributor_id === distributorId)
    .map((d) => ({ ...d, region_name: regionName.get(d.region_id) ?? "—" }))
    .sort((a, b) => compareNames(a.region_name, b.region_name) || compareNames(a.name, b.name));
}

export function countActiveDepots(depots: DepotListRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const d of depots) {
    if (d.is_active) counts.set(d.distributor_id, (counts.get(d.distributor_id) ?? 0) + 1);
  }
  return counts;
}

export function isDepotRegion(region: Pick<RegionRow, "name" | "is_active">): boolean {
  return region.is_active && !isNationalRegionName(region.name);
}

export function depotRegionOptions(regions: DepotRegion[]): DepotRegion[] {
  return regions.filter(isDepotRegion).sort((a, b) => compareNames(a.name, b.name));
}

/**
 * Pilihan depo di form SKP: depo aktif milik persis distributor + region SKP,
 * ditambah depo yang sudah terpasang di SKP itu (`attached`) walau nonaktif.
 */
export function depotOptionsForCampaign(
  depots: DepotListRow[],
  distributorId: string,
  regionId: string,
  attached: DepotListRow[] = []
): DepotListRow[] {
  const attachedIds = new Set(attached.map((d) => d.id));
  return [...depots.filter((d) => d.is_active && !attachedIds.has(d.id)), ...attached]
    .filter((d) => d.distributor_id === distributorId && d.region_id === regionId)
    .sort((a, b) => compareNames(a.name, b.name));
}

type DepotFormScope = {
  distributor_id: string;
  region_id: string;
  is_national: boolean;
  depot_ids: string[];
};

/**
 * Menggabungkan perubahan isian form SKP. Pilihan depo dikosongkan bila
 * distributor, region, atau tanda nasional benar-benar berubah, supaya depo
 * milik distributor/region lama tidak ikut tersimpan.
 */
export function mergeDepotForm<T extends DepotFormScope>(prev: T, patch: Partial<T>): T {
  const next = { ...prev, ...patch };
  const scopeChanged =
    next.distributor_id !== prev.distributor_id ||
    next.region_id !== prev.region_id ||
    next.is_national !== prev.is_national;
  return scopeChanged ? { ...next, depot_ids: [] } : next;
}

/** Kolom untuk membaca depo sebuah SKP dari campaign_depots. */
export const CAMPAIGN_DEPOTS_SELECT =
  "depot:distributor_depots(id, distributor_id, region_id, name, is_active)";
export type CampaignDepotJoin = { depot: DepotListRow | null };

export function attachedDepotsFromRows(rows: CampaignDepotJoin[]): DepotListRow[] {
  return rows.flatMap((r) => (r.depot ? [r.depot] : []));
}

/** Nama depo urut nama, dipisah koma; kosong bila SKP tidak memilih depo. */
export function joinDepotNames(names: string[]): string {
  return [...names].sort(compareNames).join(", ");
}

/** Isi kolom Depo di export Excel SKP; sel kosong bila SKP tidak memilih depo. */
export function depotExportText(rows: { depot: { name: string } | null }[]): string {
  return joinDepotNames(rows.flatMap((r) => (r.depot ? [r.depot.name] : [])));
}

/** Teks baris Depo di detail SKP; tanpa depo = berlaku untuk semua depo. */
export function campaignDepotLabel(names: string[]): string {
  return joinDepotNames(names) || "Semua depo";
}

/** Kolom untuk membaca depo banyak SKP sekaligus (daftar SKP). */
export const CAMPAIGN_LIST_DEPOTS_SELECT =
  "campaign_id, depot:distributor_depots(id, name)";
export type CampaignListDepot = Pick<DistributorDepotRow, "id" | "name">;
export type DepotsByCampaign = Record<string, CampaignListDepot[]>;

export function depotsByCampaign(
  rows: { campaign_id: string; depot: CampaignListDepot | null }[]
): DepotsByCampaign {
  const out: DepotsByCampaign = {};
  for (const { campaign_id, depot } of rows) {
    if (depot) (out[campaign_id] ??= []).push(depot);
  }
  return out;
}

/**
 * Pilihan filter Depo: hanya depo yang dipakai SKP di daftar yang dimuat.
 * Distributor dan region depo selalu sama dengan SKP-nya (migrasi 099), jadi
 * labelnya diambil dari SKP. Region ditulis hanya untuk membedakan depo senama
 * milik distributor yang sama.
 */
export function campaignDepotFilterOptions(
  campaigns: {
    id: string;
    distributor: { name: string } | null;
    region: { name: string } | null;
  }[],
  byCampaign: DepotsByCampaign
): { id: string; label: string }[] {
  const options = new Map<string, { label: string; region: string }>();
  for (const c of campaigns) {
    for (const d of byCampaign[c.id] ?? []) {
      options.set(d.id, {
        label: `${d.name} — ${c.distributor?.name ?? "—"}`,
        region: c.region?.name ?? "—",
      });
    }
  }
  const labelCounts = new Map<string, number>();
  for (const { label } of options.values()) {
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  return [...options]
    .map(([id, { label, region }]) => ({
      id,
      label: labelCounts.get(label)! > 1 ? `${label} (${region})` : label,
    }))
    .sort((a, b) => compareNames(a.label, b.label));
}

/** SKP yang memuat depo itu; SKP tanpa depo tidak ikut. Kosong = tanpa filter. */
export function filterCampaignsByDepot<T extends { id: string }>(
  campaigns: T[],
  byCampaign: DepotsByCampaign,
  depotId: string
): T[] {
  if (!depotId) return campaigns;
  return campaigns.filter((c) => byCampaign[c.id]?.some((d) => d.id === depotId));
}
