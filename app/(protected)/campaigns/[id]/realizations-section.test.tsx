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
        submitKlaimDraft: {
          prefill: { number: "INV-7", amount: 2500000, date: "2026-12-01" },
          source: "saved",
          replacedCount: 0,
          replacedTotal: 0,
          keptTotal: 0,
        },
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

  it("Fase 8: terisi dari realisasi Finance siklus berjalan, dengan keterangan bahwa catatan itu digantikan", () => {
    render(
      section({
        canSubmitKlaim: true,
        submitKlaimDraft: {
          prefill: { number: "INV-FIN", amount: 1500000, date: "2026-12-05" },
          source: "realizations",
          replacedCount: 2,
          replacedTotal: 1500000,
          keptTotal: 0,
        },
      })
    );
    fireEvent.click(submitButton());

    expect((screen.getByLabelText("No. Invoice") as HTMLInputElement).value).toBe("INV-FIN");
    expect((screen.getByLabelText("Nilai Invoice (IDR)") as HTMLInputElement).value).toBe(
      "1500000"
    );
    expect(screen.getByText(/diambil dari 2 catatan realisasi yang sudah dicatat Finance/)).toBeTruthy();
    expect(screen.getByText(/digantikan invoice ini/)).toBeTruthy();
  });

  it("Fase 8: total invoice melebihi budget hanya memperingatkan — tombol ajukan tetap aktif", () => {
    const campaign = {
      id: "camp-1",
      status: "paid",
      requested_budget: 5_000_000,
      actual_spent: 4_000_000,
    } as unknown as Props["campaign"];
    render(
      section({
        campaign,
        canSubmitKlaim: true,
        submitKlaimDraft: {
          prefill: null,
          source: null,
          replacedCount: 0,
          replacedTotal: 0,
          keptTotal: 4_000_000,
        },
      })
    );
    fireEvent.click(submitButton());

    expect(screen.queryByText(/melebihi budget/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Nilai Invoice (IDR)"), {
      target: { value: "1500000" },
    });
    expect(screen.getByText(/melebihi budget/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Ajukan" }) as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it("mengingatkan dokumen opsional yang kosong tanpa menahan pengajuan", () => {
    render(section({ canSubmitKlaim: true, submitKlaimOptionalDocs: ["VAT Document"] }));
    fireEvent.click(submitButton());

    expect(
      screen.getByText("VAT Document belum ada. Lanjutkan jika toko non-PKP.")
    ).toBeTruthy();
    expect(screen.queryByText(/dokumen wajib belum diunggah/)).toBeNull();
    expect((screen.getByRole("button", { name: "Ajukan" }) as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it("tanpa izin, Submit Klaim tidak tampil sama sekali", () => {
    render(section());

    expect(screen.queryByRole("button", { name: /Submit Klaim/ })).toBeNull();
    expect(screen.queryByText(/Menunggu Finance mencatat realisasi/)).toBeNull();
  });
});

// Alur Klaim via Pusat Fase 8: di SKP distributor realisasi berasal dari
// invoice klaim — Finance tidak punya tombol Tambah.
describe("RealizationsSection — realisasi SKP distributor", () => {
  const realization = (id: string, amount: number) =>
    ({
      id,
      campaign_id: "camp-1",
      invoice_number: `INV-${id}`,
      amount,
      realization_date: "2026-12-01",
      created_by: null,
      created_at: "2026-12-01T00:00:00Z",
      creator: null,
    }) as unknown as Props["realizations"][number];

  it("SKP distributor: tanpa tombol Tambah, dengan keterangan asal realisasi", () => {
    render(
      section({ realizationFromInvoice: true, realizations: [realization("a", 1_000_000)] })
    );

    expect(screen.queryByRole("button", { name: /Tambah/ })).toBeNull();
    expect(screen.getByText(/berasal dari invoice klaim/)).toBeTruthy();
  });

  it("SKP tanpa distributor: tombol Tambah tetap ada", () => {
    render(section({ canAddRealization: true }));

    expect(screen.getByRole("button", { name: /Tambah/ })).toBeTruthy();
    expect(screen.queryByText(/berasal dari invoice klaim/)).toBeNull();
  });

  it("total invoice melebihi budget SKP: peringatan untuk Finance, aksi tetap tersedia", () => {
    const campaign = {
      id: "camp-1",
      status: "claim_submitted",
      requested_budget: 5_000_000,
      actual_spent: 6_000_000,
    } as unknown as Props["campaign"];
    render(
      section({
        campaign,
        realizationFromInvoice: true,
        canApproveClaim: true,
        approveClaimReady: true,
        realizations: [realization("a", 4_000_000), realization("b", 2_000_000)],
      })
    );

    expect(screen.getByText(/melebihi budget SKP/)).toBeTruthy();
    expect(screen.getByText(/Klaim tetap dapat diproses/)).toBeTruthy();
  });

  it("total invoice masih dalam budget: tanpa peringatan", () => {
    const campaign = {
      id: "camp-1",
      status: "claim_submitted",
      requested_budget: 5_000_000,
      actual_spent: 4_000_000,
    } as unknown as Props["campaign"];
    render(
      section({
        campaign,
        realizationFromInvoice: true,
        realizations: [realization("a", 4_000_000)],
      })
    );

    expect(screen.queryByText(/melebihi budget SKP/)).toBeNull();
  });
});
