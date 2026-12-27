import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
}));
vi.mock("@/lib/image-compress", () => ({
  compressImageIfNeeded: vi.fn(),
}));
vi.mock("@/lib/claim-checklist-sync", () => ({
  markChecklistFulfilled: vi.fn(),
}));
vi.mock("@/lib/claim-item-verifications", () => ({
  resetClaimItemToPending: vi.fn(),
}));
vi.mock("@/lib/claim-document-uploaders-data", () => ({
  fetchAppointedUploadersByDocType: vi.fn(),
}));

vi.mock("@/lib/claim-flow-route-data", () => ({
  fetchMayPusatComplete: vi.fn(),
}));

import { POST } from "./route";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { compressImageIfNeeded } from "@/lib/image-compress";
import { markChecklistFulfilled } from "@/lib/claim-checklist-sync";
import { resetClaimItemToPending } from "@/lib/claim-item-verifications";
import { fetchAppointedUploadersByDocType } from "@/lib/claim-document-uploaders-data";
import { fetchMayPusatComplete } from "@/lib/claim-flow-route-data";
import { CLAIM_FLOW_MESSAGES } from "@/lib/claim-flow-route";
import { SPECIAL_UPLOADER_MESSAGES } from "@/lib/claim-document-uploaders";
import { DISTRIBUTOR_GUARD_MESSAGES } from "@/lib/distributor-campaign-guard";

// -------------------------------------------------------
// Mock builder helpers
// -------------------------------------------------------

function makeSelectChain(result: { data: unknown; error?: unknown }) {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue(chain);
  chain.single = vi.fn().mockResolvedValue(result);
  return chain;
}

function makeInsertChain(result: { data: unknown; error?: unknown }) {
  const chain: Record<string, unknown> = {};
  chain.insert = vi.fn().mockReturnValue(chain);
  chain.select = vi.fn().mockReturnValue(chain);
  chain.single = vi.fn().mockResolvedValue(result);
  return chain;
}

// Serves the claim_item_verifications lookup route.ts makes only when the
// campaign is claim_submitted, to check whether this document's item is
// revision_requested (select().eq().eq().eq().maybeSingle()).
function makeVerificationChain(item: { id: string; status: string } | null) {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue(chain);
  chain.maybeSingle = vi.fn().mockResolvedValue({ data: item });
  return chain;
}

function setupMocks(
  opts: Partial<{
    role: string;
    isActive: boolean;
    userDistributorId: string | null;
    campaign: { id: string; status: string; distributor_id?: string | null; claim_submitted_by?: string | null } | null;
    docType: { id: string } | null;
    insertedFile: unknown;
    insertError: { message: string } | null;
    uploadError: { message: string } | null;
    verificationItem: { id: string; status: string } | null;
    appointed: { id: string; role: string; is_active: boolean; distributor_id: string | null }[];
  }> = {}
) {
  const {
    role = "distributor",
    isActive = true,
    userDistributorId = "company-a",
    campaign = { id: "camp-1", status: "ongoing", distributor_id: "company-a" },
    docType = { id: "doc-1" },
    insertedFile = { id: "file-1" },
    insertError = null,
    uploadError = null,
    verificationItem = { id: "item-1", status: "revision_requested" },
    appointed = [],
  } = opts;

  const usersChain = makeSelectChain({
    data: { role, is_active: isActive, distributor_id: userDistributorId, distributor_scope: "pusat" },
  });
  const campaignsChain = makeSelectChain({ data: campaign });
  const docTypesChain = makeSelectChain({ data: docType });
  const filesInsertChain = makeInsertChain({ data: insertedFile, error: insertError });
  const verificationChain = makeVerificationChain(verificationItem);

  const supabase = {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "dist-1" } } }) },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "users") return usersChain;
      if (table === "campaigns") return campaignsChain;
      if (table === "claim_document_types") return docTypesChain;
      if (table === "campaign_files") return filesInsertChain;
      if (table === "claim_item_verifications") return verificationChain;
      return makeSelectChain({ data: null });
    }),
  };

  const storageUpload = vi.fn().mockResolvedValue({ error: uploadError });
  const storageRemove = vi.fn().mockResolvedValue({});
  // Klien service-role: dipakai untuk menulis baris file bila pelakunya admin.
  const adminFilesInsertChain = makeInsertChain({ data: insertedFile, error: insertError });
  const adminClient = {
    storage: {
      from: vi.fn().mockReturnValue({ upload: storageUpload, remove: storageRemove }),
    },
    from: vi.fn().mockReturnValue(adminFilesInsertChain),
  };
  (fetchAppointedUploadersByDocType as ReturnType<typeof vi.fn>).mockResolvedValue(
    new Map(appointed.length > 0 ? [["doc-1", appointed]] : [])
  );

  (createClient as ReturnType<typeof vi.fn>).mockResolvedValue(supabase);
  (createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(adminClient);
  (compressImageIfNeeded as ReturnType<typeof vi.fn>).mockResolvedValue({
    buffer: Buffer.from("compressed-bytes"),
    contentType: "image/jpeg",
  });
  (markChecklistFulfilled as ReturnType<typeof vi.fn>).mockResolvedValue({});
  (resetClaimItemToPending as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

  return {
    supabase,
    adminClient,
    storageUpload,
    storageRemove,
    filesInsertChain,
    adminFilesInsertChain,
    verificationChain,
  };
}

// jsdom's File/FormData globals aren't the same classes Next's NextRequest
// expects internally (undici), so a real multipart body trips a brand check.
// Route logic only ever calls request.formData(), so a minimal fake with a
// duck-typed File-like value is enough and avoids that cross-realm mismatch.
function makeFakeFile(overrides: Partial<{ name: string; type: string; bytes: number[] }> = {}) {
  const bytes = overrides.bytes ?? [1, 2, 3];
  return {
    name: overrides.name ?? "photo.png",
    type: overrides.type ?? "image/png",
    size: bytes.length,
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  };
}

function makeRequest(
  overrides: Partial<{
    file: unknown;
    campaignId: string | null;
    documentTypeId: string | null;
  }> = {}
) {
  const entries = new Map<string, unknown>();
  const file = overrides.file === null ? null : overrides.file ?? makeFakeFile();
  if (file) entries.set("file", file);
  if (overrides.campaignId !== null) {
    entries.set("campaign_id", overrides.campaignId ?? "camp-1");
  }
  if (overrides.documentTypeId !== null) {
    entries.set("document_type_id", overrides.documentTypeId ?? "doc-1");
  }

  return {
    formData: async () => ({
      get: (key: string) => entries.get(key) ?? null,
    }),
  } as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchMayPusatComplete).mockResolvedValue(false);
});

describe("POST /api/upload/claim-document", () => {
  it("uploads a compressed file and marks the checklist item fulfilled", async () => {
    const { storageUpload } = setupMocks();

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.file).toEqual({ id: "file-1" });
    expect(storageUpload).toHaveBeenCalled();
    expect(markChecklistFulfilled).toHaveBeenCalledWith(
      expect.anything(),
      { campaignId: "camp-1", actorId: "dist-1", documentTypeId: "doc-1" }
    );
  });

  it("rejects non-distributor roles", async () => {
    setupMocks({ role: "admin" });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toMatch(/distributor/i);
  });

  it("rejects inactive users", async () => {
    setupMocks({ isActive: false });

    const res = await POST(makeRequest());

    expect(res.status).toBe(403);
  });

  it("rejects when campaign is not visible/found", async () => {
    setupMocks({ campaign: null });

    const res = await POST(makeRequest());

    expect(res.status).toBe(403);
  });

  it("rejects a distributor uploading to a campaign assigned to a different distributor company", async () => {
    setupMocks({
      userDistributorId: "company-a",
      campaign: { id: "camp-1", status: "ongoing", distributor_id: "company-b" },
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toMatch(/bukan milik/i);
  });

  it("rejects an unmapped distributor account even on a campaign with no distributor assigned yet", async () => {
    setupMocks({
      userDistributorId: null,
      campaign: { id: "camp-1", status: "ongoing", distributor_id: null },
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe("Akun Anda belum terhubung ke perusahaan distributor");
  });

  it("rejects a mapped distributor on a campaign with no distributor (Fase 6)", async () => {
    setupMocks({
      userDistributorId: "company-a",
      campaign: { id: "camp-1", status: "ongoing", distributor_id: null },
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe("SKP ini bukan milik distributor Anda");
  });

  it("rejects when campaign status is not editable (e.g. draft)", async () => {
    setupMocks({ campaign: { id: "camp-1", status: "draft", distributor_id: "company-a" } });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toMatch(/Approved|Ongoing|Klaim Diajukan|revisi/i);
  });

  it("rejects missing file", async () => {
    setupMocks();

    const res = await POST(makeRequest({ file: null }));

    expect(res.status).toBe(400);
  });

  it("rejects missing document_type_id", async () => {
    setupMocks();

    const res = await POST(makeRequest({ documentTypeId: null }));

    expect(res.status).toBe(400);
  });

  it("rejects unknown document type", async () => {
    setupMocks({ docType: null });

    const res = await POST(makeRequest());

    expect(res.status).toBe(400);
  });

  it("rejects unsupported file types", async () => {
    setupMocks();
    const file = makeFakeFile({ name: "doc.txt", type: "text/plain" });

    const res = await POST(makeRequest({ file }));

    expect(res.status).toBe(400);
  });

  it("rejects files over 4.4 MB before compressing (below Vercel's 4.5 MB request limit)", async () => {
    const { storageUpload } = setupMocks();
    const file = { ...makeFakeFile(), size: 4_400_001 };

    const res = await POST(makeRequest({ file }));
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toMatch(/4,4 MB/);
    expect(compressImageIfNeeded).not.toHaveBeenCalled();
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("cleans up the uploaded storage object when the DB insert fails", async () => {
    const { storageRemove } = setupMocks({ insertError: { message: "db fail" } });

    const res = await POST(makeRequest());

    expect(res.status).toBe(500);
    expect(storageRemove).toHaveBeenCalled();
  });

  it("rejects when storage upload fails", async () => {
    setupMocks({ uploadError: { message: "storage fail" } });

    const res = await POST(makeRequest());

    expect(res.status).toBe(500);
  });

  // -------------------------------------------------------
  // Phase 3 — revision loop (claim_submitted re-upload)
  // -------------------------------------------------------

  it("rejects claim_submitted when the item's verification isn't revision_requested", async () => {
    setupMocks({
      campaign: { id: "camp-1", status: "claim_submitted", distributor_id: "company-a", claim_submitted_by: "dist-1" },
      verificationItem: { id: "item-1", status: "pending" },
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toMatch(/revisi/i);
  });

  it("rejects claim_submitted when no verification item exists yet for the document", async () => {
    setupMocks({
      campaign: { id: "camp-1", status: "claim_submitted", distributor_id: "company-a", claim_submitted_by: "dist-1" },
      verificationItem: null,
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(400);
  });

  it("rejects a revision upload from a colleague who is not the claim holder (Fase 9)", async () => {
    const { storageUpload } = setupMocks({
      campaign: {
        id: "camp-1",
        status: "claim_submitted",
        distributor_id: "company-a",
        claim_submitted_by: "dist-other",
      },
      verificationItem: { id: "item-1", status: "revision_requested" },
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toMatch(/pemegang klaim/i);
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("allows claim_submitted re-upload when the item is revision_requested, and resets it to pending", async () => {
    const { storageUpload } = setupMocks({
      campaign: { id: "camp-1", status: "claim_submitted", distributor_id: "company-a", claim_submitted_by: "dist-1" },
      verificationItem: { id: "item-1", status: "revision_requested" },
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.file).toEqual({ id: "file-1" });
    expect(storageUpload).toHaveBeenCalled();
    expect(resetClaimItemToPending).toHaveBeenCalledWith(expect.anything(), "camp-1", {
      itemType: "document",
      documentTypeId: "doc-1",
    });
  });

  it("still succeeds even if resetting the verification item fails", async () => {
    setupMocks({
      campaign: { id: "camp-1", status: "claim_submitted", distributor_id: "company-a", claim_submitted_by: "dist-1" },
      verificationItem: { id: "item-1", status: "revision_requested" },
    });
    (resetClaimItemToPending as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("db down")
    );

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
  });

  it("does not reset the verification item for an approved/ongoing upload", async () => {
    setupMocks({ campaign: { id: "camp-1", status: "ongoing", distributor_id: "company-a" } });

    await POST(makeRequest());

    expect(resetClaimItemToPending).not.toHaveBeenCalled();
  });
});

describe("POST /api/upload/claim-document — SKP induk nasional (SKP Nasional Fase 1)", () => {
  it("menolak unggah dokumen klaim pada induk nasional tanpa menyimpan file", async () => {
    const { storageUpload, filesInsertChain } = setupMocks({
      campaign: { id: "camp-1", status: "approved", distributor_id: null, is_national: true } as never,
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toContain("SKP Nasional tidak menerima");
    expect(storageUpload).not.toHaveBeenCalled();
    expect(filesInsertChain.insert).not.toHaveBeenCalled();
  });
});

describe("POST /api/upload/claim-document — item terkunci (Pengunggah Khusus Fase 2)", () => {
  // Akun yang login di semua tes = "dist-1" (perusahaan company-a).
  const meriana = { id: "meriana", role: "distributor", is_active: true, distributor_id: "company-a" };

  it("menolak akun distributor lain mengunggah item terkunci, dengan pesan menyebut Pusat", async () => {
    const { storageUpload, filesInsertChain } = setupMocks({ appointed: [meriana] });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe(SPECIAL_UPLOADER_MESSAGES.uploadedByPusat);
    expect(storageUpload).not.toHaveBeenCalled();
    expect(filesInsertChain.insert).not.toHaveBeenCalled();
    expect(markChecklistFulfilled).not.toHaveBeenCalled();
  });

  it("mengizinkan pengunggah khusus mengunggah item terkunci dan mencentang checklist atas namanya", async () => {
    const { supabase, filesInsertChain } = setupMocks({ appointed: [{ ...meriana, id: "dist-1" }] });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(filesInsertChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ uploaded_by: "dist-1", document_type_id: "doc-1" })
    );
    expect(markChecklistFulfilled).toHaveBeenCalledWith(supabase, {
      campaignId: "camp-1",
      actorId: "dist-1",
      documentTypeId: "doc-1",
    });
  });

  it("mengizinkan pengunggah khusus dari perusahaan induk menurut aturan efektif", async () => {
    setupMocks({
      userDistributorId: "company-a",
      appointed: [{ ...meriana, id: "dist-1", distributor_id: "company-induk" }],
      campaign: {
        id: "camp-1",
        status: "ongoing",
        distributor_id: "company-a",
        distributor: { parent_distributor_id: "company-induk" },
      } as never,
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
  });

  it("mengembalikan item ke aturan lama bila satu-satunya pengunggah khusus nonaktif", async () => {
    setupMocks({ appointed: [{ ...meriana, is_active: false }] });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
  });

  it("tidak memengaruhi SKP perusahaan di luar grup pengunggah khusus", async () => {
    setupMocks({ appointed: [{ ...meriana, distributor_id: "company-z" }] });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
  });

  it("mengizinkan admin mengunggah item terkunci lewat klien sistem", async () => {
    const { adminClient, adminFilesInsertChain, filesInsertChain } = setupMocks({
      role: "admin",
      userDistributorId: null,
      appointed: [meriana],
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(adminFilesInsertChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ uploaded_by: "dist-1", document_type_id: "doc-1" })
    );
    expect(filesInsertChain.insert).not.toHaveBeenCalled();
    expect(markChecklistFulfilled).toHaveBeenCalledWith(adminClient, expect.anything());
  });

  it("tetap menolak admin untuk item yang tidak terkunci", async () => {
    const { storageUpload } = setupMocks({ role: "admin", userDistributorId: null });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toMatch(/distributor/i);
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("menolak role internal lain walaupun item terkunci", async () => {
    setupMocks({ role: "finance", userDistributorId: null, appointed: [meriana] });

    const res = await POST(makeRequest());

    expect(res.status).toBe(403);
  });

  it("pengunggah khusus tetap terikat jendela status yang ada", async () => {
    setupMocks({
      appointed: [{ ...meriana, id: "dist-1" }],
      campaign: { id: "camp-1", status: "paid", distributor_id: "company-a" },
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(400);
  });
});

describe("POST /api/upload/claim-document — jangkauan lintas perusahaan (Pengunggah Khusus Fase 3)", () => {
  // Akun yang login = "dist-1", Pusat perusahaan induk ("induk"). SKP milik
  // anak perusahaan ("anak") → akses SKP-nya hanya lihat.
  const pengunggah = { id: "dist-1", role: "distributor", is_active: true, distributor_id: "induk" };
  const skpAnak = {
    id: "camp-1",
    status: "ongoing",
    distributor_id: "anak",
    distributor: { parent_distributor_id: "induk" },
  };
  const turunan = { ...skpAnak, parent_campaign_id: "induk-nasional", claim_owner_id: "cabang-anak" };

  it("pengunggah khusus induk mengunggah di SKP anak perusahaan yang hanya bisa ia lihat", async () => {
    const { supabase, filesInsertChain } = setupMocks({
      userDistributorId: "induk",
      appointed: [pengunggah],
      campaign: skpAnak as never,
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(filesInsertChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ uploaded_by: "dist-1", document_type_id: "doc-1" })
    );
    // Checklist tercentang atas namanya walau ia tidak punya hak bertindak.
    expect(markChecklistFulfilled).toHaveBeenCalledWith(supabase, {
      campaignId: "camp-1",
      actorId: "dist-1",
      documentTypeId: "doc-1",
    });
  });

  it("pengunggah khusus mengunggah di klaim turunan SKP Nasional milik akun lain", async () => {
    setupMocks({ userDistributorId: "induk", appointed: [pengunggah], campaign: turunan as never });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
  });

  it("menolak klaim turunan yang dibatalkan dengan pesan yang sudah ada", async () => {
    const { storageUpload } = setupMocks({
      userDistributorId: "induk",
      appointed: [pengunggah],
      campaign: { ...turunan, status: "cancelled" } as never,
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe(DISTRIBUTOR_GUARD_MESSAGES.claimCancelled);
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("menolak dokumen lain (tidak terkunci) di SKP anak perusahaan — tetap hanya lihat", async () => {
    const { storageUpload } = setupMocks({
      userDistributorId: "induk",
      appointed: [pengunggah],
      campaign: skpAnak as never,
    });

    const res = await POST(makeRequest({ documentTypeId: "doc-lain" }));
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe(DISTRIBUTOR_GUARD_MESSAGES.parentViewOnly);
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("menolak akun Pusat induk lain yang bukan pengunggah khusus", async () => {
    setupMocks({
      userDistributorId: "induk",
      appointed: [{ ...pengunggah, id: "meriana" }],
      campaign: skpAnak as never,
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(403);
  });

  it("menolak pemilik klaim turunan mengunggah item terkunci miliknya sendiri", async () => {
    const { storageUpload } = setupMocks({
      userDistributorId: "anak",
      appointed: [{ ...pengunggah, id: "meriana" }],
      campaign: { ...turunan, claim_owner_id: "dist-1" } as never,
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe(SPECIAL_UPLOADER_MESSAGES.uploadedByPusat);
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("menolak SKP perusahaan yang tidak terlihat walau akun ditunjuk", async () => {
    setupMocks({
      userDistributorId: "induk",
      appointed: [pengunggah],
      campaign: { id: "camp-1", status: "ongoing", distributor_id: "luar-grup" },
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe(DISTRIBUTOR_GUARD_MESSAGES.otherCompany);
  });
});

describe("POST /api/upload/claim-document — sesudah klaim diajukan (Pengunggah Khusus Fase 4)", () => {
  // "dist-1" = pengunggah khusus; klaim dipegang akun cabang ("cabang-1").
  const pengunggah = { id: "dist-1", role: "distributor", is_active: true, distributor_id: "company-a" };
  const diajukan = {
    id: "camp-1",
    status: "claim_submitted",
    distributor_id: "company-a",
    claim_submitted_by: "cabang-1",
  };

  it("pengunggah khusus (bukan pemegang klaim) mengunggah item terkunci yang masih kosong", async () => {
    const { storageUpload } = setupMocks({
      appointed: [pengunggah],
      campaign: diajukan,
      verificationItem: { id: "item-1", status: "pending" },
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(storageUpload).toHaveBeenCalled();
    expect(markChecklistFulfilled).toHaveBeenCalled();
    // menunggu diperiksa → status item tidak diubah
    expect(resetClaimItemToPending).not.toHaveBeenCalled();
  });

  it("mengizinkan upload walau baris verifikasi dokumen itu belum ada", async () => {
    setupMocks({ appointed: [pengunggah], campaign: diajukan, verificationItem: null });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(resetClaimItemToPending).not.toHaveBeenCalled();
  });

  it("upload saat diminta revisi mengembalikan item ke menunggu diperiksa", async () => {
    setupMocks({
      appointed: [pengunggah],
      campaign: diajukan,
      verificationItem: { id: "item-1", status: "revision_requested" },
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(resetClaimItemToPending).toHaveBeenCalledWith(expect.anything(), "camp-1", {
      itemType: "document",
      documentTypeId: "doc-1",
    });
  });

  it("menolak setelah Finance Accept, dengan pesan jelas", async () => {
    const { storageUpload } = setupMocks({
      appointed: [pengunggah],
      campaign: diajukan,
      verificationItem: { id: "item-1", status: "accepted" },
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toBe(SPECIAL_UPLOADER_MESSAGES.itemAccepted);
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("menolak pada status terverifikasi, siap bayar, dibayar, dan selesai", async () => {
    for (const status of ["claim_verified", "ready_to_pay", "paid", "completed"]) {
      const { storageUpload } = setupMocks({
        appointed: [pengunggah],
        campaign: { ...diajukan, status },
      });

      const res = await POST(makeRequest());
      const json = await res.json();

      expect(res.status).toBe(400);
      expect(json.error).toBe(SPECIAL_UPLOADER_MESSAGES.statusClosed);
      expect(storageUpload).not.toHaveBeenCalled();
    }
  });

  it("pemegang klaim cabang tetap ditolak untuk item terkunci, juga saat diminta revisi", async () => {
    const { storageUpload } = setupMocks({
      appointed: [{ ...pengunggah, id: "meriana" }],
      campaign: { ...diajukan, claim_submitted_by: "dist-1" },
      verificationItem: { id: "item-1", status: "revision_requested" },
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toBe(SPECIAL_UPLOADER_MESSAGES.uploadedByPusat);
    expect(storageUpload).not.toHaveBeenCalled();
  });

  it("admin mengunggah item terkunci sesudah klaim diajukan selama belum Accept", async () => {
    setupMocks({
      role: "admin",
      appointed: [{ ...pengunggah, id: "meriana" }],
      campaign: diajukan,
      verificationItem: { id: "item-1", status: "pending" },
    });
    expect((await POST(makeRequest())).status).toBe(200);

    setupMocks({
      role: "admin",
      appointed: [{ ...pengunggah, id: "meriana" }],
      campaign: diajukan,
      verificationItem: { id: "item-1", status: "accepted" },
    });
    expect((await POST(makeRequest())).status).toBe(400);
  });

  it("regresi: item tidak terkunci tetap hanya untuk pemegang klaim saat diminta revisi", async () => {
    // tidak ada penunjukan → aturan lama; "dist-1" bukan pemegang klaim
    setupMocks({ campaign: diajukan, verificationItem: { id: "item-1", status: "revision_requested" } });
    const bukanPemegang = await POST(makeRequest());
    expect(bukanPemegang.status).toBe(403);
    expect((await bukanPemegang.json()).error).toMatch(/pemegang klaim/i);

    // pemegang klaim, item masih menunggu diperiksa → tetap terkunci
    setupMocks({
      campaign: { ...diajukan, claim_submitted_by: "dist-1" },
      verificationItem: { id: "item-1", status: "pending" },
    });
    expect((await POST(makeRequest())).status).toBe(400);
  });
});

describe("POST /api/upload/claim-document — Menunggu Pusat (Alur Klaim via Pusat Fase 2)", () => {
  const meriana = { id: "meriana", role: "distributor", is_active: true, distributor_id: "company-a" };
  const skp = { id: "camp-1", status: "pusat_review", distributor_id: "company-a" };

  it("menolak cabang mengunggah dokumen klaim selama Menunggu Pusat, dengan pesan jelas", async () => {
    const { storageUpload, filesInsertChain } = setupMocks({ campaign: skp });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error).toBe(CLAIM_FLOW_MESSAGES.branchLocked);
    expect(storageUpload).not.toHaveBeenCalled();
    expect(filesInsertChain.insert).not.toHaveBeenCalled();
  });

  it("petugas Pusat tetap mengunggah dokumen terkuncinya selama Menunggu Pusat", async () => {
    const { filesInsertChain } = setupMocks({
      campaign: skp,
      appointed: [{ ...meriana, id: "dist-1" }],
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(filesInsertChain.insert).toHaveBeenCalled();
    expect(resetClaimItemToPending).not.toHaveBeenCalled();
  });
});

describe("POST /api/upload/claim-document — dokumen yang boleh dilengkapi Pusat (Aktivitas Klaim Fase 9)", () => {
  // "dist-1" = petugas Pusat; klaim dikirim akun cabang ("cabang-1").
  const skp = {
    id: "camp-1",
    status: "pusat_review",
    distributor_id: "company-a",
    claim_submitted_by: "cabang-1",
  };
  const diajukan = { ...skp, status: "claim_submitted" };
  const skpAnak = {
    ...skp,
    distributor_id: "anak",
    distributor: { parent_distributor_id: "company-a" },
  };

  beforeEach(() => {
    vi.mocked(fetchMayPusatComplete).mockResolvedValue(true);
  });

  it("petugas Pusat menambah file selama Menunggu Pusat, atas namanya sendiri", async () => {
    const { supabase, adminClient, filesInsertChain } = setupMocks({ campaign: skp });

    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(filesInsertChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ uploaded_by: "dist-1", document_type_id: "doc-1" })
    );
    expect(markChecklistFulfilled).toHaveBeenCalledWith(supabase, expect.anything());
    expect(resetClaimItemToPending).not.toHaveBeenCalled();
    expect(fetchMayPusatComplete).toHaveBeenCalledWith(adminClient, {
      actorId: "dist-1",
      documentTypeId: "doc-1",
      campaign: { distributor_id: "company-a", distributor_parent_id: null },
    });
  });

  it("menjangkau SKP anak perusahaan yang hanya bisa ia lihat", async () => {
    setupMocks({ campaign: skpAnak });
    expect((await POST(makeRequest())).status).toBe(200);
  });

  it("akun Pusat lain tetap ditolak", async () => {
    vi.mocked(fetchMayPusatComplete).mockResolvedValue(false);

    setupMocks({ campaign: skp });
    const own = await POST(makeRequest());
    expect(own.status).toBe(400);
    expect((await own.json()).error).toBe(CLAIM_FLOW_MESSAGES.branchLocked);

    setupMocks({ campaign: skpAnak });
    const child = await POST(makeRequest());
    expect(child.status).toBe(403);
    expect((await child.json()).error).toBe(DISTRIBUTOR_GUARD_MESSAGES.parentViewOnly);
  });

  it("saat revisi diminta, petugas Pusat (bukan pemegang klaim) memperbaiki dan item kembali menunggu", async () => {
    for (const campaign of [diajukan, { ...skpAnak, status: "claim_submitted" }]) {
      vi.mocked(resetClaimItemToPending).mockClear();
      setupMocks({ campaign });

      expect((await POST(makeRequest())).status).toBe(200);
      expect(resetClaimItemToPending).toHaveBeenCalledTimes(1);
    }
  });

  it("ditolak di Finance bila item tidak sedang diminta revisi", async () => {
    for (const status of ["pending", "accepted"]) {
      const { storageUpload } = setupMocks({
        campaign: diajukan,
        verificationItem: { id: "item-1", status },
      });
      expect((await POST(makeRequest())).status).toBe(400);
      expect(storageUpload).not.toHaveBeenCalled();
    }
  });

  it("tidak membuka SKP anak perusahaan sebelum klaim dikirim atau setelah disetujui Finance", async () => {
    for (const status of ["approved", "ongoing", "claim_verified", "paid"]) {
      const { storageUpload } = setupMocks({ campaign: { ...skpAnak, status } });
      expect((await POST(makeRequest())).status).toBe(403);
      expect(storageUpload).not.toHaveBeenCalled();
    }
  });

  it("dokumen terkunci untuk akun lain tidak terbuka lewat tanda ini", async () => {
    setupMocks({
      campaign: skp,
      appointed: [{ id: "akun-lain", role: "distributor", is_active: true, distributor_id: "company-a" }],
    });
    const res = await POST(makeRequest());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(SPECIAL_UPLOADER_MESSAGES.uploadedByPusat);
  });
});
