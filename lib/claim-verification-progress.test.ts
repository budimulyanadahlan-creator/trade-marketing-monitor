import { describe, it, expect } from "vitest";
import { computeClaimVerificationProgressByCampaignId } from "./claim-verification-progress";

const item = (
  campaign_id: string,
  status: "pending" | "accepted" | "revision_requested",
  over: { isRequired?: boolean; hasFile?: boolean } = {}
) => ({
  campaign_id,
  status,
  isRequired: true,
  revisionRequestedBefore: false,
  hasFile: false,
  ...over,
});

describe("computeClaimVerificationProgressByCampaignId", () => {
  it("returns nothing for a campaign with no items (not in the result map)", () => {
    const result = computeClaimVerificationProgressByCampaignId([]);
    expect(result).toEqual({});
  });

  it("counts accepted items out of the total", () => {
    const result = computeClaimVerificationProgressByCampaignId([
      item("c1", "accepted"),
      item("c1", "accepted"),
      item("c1", "pending"),
    ]);

    expect(result.c1).toEqual({ total: 3, accepted: 2, hasRevisionRequested: false });
  });

  it("flags hasRevisionRequested when any item is revision_requested", () => {
    const result = computeClaimVerificationProgressByCampaignId([
      item("c1", "accepted"),
      item("c1", "revision_requested"),
    ]);

    expect(result.c1).toEqual({ total: 2, accepted: 1, hasRevisionRequested: true });
  });

  it("keeps campaigns independent of each other", () => {
    const result = computeClaimVerificationProgressByCampaignId([
      item("c1", "accepted"),
      item("c2", "pending"),
      item("c2", "revision_requested"),
    ]);

    expect(result.c1).toEqual({ total: 1, accepted: 1, hasRevisionRequested: false });
    expect(result.c2).toEqual({ total: 2, accepted: 0, hasRevisionRequested: true });
  });

  it("treats all-accepted as complete progress", () => {
    const result = computeClaimVerificationProgressByCampaignId([
      item("c1", "accepted"),
      item("c1", "accepted"),
    ]);

    expect(result.c1).toEqual({ total: 2, accepted: 2, hasRevisionRequested: false });
  });

  it("leaves out an optional document without a file, counts it once a file exists", () => {
    const result = computeClaimVerificationProgressByCampaignId([
      item("c1", "accepted"),
      item("c1", "pending", { isRequired: false }),
      item("c2", "accepted"),
      item("c2", "pending", { isRequired: false, hasFile: true }),
    ]);

    expect(result.c1).toEqual({ total: 1, accepted: 1, hasRevisionRequested: false });
    expect(result.c2).toEqual({ total: 2, accepted: 1, hasRevisionRequested: false });
  });
});
