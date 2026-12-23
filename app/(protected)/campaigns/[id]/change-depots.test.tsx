import type { ComponentProps } from "react";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const changeDepots = vi.fn();
const createChildClaim = vi.fn();
const push = vi.fn();
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push }) }));
// Diimpor tidak langsung lewat server action lain; butuh API key saat dimuat.
vi.mock("@/lib/email", () => ({}));
vi.mock("@/app/actions/campaigns", () => ({
  changeCampaignDepotsAction: (id: string, ids: string[]) => changeDepots(id, ids),
}));
vi.mock("@/app/actions/national-skp", () => ({
  createChildClaimAction: (...args: unknown[]) => createChildClaim(...args),
}));

const { CampaignDetailClient } = await import("./campaign-detail-client");
type Props = ComponentProps<typeof CampaignDetailClient>;

const depot = (id: string, name: string, is_active = true) => ({
  id,
  distributor_id: "dist",
  region_id: "reg",
  name,
  is_active,
});
const medan = depot("d1", "Medan");
const siantar = depot("d2", "Siantar");
const tutup = depot("d3", "Tutup", false);

function show(props: Partial<Props> = {}, campaign: Record<string, unknown> = {}) {
  render(
    <CampaignDetailClient
      {...({
        campaign: {
          id: "c1",
          name: "SKP",
          status: "completed",
          distributor_id: "dist",
          region_id: "reg",
          distributor: { name: "PT A" },
          requested_budget: 0,
          actual_spent: 0,
          created_at: "2026-12-01T00:00:00Z",
          ...campaign,
        },
        attachedDepots: [medan, tutup],
        correctionDepots: [siantar, medan],
        depotChanges: [],
        userRole: "admin",
        userId: "u1",
        distributorAccess: "act",
        pusatStage: { applies: false, isOfficer: false },
        files: [],
        approvalHistory: [],
        realizations: [],
        distributorReceipts: [],
        claimDocuments: [],
        claimAmountVerification: null,
        claimEvents: [],
        claimHolderCandidates: [],
        childOwnerCandidates: [],
        nationalParentFiles: [],
        myChildClaims: [],
        nationalChildClaims: [],
        ...props,
      } as unknown as Props)}
    />
  );
}

const button = () => screen.queryByRole("button", { name: "Ubah Depo" });

beforeEach(() => {
  changeDepots.mockReset().mockResolvedValue({ changed: true });
  Object.values(toast).forEach((t) => t.mockReset());
});
afterEach(cleanup);

describe("tombol Ubah Depo", () => {
  it.each(["draft", "submitted", "approved", "rejected", "paid", "completed", "cancelled"])(
    "tampil untuk admin dan superadmin pada status %s",
    (status) => {
      show({}, { status });
      expect(button()).toBeTruthy();
      cleanup();
      show({ userRole: "superadmin" }, { status });
      expect(button()).toBeTruthy();
    }
  );

  it.each(["user", "manager", "finance", "distributor"] as const)(
    "tidak tampil untuk %s",
    (userRole) => {
      show({ userRole });
      expect(button()).toBeNull();
      expect(screen.getByText("Medan, Tutup")).toBeTruthy();
    }
  );

  it("tidak tampil pada SKP Nasional / tanpa distributor, atau bila depo gagal dibaca", () => {
    const none = { attachedDepots: [], correctionDepots: null };
    show(none, { distributor_id: null, distributor: null, is_national: true });
    expect(button()).toBeNull();
    cleanup();
    show(none, { distributor_id: null, distributor: null });
    expect(button()).toBeNull();
    cleanup();
    show({ attachedDepots: null });
    expect(button()).toBeNull();
  });

  it("tampil pada klaim turunan SKP Nasional", () => {
    show({}, { parent_campaign_id: "p1" });
    expect(button()).toBeTruthy();
  });
});

describe("dialog Ubah Depo", () => {
  it("menawarkan depo aktif + nonaktif yang terpasang, lalu menyimpan centang terbaru", async () => {
    show();
    fireEvent.click(button()!);
    const dialog = within(screen.getByRole("dialog"));
    const boxes = dialog.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => [b.closest("label")?.textContent, b.checked])).toEqual([
      ["Medan", true],
      ["Siantar", false],
      ["Tutup (nonaktif)", true],
    ]);

    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    fireEvent.click(dialog.getByRole("button", { name: "Simpan" }));
    await waitFor(() => expect(changeDepots).toHaveBeenCalledWith("c1", ["d3", "d2"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast.success).toHaveBeenCalled();
  });

  it("tanpa perubahan diberi tahu; galat membiarkan dialog terbuka", async () => {
    changeDepots.mockResolvedValueOnce({ changed: false });
    show();
    fireEvent.click(button()!);
    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("Tidak ada perubahan depo"));

    changeDepots.mockResolvedValueOnce({ error: "ditolak" });
    fireEvent.click(button()!);
    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ditolak"));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("catatan perubahan depo", () => {
  it("tidak tampil bila belum ada; kosong tertulis Semua depo", () => {
    show();
    expect(screen.queryByText("Riwayat Perubahan Depo")).toBeNull();
    cleanup();

    show({
      userRole: "distributor",
      depotChanges: [
        {
          id: "x2",
          campaign_id: "c1",
          actor_id: "u1",
          before_names: ["Siantar", "Medan"],
          after_names: [],
          created_at: "2026-12-24T03:00:00Z",
          actor: { full_name: "Admin Satu" },
        },
      ],
    });
    expect(screen.getByText("Riwayat Perubahan Depo")).toBeTruthy();
    expect(screen.getByText("Medan, Siantar → Semua depo")).toBeTruthy();
    expect(screen.getByText(/Admin Satu · 24 Des 2026.*10[.:]00/)).toBeTruthy();
  });
});

describe("regresi Fase 9", () => {
  it("approver melihat baris Depo saat meninjau SKP yang diajukan", () => {
    show({ userRole: "manager" }, { status: "submitted" });
    expect(screen.getByText("Medan, Tutup")).toBeTruthy();
    cleanup();
    show({ userRole: "manager", attachedDepots: [] }, { status: "submitted" });
    expect(screen.getByText("Semua depo")).toBeTruthy();
  });

  it("Buat Klaim di SKP Nasional tetap satu klik tanpa pertanyaan depo", async () => {
    push.mockReset();
    createChildClaim.mockReset().mockResolvedValue({ success: true, childId: "k1" });
    show(
      { userRole: "distributor", attachedDepots: [], correctionDepots: null },
      { status: "approved", is_national: true, distributor_id: null, distributor: null }
    );
    expect(screen.queryByText("Depo")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Buat Klaim" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/campaigns/k1"));
    expect(createChildClaim.mock.calls).toEqual([["c1"]]);
  });
});
