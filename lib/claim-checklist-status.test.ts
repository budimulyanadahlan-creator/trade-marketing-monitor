import { describe, it, expect } from "vitest";
import { computeChecklistReadinessByCampaignId } from "./claim-checklist-status";

const required = (...ids: string[]) =>
  ids.map((documentTypeId) => ({ documentTypeId, isRequired: true }));
const row = (campaign_id: string, document_type_id: string, is_fulfilled = true) => ({
  campaign_id,
  document_type_id,
  is_fulfilled,
});

describe("computeChecklistReadinessByCampaignId", () => {
  it("returns required=0 when the campaign has no document list", () => {
    const result = computeChecklistReadinessByCampaignId({
      documentLists: new Map([["c1", []]]),
      checklists: [],
    });

    expect(result.c1).toEqual({ required: 0, fulfilled: 0 });
  });

  it("counts fulfilled document types distinctly, ignoring unfulfilled rows", () => {
    const result = computeChecklistReadinessByCampaignId({
      documentLists: new Map([["c1", required("doc-a", "doc-b", "doc-c")]]),
      checklists: [row("c1", "doc-a"), row("c1", "doc-a"), row("c1", "doc-b", false)],
    });

    expect(result.c1).toEqual({ required: 3, fulfilled: 1 });
  });

  it("dokumen opsional tidak dihitung, terpenuhi maupun belum", () => {
    const documentLists = new Map([
      ["c1", [...required("doc-a"), { documentTypeId: "vat", isRequired: false }]],
    ]);

    expect(
      computeChecklistReadinessByCampaignId({ documentLists, checklists: [row("c1", "doc-a")] }).c1
    ).toEqual({ required: 1, fulfilled: 1 });
    expect(
      computeChecklistReadinessByCampaignId({ documentLists, checklists: [row("c1", "vat")] }).c1
    ).toEqual({ required: 1, fulfilled: 0 });
  });

  it("keeps campaigns independent of each other", () => {
    const result = computeChecklistReadinessByCampaignId({
      documentLists: new Map([
        ["c1", required("doc-a", "doc-b")],
        ["c2", required("doc-a", "doc-b")],
      ]),
      checklists: [row("c1", "doc-a"), row("c1", "doc-b"), row("c2", "doc-a")],
    });

    expect(result.c1).toEqual({ required: 2, fulfilled: 2 });
    expect(result.c2).toEqual({ required: 2, fulfilled: 1 });
  });

  it("ignores checklist rows for document types outside the campaign's list", () => {
    const result = computeChecklistReadinessByCampaignId({
      documentLists: new Map([["c1", required("doc-a")]]),
      checklists: [row("c1", "doc-a"), row("c1", "doc-stale")],
    });

    expect(result.c1).toEqual({ required: 1, fulfilled: 1 });
  });
});
