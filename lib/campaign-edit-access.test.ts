import { describe, expect, it } from "vitest";
import { canEditCampaignDraft, isSalesRegionPeer } from "./campaign-edit-access";

const REGION = "r-ejb";
const asm = { id: "asm", role: "user", region_id: REGION, department_name: "Sales" };
const rejectedByAss = { status: "rejected", created_by: "ass", region_id: REGION };

describe("canEditCampaignDraft", () => {
  it("pembuat selalu boleh mengedit draft/rejected miliknya", () => {
    expect(canEditCampaignDraft({ ...rejectedByAss, created_by: "asm" }, asm)).toBe(true);
    expect(
      canEditCampaignDraft({ status: "draft", created_by: "x", region_id: null }, { ...asm, id: "x", region_id: null, department_name: null })
    ).toBe(true);
  });

  it("ASM boleh mengedit SKP ditolak buatan ASS di region yang sama", () => {
    expect(canEditCampaignDraft(rejectedByAss, asm)).toBe(true);
    expect(canEditCampaignDraft({ ...rejectedByAss, status: "draft" }, asm)).toBe(true);
  });

  it("status selain draft/rejected tidak bisa diedit siapa pun", () => {
    for (const status of ["submitted", "approved", "paid"]) {
      expect(canEditCampaignDraft({ ...rejectedByAss, status, created_by: "asm" }, asm)).toBe(false);
    }
  });

  it("region berbeda, non-Sales, atau bukan role user tidak boleh", () => {
    expect(canEditCampaignDraft({ ...rejectedByAss, region_id: "r-other" }, asm)).toBe(false);
    expect(canEditCampaignDraft(rejectedByAss, { ...asm, department_name: "Marketing" })).toBe(false);
    expect(canEditCampaignDraft(rejectedByAss, { ...asm, role: "manager" })).toBe(false);
    expect(canEditCampaignDraft(rejectedByAss, { ...asm, role: "admin" })).toBe(false);
    expect(canEditCampaignDraft(rejectedByAss, { ...asm, region_id: null })).toBe(false);
  });
});

describe("isSalesRegionPeer", () => {
  it("tidak cocok bila SKP tanpa region", () => {
    expect(isSalesRegionPeer({ region_id: null }, { ...asm, region_id: null })).toBe(false);
  });
  it("nama departemen tidak peka huruf besar", () => {
    expect(isSalesRegionPeer({ region_id: REGION }, { ...asm, department_name: " SALES " })).toBe(true);
  });
});
