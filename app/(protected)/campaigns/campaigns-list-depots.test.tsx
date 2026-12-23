import type { ComponentProps } from "react";
import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/actions/campaigns", () => ({}));
vi.mock("./campaign-form-modal", () => ({ CampaignFormModal: () => null }));

const { CampaignsClient } = await import("./campaigns-client");
type Props = ComponentProps<typeof CampaignsClient>;

const skp = (id: string, name: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    name,
    status: "draft",
    requested_budget: 0,
    actual_spent: 0,
    distributor: { name: "PT A" },
    region: { name: "Sumatera" },
    ...extra,
  }) as unknown as Props["campaigns"][number];

const medan = { id: "d1", name: "Depo Medan" };
const siantar = { id: "d2", name: "Depo Siantar" };

function renderList(depotsByCampaignId: Props["depotsByCampaignId"]) {
  render(
    <CampaignsClient
      campaigns={[
        skp("multi", "SKP Gabungan"),
        skp("satu", "SKP Medan", { status: "approved" }),
        skp("kosong", "SKP Lama"),
      ]}
      depotsByCampaignId={depotsByCampaignId}
      userRole="user"
      draftEditActor={{ id: "u", role: "user", region_id: null, department_name: null }}
      departments={[]}
      brands={[]}
      regions={[]}
      channels={[]}
      categories={[]}
      actionApprovals={[]}
      vendors={[]}
      distributors={[]}
      depots={[]}
      masterBudgets={[]}
    />
  );
}

const rowText = (name: string) => screen.queryByText(name)?.closest("tr")?.textContent ?? null;
const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

afterEach(cleanup);

describe("depo di daftar SKP", () => {
  it("menampilkan distributor dan depo hanya pada SKP berdepo", () => {
    renderList({ multi: [siantar, medan], satu: [medan] });
    expect(rowText("SKP Gabungan")).toContain("PT ADepo Medan, Depo Siantar");
    expect(rowText("SKP Lama")).not.toMatch(/PT A|depo/i);
  });

  it("filter Depo bekerja bersama filter status dan pencarian", () => {
    renderList({ multi: [siantar, medan], satu: [medan] });
    choose("Filter depo", "d1");
    expect(rowText("SKP Gabungan")).not.toBeNull();
    expect(rowText("SKP Medan")).not.toBeNull();
    expect(rowText("SKP Lama")).toBeNull();

    choose("Filter status", "approved");
    expect(rowText("SKP Gabungan")).toBeNull();
    expect(rowText("SKP Medan")).not.toBeNull();

    choose("Filter status", "");
    fireEvent.change(screen.getByPlaceholderText(/Cari no\. SKP/), {
      target: { value: "gabungan" },
    });
    expect(rowText("SKP Gabungan")).not.toBeNull();
    expect(rowText("SKP Medan")).toBeNull();
  });

  it("filter Depo tidak tampil bila tidak ada SKP berdepo", () => {
    renderList({});
    expect(screen.queryByLabelText("Filter depo")).toBeNull();
  });
});
