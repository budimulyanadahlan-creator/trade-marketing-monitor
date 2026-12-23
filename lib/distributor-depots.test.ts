import { describe, it, expect } from "vitest";
import { countActiveDepots, depotRegionOptions, depotsOfDistributor } from "./distributor-depots";

const regions = [
  { id: "r-jabar", name: "West Java", is_active: true },
  { id: "r-nas", name: "National", is_active: true },
  { id: "r-lama", name: "Region Lama", is_active: false },
  { id: "r-jatim", name: "East Java", is_active: true },
];

const depots = [
  { id: "1", distributor_id: "induk", region_id: "r-jabar", name: "Depo Bogor", is_active: true },
  { id: "2", distributor_id: "induk", region_id: "r-jabar", name: "depo Bandung", is_active: false },
  { id: "3", distributor_id: "induk", region_id: "r-jatim", name: "Depo Surabaya", is_active: true },
  { id: "4", distributor_id: "anak", region_id: "r-jatim", name: "Depo Malang", is_active: true },
];

describe("depotsOfDistributor", () => {
  it("hanya memuat depo milik persis perusahaan itu, urut region lalu nama", () => {
    expect(depotsOfDistributor(depots, regions, "induk").map((d) => [d.region_name, d.name])).toEqual([
      ["East Java", "Depo Surabaya"],
      ["West Java", "depo Bandung"],
      ["West Java", "Depo Bogor"],
    ]);
    expect(depotsOfDistributor(depots, regions, "anak").map((d) => d.id)).toEqual(["4"]);
  });
});

describe("countActiveDepots", () => {
  it("menghitung depo aktif saja per distributor", () => {
    const counts = countActiveDepots(depots);
    expect(counts.get("induk")).toBe(2);
    expect(counts.get("anak")).toBe(1);
    expect(counts.get("lain")).toBeUndefined();
  });
});

describe("depotRegionOptions", () => {
  it("hanya region aktif, tanpa National, urut nama", () => {
    expect(depotRegionOptions(regions).map((r) => r.name)).toEqual(["East Java", "West Java"]);
  });
});
