// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const { save } = vi.hoisted(() => ({ save: vi.fn().mockResolvedValue({}) }));
vi.mock("@/app/actions/master-data", () => ({ saveClaimActivityDocumentsAction: save }));

import { ClaimActivitiesSection } from "./claim-activities-section";

const at = "2026-12-26T00:00:00Z";
const doc = (id: string, name: string, sort_order: number) => ({
  id,
  name,
  sort_order,
  pusat_can_complete: false,
  created_at: at,
});
const cat = (id: string, name: string) =>
  ({ id, name, type: "TP" as const, account_code: "x", is_active: true, created_at: at });

afterEach(cleanup);

describe("ClaimActivitiesSection", () => {
  it("menampilkan kategori dan sifat dokumen, lalu menyimpan perubahan admin", async () => {
    render(
      <ClaimActivitiesSection
        activities={[{ id: "raf", name: "Rafaksi", sort_order: 1, is_active: true, created_at: at }]}
        activityCategories={[
          { id: "l1", promotion_category_id: "tpf", claim_activity_id: "raf", created_at: at },
        ]}
        activityDocuments={[
          { id: "d1", claim_activity_id: "raf", document_type_id: "skp", is_required: true, created_at: at },
          { id: "d2", claim_activity_id: "raf", document_type_id: "vat", is_required: false, created_at: at },
        ]}
        categories={[cat("tpf", "Trade Promo Fund"), cat("posm", "POSM")]}
        documentTypes={[doc("skp", "SKP Number", 1), doc("vat", "VAT Document", 2), doc("foto", "Foto Timestamp", 3)]}
      />
    );

    expect(screen.getByText("Trade Promo Fund")).toBeTruthy();
    expect(screen.getByText(/Kategori tanpa aktivitas klaim: POSM/)).toBeTruthy();
    expect(screen.getByText(/Klaim yang sudah\s+di Finance tetap memakai daftar/)).toBeTruthy();
    expect(screen.getAllByText("Opsional")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: /Atur Dokumen/ }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByLabelText("SKP Number")); // lepas
    fireEvent.click(dialog.getByLabelText("Foto Timestamp")); // tambah
    fireEvent.change(dialog.getByLabelText("Sifat VAT Document"), { target: { value: "wajib" } });
    fireEvent.click(dialog.getByRole("button", { name: "Simpan" }));

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith("raf", [
        { documentTypeId: "vat", isRequired: true },
        { documentTypeId: "foto", isRequired: true },
      ])
    );
  });
});
