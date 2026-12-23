import type { ComponentProps } from "react";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const saveDraft = vi.fn();
const submit = vi.fn();
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/actions/campaigns", () => ({
  saveDraftCampaignAction: (data: unknown) => saveDraft(data),
  submitCampaignAction: (data: unknown) => submit(data),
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

async function openStep2(
  initialData: Record<string, unknown> = {},
  props: Partial<ComponentProps<typeof CampaignFormModal>> = {}
) {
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
      {...props}
    />
  );
  fireEvent.click(screen.getByText("Lanjut"));
  await screen.findByLabelText("Channel *");
}

const pickDistributor = (value: string) =>
  fireEvent.change(document.getElementById("c-distributor")!, { target: { value } });

beforeEach(() => {
  saveDraft.mockReset().mockResolvedValue({ campaignId: "c1" });
  submit.mockReset().mockResolvedValue({ success: true });
});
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

});

describe("isian Depo saat mengedit SKP", () => {
  const closed = {
    id: "d9",
    distributor_id: "dist-a",
    region_id: "r1",
    name: "Depo Tutup",
    is_active: false,
  };
  const existing = { id: "lama", distributor_id: "dist-a" };
  const checkedLabels = () =>
    (screen.getAllByRole("checkbox") as HTMLInputElement[])
      .filter((c) => c.checked)
      .map((c) => c.closest("label")?.textContent);

  it("depo tersimpan tampil tercentang, yang nonaktif bertanda dan tetap terkirim", async () => {
    await openStep2(existing, { attachedDepots: [closed, depots[0]] });
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    expect(checkedLabels()).toEqual(["Depo Siantar", "Depo Tutup (nonaktif)"]);

    fireEvent.click(screen.getByLabelText("Depo Medan"));
    fireEvent.click(screen.getByLabelText("Depo Siantar"));
    fireEvent.click(screen.getByText("Simpan Draft"));
    await waitFor(() => expect(saveDraft).toHaveBeenCalled());
    expect(saveDraft.mock.calls[0][0]).toMatchObject({ id: "lama", depot_ids: ["d9", "d2"] });
  });

  it("melepas semua centang mengirim daftar kosong", async () => {
    await openStep2(existing, { attachedDepots: [depots[0]] });
    fireEvent.click(screen.getByLabelText("Depo Siantar"));
    fireEvent.click(screen.getByText("Simpan Draft"));
    await waitFor(() => expect(saveDraft).toHaveBeenCalled());
    expect(saveDraft.mock.calls[0][0]).toMatchObject({ depot_ids: [] });
  });

  it("Ajukan ulang mengirim depo tersimpan walau hanya isian lain yang diubah", async () => {
    await openStep2(
      {
        ...existing,
        channel_id: "ch",
        promotion_category_id: "cat",
        mechanism: "m",
        start_date: "2026-12-01",
        end_date: "2026-12-31",
        requested_budget: "50000",
      },
      {
        attachedDepots: [closed],
        existingFiles: [{ id: "f", file_name: "skp.pdf" }] as unknown as ComponentProps<
          typeof CampaignFormModal
        >["existingFiles"],
      }
    );
    fireEvent.change(screen.getByLabelText("Objective"), { target: { value: "baru" } });
    fireEvent.click(screen.getByText("Lanjut"));
    fireEvent.click(await screen.findByText("Ajukan SKP"));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(submit.mock.calls[0][0]).toMatchObject({ objective: "baru", depot_ids: ["d9"] });
  });

  it("depo SKP gagal dibaca: isian tidak tampil dan depo tidak dikirim", async () => {
    await openStep2(existing, { attachedDepots: null });
    expect(screen.queryByText("Kosong = berlaku untuk semua depo")).toBeNull();
    fireEvent.click(screen.getByText("Simpan Draft"));
    await waitFor(() => expect(saveDraft).toHaveBeenCalled());
    expect(saveDraft.mock.calls[0][0]).not.toHaveProperty("depot_ids");
  });
});
