import type { ComponentProps } from "react";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const changeActivity = vi.fn();
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
// Diimpor tidak langsung lewat server action lain; butuh API key saat dimuat.
vi.mock("@/lib/email", () => ({}));
vi.mock("@/app/actions/campaigns", () => ({
  changeCampaignClaimActivityAction: (id: string, activityId: string) =>
    changeActivity(id, activityId),
}));
vi.mock("@/app/actions/national-skp", () => ({}));

const { CampaignDetailClient } = await import("./campaign-detail-client");
type Props = ComponentProps<typeof CampaignDetailClient>;

const add = { id: "add", name: "Add. Discount / Trade Promo" };
const rafaksi = { id: "rafaksi", name: "Rafaksi" };

function show(props: Partial<Props> = {}, campaign: Record<string, unknown> = {}) {
  render(
    <CampaignDetailClient
      {...({
        campaign: {
          id: "c1",
          name: "SKP",
          status: "approved",
          distributor_id: "dist",
          region_id: "reg",
          distributor: { name: "PT A" },
          claim_activity_id: "add",
          claim_activity: { name: add.name },
          requested_budget: 0,
          actual_spent: 0,
          created_at: "2026-12-01T00:00:00Z",
          ...campaign,
        },
        attachedDepots: [],
        correctionDepots: null,
        depotChanges: [],
        claimActivityChangeOptions: [add, rafaksi],
        claimActivityChanges: [],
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

const button = () => screen.queryByRole("button", { name: "Ubah Aktivitas" });

beforeEach(() => {
  changeActivity
    .mockReset()
    .mockResolvedValue({ changed: true, childrenChanged: 0, childrenSkipped: 0 });
  Object.values(toast).forEach((t) => t.mockReset());
});
afterEach(cleanup);

describe("tombol Ubah Aktivitas", () => {
  it.each(["submitted", "approved_l1", "approved", "ongoing", "pusat_review"])(
    "tampil untuk admin dan superadmin pada status %s",
    (status) => {
      show({}, { status });
      expect(button()).toBeTruthy();
      cleanup();
      show({ userRole: "superadmin" }, { status });
      expect(button()).toBeTruthy();
    }
  );

  it.each(["claim_submitted", "claim_verified", "ready_to_pay", "paid", "completed"])(
    "tidak tampil sejak klaim sampai Finance (%s)",
    (status) => {
      show({}, { status });
      expect(button()).toBeNull();
      expect(screen.getByText(add.name)).toBeTruthy();
    }
  );

  it.each(["user", "manager", "finance", "distributor"] as const)(
    "tidak tampil untuk %s, aktivitasnya tetap terlihat",
    (userRole) => {
      show({ userRole });
      expect(button()).toBeNull();
      expect(screen.getByText(add.name)).toBeTruthy();
    }
  );

  it("tidak tampil pada klaim turunan, kategori beraktivitas tunggal, atau pilihan gagal dibaca", () => {
    show({}, { parent_campaign_id: "p1" });
    expect(button()).toBeNull();
    cleanup();
    show({ claimActivityChangeOptions: [add] });
    expect(button()).toBeNull();
    cleanup();
    show({ claimActivityChangeOptions: [] });
    expect(button()).toBeNull();
    cleanup();
    show({ claimActivityChangeOptions: null });
    expect(button()).toBeNull();
  });

  it("tampil pada SKP yang aktivitasnya belum ditentukan", () => {
    show({}, { claim_activity_id: null, claim_activity: null });
    expect(button()).toBeTruthy();
  });
});

describe("dialog Ubah Aktivitas", () => {
  it("hanya menawarkan aktivitas kategori SKP, lalu menyimpan pilihan baru", async () => {
    show();
    fireEvent.click(button()!);
    const dialog = within(screen.getByRole("dialog"));
    const select = dialog.getByLabelText("Aktivitas Klaim") as HTMLSelectElement;
    expect(select.value).toBe("add");
    expect(
      Array.from(select.options)
        .filter((o) => !o.disabled)
        .map((o) => o.textContent)
    ).toEqual([add.name, rafaksi.name]);

    fireEvent.change(select, { target: { value: "rafaksi" } });
    fireEvent.click(dialog.getByRole("button", { name: "Simpan" }));
    await waitFor(() => expect(changeActivity).toHaveBeenCalledWith("c1", "rafaksi"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast.success).toHaveBeenCalledWith("Aktivitas Klaim berhasil diubah.");
  });

  it("belum memilih: Simpan tidak bisa ditekan", () => {
    show({}, { claim_activity_id: null, claim_activity: null });
    fireEvent.click(button()!);
    const save = screen.getByRole("button", { name: "Simpan" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });

  it("induk Nasional: jumlah klaim turunan yang ikut dan yang tidak disebutkan", async () => {
    changeActivity.mockResolvedValueOnce({ changed: true, childrenChanged: 2, childrenSkipped: 1 });
    show({}, { is_national: true, distributor_id: null, distributor: null });
    fireEvent.click(button()!);
    expect(screen.getByRole("dialog").textContent).toContain(
      "Klaim turunan yang belum sampai Finance ikut berubah"
    );
    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Aktivitas Klaim berhasil diubah. 2 klaim turunan ikut berubah. 1 klaim turunan sudah sampai Finance dan tidak berubah."
      )
    );
  });

  it("tanpa perubahan diberi tahu; galat membiarkan dialog terbuka", async () => {
    changeActivity.mockResolvedValueOnce({ changed: false, childrenChanged: 0, childrenSkipped: 0 });
    show();
    fireEvent.click(button()!);
    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith("Tidak ada perubahan Aktivitas Klaim.")
    );

    changeActivity.mockResolvedValueOnce({
      error: "Aktivitas Klaim tidak dapat diubah karena klaim sudah sampai Finance",
    });
    fireEvent.click(button()!);
    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Aktivitas Klaim tidak dapat diubah karena klaim sudah sampai Finance"
      )
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("riwayat perubahan Aktivitas Klaim", () => {
  it("tidak tampil bila belum ada; tampil untuk semua yang bisa membuka SKP", () => {
    show();
    expect(screen.queryByText("Riwayat Perubahan Aktivitas Klaim")).toBeNull();
    cleanup();

    show({
      userRole: "distributor",
      claimActivityChanges: [
        {
          id: "x2",
          campaign_id: "c1",
          actor_id: "u1",
          before_name: "Rafaksi",
          after_name: "Competition",
          created_at: "2026-12-26T03:00:00Z",
          actor: { full_name: "Admin Satu" },
        },
        {
          id: "x1",
          campaign_id: "c1",
          actor_id: null,
          before_name: null,
          after_name: "Rafaksi",
          created_at: "2026-12-25T03:00:00Z",
          actor: null,
        },
      ],
    });
    const section = within(
      screen.getByText("Riwayat Perubahan Aktivitas Klaim").closest("div") as HTMLElement
    );
    const items = section.getAllByRole("listitem").map((li) => li.textContent);
    expect(items[0]).toContain("Admin Satu");
    expect(items[0]).toContain("Rafaksi → Competition");
    expect(items[1]).toContain("Belum ditentukan → Rafaksi");
  });
});
