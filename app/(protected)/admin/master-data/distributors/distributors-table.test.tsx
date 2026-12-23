import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const addDepot = vi.fn();
const renameDepot = vi.fn();
const setDepotActive = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: (m: string) => toastError(m) } }));
vi.mock("@/app/actions/master-data", () => ({
  saveDistributorAction: vi.fn(),
  toggleDistributorActiveAction: vi.fn(),
  deleteDistributorAction: vi.fn(),
  addDistributorDepotAction: (fd: FormData) => addDepot(fd),
  renameDistributorDepotAction: (id: string, name: string) => renameDepot(id, name),
  setDistributorDepotActiveAction: (id: string, isActive: boolean) => setDepotActive(id, isActive),
}));

const { DistributorsTable } = await import("./distributors-table");

const created_at = "2026-01-01T00:00:00.000Z";
const distributors = [
  { id: "induk", name: "PT Induk", contact: null, parent_distributor_id: null, is_active: true, created_at },
  { id: "anak", name: "PT Anak", contact: null, parent_distributor_id: "induk", is_active: true, created_at },
];
const regions = [
  { id: "r1", name: "West Java", is_active: true },
  { id: "r2", name: "National", is_active: true },
];
const depots = [
  { id: "d1", distributor_id: "induk", region_id: "r1", name: "Depo Bogor", is_active: true },
  { id: "d2", distributor_id: "induk", region_id: "r1", name: "Depo Bandung", is_active: false },
  { id: "d3", distributor_id: "anak", region_id: "r1", name: "Depo Cirebon", is_active: true },
];

beforeEach(() => [addDepot, renameDepot, setDepotActive, toastError].forEach((m) => m.mockReset()));
afterEach(() => cleanup());

function openDepots(company: string) {
  render(<DistributorsTable distributors={distributors} depots={depots} regions={regions} />);
  const row = screen.getAllByRole("row").find((r) => within(r).queryAllByRole("cell")[0]?.textContent === company)!;
  fireEvent.click(within(row).getByRole("button", { name: "Depo" }));
}

describe("DistributorsTable — depo", () => {
  it("menampilkan jumlah depo aktif per distributor", () => {
    render(<DistributorsTable distributors={distributors} depots={depots} regions={regions} />);
    const cells = within(screen.getAllByRole("row")[1]).getAllByRole("cell");
    expect(cells[3].textContent).toBe("1");
  });

  it("dialog hanya memuat depo perusahaan itu dan region selain National", () => {
    openDepots("PT Induk");
    const dialog = screen.getByRole("dialog");
    const names = within(dialog).getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0].textContent);
    expect(names).toEqual(["Depo Bandung", "Depo Bogor"]);
    expect(within(dialog).getByRole("option", { name: "West Java" })).toBeTruthy();
    expect(within(dialog).queryByRole("option", { name: "National" })).toBeNull();
  });

  it("mengirim depo baru, dan mempertahankan isian bila ditolak", async () => {
    addDepot.mockResolvedValueOnce({ error: "Nama ganda" }).mockResolvedValueOnce({ success: true });
    openDepots("PT Anak");
    const name = screen.getByLabelText("Nama Depo") as HTMLInputElement;
    fireEvent.change(screen.getByLabelText("Region"), { target: { value: "r1" } });
    fireEvent.change(name, { target: { value: "Depo Garut" } });
    fireEvent.click(screen.getByRole("button", { name: "Tambah" }));

    expect((await screen.findByRole("alert")).textContent).toBe("Nama ganda");
    expect(name.value).toBe("Depo Garut");
    expect(Object.fromEntries(addDepot.mock.calls[0][0])).toEqual({
      distributor_id: "anak",
      region_id: "r1",
      name: "Depo Garut",
    });

    await waitFor(() => expect(name.disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Tambah" }));
    await waitFor(() => expect(name.value).toBe(""));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  function depotRow(name: string) {
    return within(within(screen.getByRole("dialog")).getByText(name).closest("tr")!);
  }

  it("mengganti nama depo, dan mempertahankan isian bila ditolak", async () => {
    renameDepot.mockResolvedValueOnce({ error: "Nama ganda" }).mockResolvedValueOnce({ success: true });
    openDepots("PT Induk");
    fireEvent.click(depotRow("Depo Bogor").getByRole("button", { name: "Ganti Nama" }));
    const input = screen.getByLabelText("Nama baru untuk Depo Bogor") as HTMLInputElement;
    expect(input.value).toBe("Depo Bogor");
    fireEvent.change(input, { target: { value: "Depo Bogor Kota" } });
    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Nama ganda"));
    expect(renameDepot).toHaveBeenCalledWith("d1", "Depo Bogor Kota");
    expect(input.value).toBe("Depo Bogor Kota");

    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    await waitFor(() => expect(screen.queryByLabelText("Nama baru untuk Depo Bogor")).toBeNull());
  });

  it("menonaktifkan depo aktif dan mengaktifkan depo nonaktif, tanpa tombol hapus", async () => {
    setDepotActive.mockResolvedValue({ success: true });
    openDepots("PT Induk");
    fireEvent.click(depotRow("Depo Bogor").getByRole("button", { name: "Nonaktifkan" }));
    await waitFor(() => expect(setDepotActive).toHaveBeenCalledWith("d1", false));
    fireEvent.click(depotRow("Depo Bandung").getByRole("button", { name: "Aktifkan" }));
    await waitFor(() => expect(setDepotActive).toHaveBeenCalledWith("d2", true));
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /hapus/i })).toBeNull();
  });
});
