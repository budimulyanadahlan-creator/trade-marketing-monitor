import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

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

// Alur Klaim via Pusat Fase 7: di jalur tanpa Pusat, Submit Klaim langsung aktif
// (tanpa menunggu realisasi Finance) dan meminta invoice, bukan nominal.
describe("RealizationsSection — Submit Klaim jalur tanpa Pusat", () => {
  it("Submit Klaim aktif dan tidak ada lagi keterangan menunggu realisasi Finance", () => {
    render(section({ canSubmitKlaim: true }));

    expect(submitButton().disabled).toBe(false);
    expect(screen.queryByText(/Menunggu Finance mencatat realisasi/)).toBeNull();
  });

  it("dialog meminta No. / Nilai / Tanggal Invoice dan memperingatkan dokumen yang kurang", () => {
    render(section({ canSubmitKlaim: true, sendToPusatMissingDocs: ["Faktur Pajak"] }));
    fireEvent.click(submitButton());

    expect(screen.getByLabelText("No. Invoice")).toBeTruthy();
    expect(screen.getByLabelText("Nilai Invoice (IDR)")).toBeTruthy();
    expect(screen.getByLabelText("Tanggal Invoice")).toBeTruthy();
    expect(screen.queryByLabelText(/Nominal Klaim/)).toBeNull();
    expect(screen.getByText(/1 dokumen wajib belum diunggah/)).toBeTruthy();
    expect(screen.getByText("Faktur Pajak")).toBeTruthy();
    // Dokumen kurang hanya peringatan: tombol ajukan tetap aktif.
    expect(
      (screen.getByRole("button", { name: "Tetap ajukan" }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("pengajuan ulang terisi invoice yang tersimpan", () => {
    render(
      section({
        canSubmitKlaim: true,
        submitKlaimSavedInvoice: { number: "INV-7", amount: 2500000, date: "2026-12-01" },
      })
    );
    fireEvent.click(submitButton());

    expect((screen.getByLabelText("No. Invoice") as HTMLInputElement).value).toBe("INV-7");
    expect((screen.getByLabelText("Nilai Invoice (IDR)") as HTMLInputElement).value).toBe(
      "2500000"
    );
    expect((screen.getByLabelText("Tanggal Invoice") as HTMLInputElement).value).toBe(
      "2026-12-01"
    );
  });

  it("tanpa izin, Submit Klaim tidak tampil sama sekali", () => {
    render(section());

    expect(screen.queryByRole("button", { name: /Submit Klaim/ })).toBeNull();
    expect(screen.queryByText(/Menunggu Finance mencatat realisasi/)).toBeNull();
  });
});
