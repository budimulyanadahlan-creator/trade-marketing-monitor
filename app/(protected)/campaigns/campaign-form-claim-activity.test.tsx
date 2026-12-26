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

const claimActivityOptions = {
  tpf: [
    { id: "add", name: "Add. Discount / Trade Promo" },
    { id: "rafaksi", name: "Rafaksi" },
    { id: "competition", name: "Competition" },
  ],
  foc: [{ id: "sample", name: "Sample/FOC" }],
};

async function openStep2(
  initialData: Record<string, unknown> = {},
  props: Partial<ComponentProps<typeof CampaignFormModal>> = {}
) {
  render(
    <CampaignFormModal
      open
      onOpenChange={vi.fn()}
      initialData={{ id: "c1", name: "SKP", department_id: "dep", brand_id: "b", region_id: "r1", ...initialData }}
      departments={[{ id: "dep", name: "Marketing" }]}
      brands={[{ id: "b", name: "Brand" }]}
      regions={[{ id: "r1", name: "Sumatera" }]}
      channels={[{ id: "ch", name: "GT" }]}
      categories={[
        { id: "tpf", name: "Trade Promo Fund", type: "x", account_code: "TP1" },
        { id: "foc", name: "FOC", type: "x", account_code: "FOC" },
        { id: "posm", name: "POSM", type: "x", account_code: "PSM" },
      ]}
      actionApprovals={[]}
      vendors={[]}
      distributors={[]}
      claimActivityOptions={claimActivityOptions}
      {...props}
    />
  );
  fireEvent.click(screen.getByText("Lanjut"));
  await screen.findByLabelText("Channel *");
}

const pickCategory = (value: string) =>
  fireEvent.change(document.getElementById("c-cat")!, { target: { value } });
const activityField = () => document.getElementById("c-claim-activity") as HTMLSelectElement | null;

async function saveDraftPayload() {
  fireEvent.click(screen.getByText("Simpan Draft"));
  await waitFor(() => expect(saveDraft).toHaveBeenCalled());
  return saveDraft.mock.calls.at(-1)![0] as Record<string, unknown>;
}

beforeEach(() => {
  saveDraft.mockReset().mockResolvedValue({ campaignId: "c1" });
  submit.mockReset().mockResolvedValue({ success: true });
});
afterEach(cleanup);

describe("isian Aktivitas Klaim di form SKP", () => {
  it("hanya muncul untuk kategori dengan lebih dari satu aktivitas", async () => {
    await openStep2();
    expect(activityField()).toBeNull();

    pickCategory("tpf");
    expect(Array.from(activityField()!.options).map((o) => o.textContent)).toEqual([
      "— Pilih Aktivitas Klaim —",
      "Add. Discount / Trade Promo",
      "Rafaksi",
      "Competition",
    ]);

    pickCategory("foc");
    expect(activityField()).toBeNull();
    pickCategory("posm");
    expect(activityField()).toBeNull();
  });

  it("wajib dipilih sebelum lanjut, tetapi draft boleh kosong", async () => {
    await openStep2();
    fireEvent.change(document.getElementById("c-channel")!, { target: { value: "ch" } });
    fireEvent.change(document.getElementById("c-mech")!, { target: { value: "mekanisme" } });
    pickCategory("tpf");

    fireEvent.click(screen.getByText("Lanjut"));
    expect(await screen.findByText("Aktivitas Klaim harus dipilih")).toBeTruthy();

    expect(await saveDraftPayload()).toMatchObject({
      promotion_category_id: "tpf",
      claim_activity_id: null,
    });
  });

  it("menyimpan pilihan, dan kategori beraktivitas tunggal terisi sendiri", async () => {
    await openStep2();
    pickCategory("tpf");
    fireEvent.change(activityField()!, { target: { value: "rafaksi" } });
    expect(await saveDraftPayload()).toMatchObject({ claim_activity_id: "rafaksi" });
    cleanup();

    await openStep2();
    pickCategory("foc");
    expect(await saveDraftPayload()).toMatchObject({ claim_activity_id: "sample" });
  });

  it("mengganti kategori mengosongkan pilihan yang tidak cocok", async () => {
    await openStep2({ promotion_category_id: "tpf", claim_activity_id: "rafaksi" });
    expect(activityField()!.value).toBe("rafaksi");

    pickCategory("posm");
    pickCategory("tpf");
    expect(activityField()!.value).toBe("");
  });

  it("aktivitas tersimpan tampil saat form dibuka lagi dan ikut diajukan", async () => {
    await openStep2({
      promotion_category_id: "tpf",
      claim_activity_id: "competition",
      channel_id: "ch",
      mechanism: "mekanisme",
      requested_budget: "50000",
      start_date: "2026-12-01",
      end_date: "2026-12-31",
    }, {
      existingFiles: [{ id: "f1", file_name: "skp.pdf", file_size: 1024 }] as ComponentProps<
        typeof CampaignFormModal
      >["existingFiles"],
    });
    expect(activityField()!.value).toBe("competition");

    fireEvent.click(screen.getByText("Lanjut"));
    fireEvent.click(await screen.findByText("Ajukan SKP"));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(submit.mock.calls[0][0]).toMatchObject({ claim_activity_id: "competition" });
  });

  it("pilihan tidak diketahui: isian disembunyikan dan aktivitas tidak dikirim", async () => {
    await openStep2({ promotion_category_id: "tpf", claim_activity_id: "rafaksi" }, {
      claimActivityOptions: undefined,
    });
    expect(activityField()).toBeNull();
    expect(await saveDraftPayload()).not.toHaveProperty("claim_activity_id");
  });
});
