import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
// Diimpor tidak langsung lewat server action lain; butuh API key saat dimuat.
vi.mock("@/lib/email", () => ({}));

const { RealizationsSection } = await import("./campaign-detail-client");

afterEach(() => cleanup());

type Props = Parameters<typeof RealizationsSection>[0];

function section(overrides: Partial<Props> = {}) {
  const campaign = {
    id: "camp-1",
    status: "approved",
    requested_budget: 0,
    actual_spent: 0,
  } as unknown as Props["campaign"];
  return (
    <RealizationsSection
      campaign={campaign}
      realizations={[]}
      canAddRealization={false}
      canSubmitKlaim={false}
      canCancelKlaim={false}
      canApproveClaim={false}
      approveClaimReady={false}
      canMarkReadyToPay={false}
      canMarkPaid={false}
      canMarkCompleted={false}
      unfulfilledClaimDocs={[]}
      {...overrides}
    />
  );
}

const submitButton = () =>
  screen.getByRole("button", { name: /Submit Klaim/ }) as HTMLButtonElement;

describe("RealizationsSection — Submit Klaim menunggu realisasi", () => {
  it("shows a disabled Submit Klaim with an explanation while awaiting realization", () => {
    render(section({ submitKlaimAwaitingRealization: true }));

    expect(submitButton().disabled).toBe(true);
    expect(screen.getByText(/Menunggu Finance mencatat realisasi/)).toBeTruthy();
    expect(screen.getByText(/termasuk dokumen pajak, tidak menghalangi/)).toBeTruthy();
  });

  it("shows the active Submit Klaim without the notice once it can be submitted", () => {
    render(section({ canSubmitKlaim: true, submitKlaimAwaitingRealization: true }));

    expect(submitButton().disabled).toBe(false);
    expect(screen.queryByText(/Menunggu Finance mencatat realisasi/)).toBeNull();
  });

  it("shows no Submit Klaim at all when neither flag is set", () => {
    render(section());

    expect(screen.queryByRole("button", { name: /Submit Klaim/ })).toBeNull();
    expect(screen.queryByText(/Menunggu Finance mencatat realisasi/)).toBeNull();
  });
});
