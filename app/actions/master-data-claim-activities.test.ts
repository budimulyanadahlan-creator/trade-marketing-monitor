import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { deleteClaimDocumentTypeAction, saveClaimActivityDocumentsAction } from "./master-data";
import { createClient } from "@/lib/supabase/server";

// Aktivitas Klaim — Fase 2 (plans/plan-aktivitas-klaim-dokumen.md).

const ADMIN = "99999999-9999-4999-8999-999999999999";
const RAFAKSI = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SKP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const VAT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function setupMocks({
  role = "admin",
  upsertError = null,
  activityDocCount = 0,
}: {
  role?: string;
  upsertError?: { message: string } | null;
  activityDocCount?: number;
} = {}) {
  const upsert = vi.fn().mockResolvedValue({ error: upsertError });
  const deleteNot = vi.fn();
  const deleteEq = vi.fn().mockImplementation(() =>
    Object.assign(Promise.resolve({ error: null }), {
      not: deleteNot.mockResolvedValue({ error: null }),
    })
  );
  const remove = vi.fn().mockReturnValue({ eq: deleteEq });
  const docTypeDeleteEq = vi.fn().mockResolvedValue({ error: null });

  const countOf = (count: number) =>
    vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ count, error: null }) });

  (createClient as ReturnType<typeof vi.fn>).mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: ADMIN } } }) },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({ data: { role, is_active: true } }),
            }),
          }),
        };
      }
      if (table === "claim_activity_documents") {
        return { upsert, delete: remove, select: countOf(activityDocCount) };
      }
      if (table === "claim_document_types") {
        return { delete: vi.fn().mockReturnValue({ eq: docTypeDeleteEq }) };
      }
      return { select: countOf(0) };
    }),
  });

  return { upsert, remove, deleteEq, deleteNot, docTypeDeleteEq };
}

beforeEach(() => vi.clearAllMocks());

describe("saveClaimActivityDocumentsAction", () => {
  it("menyimpan dokumen beserta sifatnya dan melepas yang tidak dipilih", async () => {
    const m = setupMocks();

    const result = await saveClaimActivityDocumentsAction(RAFAKSI, [
      { documentTypeId: SKP, isRequired: true },
      { documentTypeId: VAT, isRequired: false },
    ]);

    expect(result).toEqual({});
    expect(m.upsert).toHaveBeenCalledWith(
      [
        { claim_activity_id: RAFAKSI, document_type_id: SKP, is_required: true },
        { claim_activity_id: RAFAKSI, document_type_id: VAT, is_required: false },
      ],
      { onConflict: "claim_activity_id,document_type_id" }
    );
    expect(m.deleteEq).toHaveBeenCalledWith("claim_activity_id", RAFAKSI);
    expect(m.deleteNot).toHaveBeenCalledWith("document_type_id", "in", `(${SKP},${VAT})`);
  });

  it("melepas semua dokumen bila tidak ada yang dipilih", async () => {
    const m = setupMocks();

    expect(await saveClaimActivityDocumentsAction(RAFAKSI, [])).toEqual({});
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.deleteEq).toHaveBeenCalledWith("claim_activity_id", RAFAKSI);
    expect(m.deleteNot).not.toHaveBeenCalled();
  });

  it("tidak melepas apa pun bila penyimpanan gagal", async () => {
    const m = setupMocks({ upsertError: { message: "gagal" } });

    const result = await saveClaimActivityDocumentsAction(RAFAKSI, [
      { documentTypeId: SKP, isRequired: true },
    ]);

    expect(result).toEqual({ error: "gagal" });
    expect(m.remove).not.toHaveBeenCalled();
  });

  it("menolak id yang tidak valid", async () => {
    const m = setupMocks();

    const result = await saveClaimActivityDocumentsAction(RAFAKSI, [
      { documentTypeId: "bukan-uuid", isRequired: true },
    ]);

    expect(result).toEqual({ error: "Input tidak valid" });
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.remove).not.toHaveBeenCalled();
  });

  it.each(["manager", "finance", "distributor", "staff"])("menolak role %s", async (role) => {
    const m = setupMocks({ role });

    const result = await saveClaimActivityDocumentsAction(RAFAKSI, [
      { documentTypeId: SKP, isRequired: true },
    ]);

    expect(result).toEqual({ error: "Anda tidak memiliki akses." });
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.remove).not.toHaveBeenCalled();
  });
});

describe("deleteClaimDocumentTypeAction — dokumen yang dipakai aktivitas", () => {
  it("menolak menghapus dokumen yang masih diminta sebuah aktivitas", async () => {
    const m = setupMocks({ activityDocCount: 1 });

    const result = await deleteClaimDocumentTypeAction(VAT);

    expect(result.error).toContain("masih digunakan");
    expect(m.docTypeDeleteEq).not.toHaveBeenCalled();
  });

  it("menghapus dokumen yang tidak dipakai", async () => {
    const m = setupMocks();

    expect(await deleteClaimDocumentTypeAction(VAT)).toEqual({});
    expect(m.docTypeDeleteEq).toHaveBeenCalledWith("id", VAT);
  });
});
