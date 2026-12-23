import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const saveDraft = vi.fn();
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/actions/campaigns", () => ({
  saveDraftCampaignAction: (data: unknown) => saveDraft(data),
  submitCampaignAction: vi.fn(),
}));
vi.mock("@/app/actions/aa-budget", () => ({
  checkAABudgetExceededAction: vi.fn().mockResolvedValue({ exceeded: false }),
}));

const { CampaignFormModal } = await import("./campaign-form-modal");

const depots = [
  { id: "d1", distributor_id: "dist-a", region_id: "r1", name: "Depo Siantar", is_active: true },
  { id: "d2", distributor_id: "dist-a", region_id: "r1", name: "Depo Medan", is_active: true },
  { id: "d3", distributor_id: "dist-a", region_id: "r2", name: "Depo Bogor", is_active: true },
];

const step1 = { name: "SKP", department_id: "dep", brand_id: "b", region_id: "r1" };

async function openStep2(initialData: Record<string, unknown> = {}) {
  render(
    <CampaignFormModal
      open
      onOpenChange={vi.fn()}
      initialData={{ ...step1, ...initialData }}
      departments={[{ id: "dep", name: "Trade Marketing" }]}
      brands={[{ id: "b", name: "Brand" }]}
      regions={[
        { id: "r1", name: "Sumatera" },
        { id: "r2", name: "West Java" },
        { id: "nas", name: "National" },
      ]}
      channels={[]}
      categories={[]}
      actionApprovals={[]}
      vendors={[]}
      distributors={[
        { id: "dist-a", name: "PT A" },
        { id: "dist-b", name: "PT B" },
      ]}
      depots={depots}
      canMarkNational
    />
  );
  fireEvent.click(screen.getByText("Lanjut"));
  await screen.findByLabelText("Channel *");
}

const pickDistributor = (value: string) =>
  fireEvent.change(document.getElementById("c-distributor")!, { target: { value } });

beforeEach(() => saveDraft.mockReset().mockResolvedValue({ campaignId: "c1" }));
afterEach(cleanup);

describe("isian Depo di form SKP", () => {
  it("menunggu distributor, lalu hanya menawarkan depo distributor + region itu urut nama", async () => {
    await openStep2();
    expect(screen.getByText("Pilih distributor dulu")).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);

    pickDistributor("dist-a");
    expect(screen.getAllByRole("checkbox").map((c) => c.closest("label")?.textContent)).toEqual([
      "Depo Medan",
      "Depo Siantar",
    ]);
    expect(screen.getByText("Kosong = berlaku untuk semua depo")).toBeTruthy();

    pickDistributor("dist-b");
    expect(
      screen.getByText("Belum ada depo terdaftar untuk distributor ini di region ini")
    ).toBeTruthy();
  });

  it("Simpan Draft mengirim depo tercentang; ganti distributor mengosongkannya", async () => {
    await openStep2();
    pickDistributor("dist-a");
    fireEvent.click(screen.getByLabelText("Depo Medan"));
    pickDistributor("dist-b");
    pickDistributor("dist-a");
    expect((screen.getByLabelText("Depo Medan") as HTMLInputElement).checked).toBe(false);

    fireEvent.click(screen.getByLabelText("Depo Siantar"));
    fireEvent.click(screen.getByLabelText("Depo Medan"));
    saveDraft.mockClear();
    fireEvent.click(screen.getByText("Simpan Draft"));
    await waitFor(() => expect(saveDraft).toHaveBeenCalled());
    expect(saveDraft.mock.calls[0][0]).toMatchObject({ id: "c1", depot_ids: ["d1", "d2"] });
  });

  it("tidak tampil pada SKP Nasional", async () => {
    await openStep2({ is_national: true, region_id: "nas" });
    expect(screen.queryByText("Kosong = berlaku untuk semua depo")).toBeNull();
  });

  it("mengedit SKP yang ada: depo tidak tampil dan tidak dikirim (Fase 5)", async () => {
    await openStep2({ id: "lama", distributor_id: "dist-a" });
    expect(screen.queryByText("Kosong = berlaku untuk semua depo")).toBeNull();
    fireEvent.click(screen.getByText("Simpan Draft"));
    await waitFor(() => expect(saveDraft).toHaveBeenCalled());
    expect(saveDraft.mock.calls[0][0]).not.toHaveProperty("depot_ids");
  });
});
