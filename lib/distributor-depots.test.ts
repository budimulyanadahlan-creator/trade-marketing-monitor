import { describe, it, expect } from "vitest";
import {
  campaignDepotLabel,
  countActiveDepots,
  depotOptionsForCampaign,
  depotRegionOptions,
  depotsOfDistributor,
  mergeDepotForm,
  campaignDepotFilterOptions,
  depotExportText,
  depotsByCampaign,
  filterCampaignsByDepot,
  joinDepotNames,
} from "./distributor-depots";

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

describe("depotOptionsForCampaign", () => {
  const all = [
    ...depots,
    { id: "5", distributor_id: "induk", region_id: "r-jabar", name: "depo Banjar", is_active: true },
  ];

  it("hanya depo aktif milik distributor + region itu, urut nama", () => {
    expect(depotOptionsForCampaign(all, "induk", "r-jabar").map((d) => d.id)).toEqual(["5", "1"]);
    expect(depotOptionsForCampaign(all, "anak", "r-jatim").map((d) => d.id)).toEqual(["4"]);
    expect(depotOptionsForCampaign(all, "anak", "r-jabar")).toEqual([]);
  });

  it("kosong sebelum distributor atau region dipilih", () => {
    expect(depotOptionsForCampaign(all, "", "r-jabar")).toEqual([]);
    expect(depotOptionsForCampaign(all, "induk", "")).toEqual([]);
  });

  it("depo nonaktif hanya ditawarkan bila sudah terpasang di SKP itu", () => {
    const off = (id: string, name: string, distributor_id = "induk") => ({
      id,
      distributor_id,
      region_id: "r-jabar",
      name,
      is_active: false,
    });
    const master = [...all, off("6", "Depo Tutup"), off("7", "Depo Tutup Lain")];
    const attached = [off("6", "Depo Tutup"), all.find((d) => d.id === "1")!];
    expect(
      depotOptionsForCampaign(master, "induk", "r-jabar", attached).map((d) => d.id)
    ).toEqual(["5", "1", "6"]);
    // Master di halaman hanya memuat depo aktif: yang terpasang tetap ikut.
    expect(depotOptionsForCampaign([], "induk", "r-jabar", attached).map((d) => d.id)).toEqual([
      "1",
      "6",
    ]);
    expect(depotOptionsForCampaign(master, "anak", "r-jabar", attached)).toEqual([]);
  });
});

describe("mergeDepotForm", () => {
  const form = {
    name: "SKP",
    distributor_id: "induk",
    region_id: "r-jabar",
    is_national: false,
    depot_ids: ["1", "5"],
  };

  it("mengosongkan depo saat distributor, region, atau tanda nasional berubah", () => {
    expect(mergeDepotForm(form, { distributor_id: "anak" }).depot_ids).toEqual([]);
    expect(mergeDepotForm(form, { region_id: "r-jatim" }).depot_ids).toEqual([]);
    expect(mergeDepotForm(form, { is_national: true }).depot_ids).toEqual([]);
  });

  it("mempertahankan depo saat isian lain berubah atau nilainya tetap sama", () => {
    expect(mergeDepotForm(form, { name: "Baru" })).toEqual({ ...form, name: "Baru" });
    expect(mergeDepotForm(form, { distributor_id: "induk" }).depot_ids).toEqual(["1", "5"]);
  });

  it("menerima perubahan centang depo", () => {
    expect(mergeDepotForm(form, { depot_ids: ["5"] }).depot_ids).toEqual(["5"]);
  });
});

describe("campaignDepotLabel", () => {
  it("nama dipisah koma urut nama, atau Semua depo bila kosong", () => {
    expect(campaignDepotLabel(["Depo Siantar", "depo Medan"])).toBe("depo Medan, Depo Siantar");
    expect(campaignDepotLabel([])).toBe("Semua depo");
  });
});

describe("depotExportText", () => {
  it("nama urut nama, dipisah koma dan spasi", () => {
    expect(
      depotExportText([{ depot: { name: "Depo Siantar" } }, { depot: null }, { depot: { name: "Depo Medan" } }])
    ).toBe("Depo Medan, Depo Siantar");
  });

  it("kosong bila SKP tidak memilih depo", () => {
    expect(depotExportText([])).toBe("");
  });
});

describe("depo di daftar SKP", () => {
  const medan = { id: "d-medan", name: "Depo Medan" };
  const siantar = { id: "d-siantar", name: "Depo Siantar" };
  const medanB = { id: "d-medan-b", name: "Depo Medan" };
  const skp = (id: string, distributor: string | null, region = "Sumatera") => ({
    id,
    distributor: distributor ? { name: distributor } : null,
    region: { name: region },
  });
  const byCampaign = depotsByCampaign([
    { campaign_id: "multi", depot: siantar },
    { campaign_id: "multi", depot: medan },
    { campaign_id: "satu", depot: medan },
    { campaign_id: "lain", depot: medanB },
    { campaign_id: "tak-dimuat", depot: { id: "x", name: "Depo X" } },
    { campaign_id: "rusak", depot: null },
  ]);
  const campaigns = [skp("multi", "PT A"), skp("satu", "PT A"), skp("lain", "PT B"), skp("kosong", "PT A")];

  it("mengelompokkan depo per SKP", () => {
    expect(byCampaign.multi).toEqual([siantar, medan]);
    expect(byCampaign.kosong).toBeUndefined();
    expect(byCampaign.rusak).toBeUndefined();
  });

  it("menggabungkan nama urut nama; kosong tanpa depo", () => {
    expect(joinDepotNames(["Depo Siantar", "Depo Medan"])).toBe("Depo Medan, Depo Siantar");
    expect(joinDepotNames([])).toBe("");
  });

  it("pilihan filter hanya depo dari SKP yang dimuat, tanpa ganda, berlabel distributor", () => {
    expect(campaignDepotFilterOptions(campaigns, byCampaign)).toEqual([
      { id: "d-medan", label: "Depo Medan — PT A" },
      { id: "d-medan-b", label: "Depo Medan — PT B" },
      { id: "d-siantar", label: "Depo Siantar — PT A" },
    ]);
    expect(campaignDepotFilterOptions([skp("kosong", "PT A")], byCampaign)).toEqual([]);
  });

  it("depo senama di distributor yang sama dibedakan dengan region", () => {
    const list = [skp("satu", "PT A", "Sumatera"), skp("lain", "PT A", "West Java")];
    expect(campaignDepotFilterOptions(list, byCampaign).map((o) => o.label)).toEqual([
      "Depo Medan — PT A (Sumatera)",
      "Depo Medan — PT A (West Java)",
    ]);
  });

  it("filter memuat SKP multi-depo dan membuang SKP tanpa depo", () => {
    const ids = (depotId: string) =>
      filterCampaignsByDepot(campaigns, byCampaign, depotId).map((c) => c.id);
    expect(ids("d-medan")).toEqual(["multi", "satu"]);
    expect(ids("d-siantar")).toEqual(["multi"]);
    expect(ids("")).toEqual(["multi", "satu", "lain", "kosong"]);
  });
});
