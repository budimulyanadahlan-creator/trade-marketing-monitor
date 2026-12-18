/**
 * Rute alur klaim (Alur Klaim via Pusat, plans/prd-alur-klaim-via-pusat.md).
 *
 * Sumber kebenaran sisi aplikasi untuk: berlaku-tidaknya tahap Pusat pada
 * sebuah SKP, siapa pelakunya, dan perpindahan status yang diizinkan.
 *
 * "Petugas Pusat efektif" = pengunggah khusus efektif jenis dokumen Surat
 * Pengantar Klaim di perusahaan SKP atau induknya. Aturan keefektifannya
 * dipakai ulang dari lib/claim-document-uploaders.ts tanpa diubah. Ada
 * petugas → jalur Pusat (cabang → Pusat → Finance). Daftar kosong → jalur
 * langsung (cabang → Finance). Klaim turunan SKP Nasional membawa
 * distributor_id perusahaan pemiliknya, jadi otomatis mengikuti perusahaan
 * pemilik klaim.
 *
 * Fase 2: Kirim ke Pusat (Disetujui / Berjalan / Dibayar → Menunggu Pusat)
 * dan kunci dokumen cabang selama Menunggu Pusat.
 * Fase 3: Teruskan ke Finance (Menunggu Pusat → Klaim Diajukan) dengan
 * No. / Nilai / Tanggal Invoice dari petugas Pusat.
 *
 * Murni, tanpa I/O. Padanan database: fungsi claim_pusat_officer_ids,
 * send_claim_to_pusat, dan forward_claim_to_finance, serta trigger
 * campaigns_guard_pusat_review (migrasi 089, 090).
 */

import {
  effectiveSpecialUploaderIds,
  type AppointedUploader,
  type SpecialUploaderCampaign,
} from "@/lib/claim-document-uploaders";

/**
 * Nama jenis dokumen yang penunjukannya menentukan petugas Pusat. Dicari
 * lewat data (tabel claim_document_types), tidak ada ID yang ditanam.
 */
export const PUSAT_DOCUMENT_TYPE_NAME = "Surat Pengantar Klaim";

export function isPusatDocumentTypeName(name: string | null | undefined): boolean {
  return !!name && name.trim().toLowerCase() === PUSAT_DOCUMENT_TYPE_NAME.toLowerCase();
}

export const CLAIM_FLOW_MESSAGES = {
  notAllowedRole: "Hanya distributor atau admin yang dapat mengirim klaim ke Pusat",
  nationalParent: "SKP Nasional tidak dikirim ke Pusat — klaim dikirim dari klaim turunannya",
  noPusatStage:
    "Perusahaan distributor SKP ini tidak punya petugas Pusat — klaim diajukan langsung ke Finance",
  alreadyAtPusat: "Klaim ini sudah dikirim dan sedang menunggu Pusat",
  sendStatusClosed:
    "Klaim hanya dapat dikirim ke Pusat saat SKP berstatus Disetujui, Berjalan, atau Dibayar",
  branchLocked:
    "Klaim sedang menunggu Pusat — dokumen tidak dapat diubah sampai Pusat meneruskan atau mengembalikannya",
  forwardNotOfficer: "Hanya petugas Pusat atau admin yang dapat meneruskan klaim ke Finance",
  forwardStatusClosed: "Hanya klaim berstatus Menunggu Pusat yang dapat diteruskan ke Finance",
  invoiceNumberRequired: "No. Invoice harus diisi",
  invoiceAmountInvalid: "Nilai Invoice harus lebih dari 0",
  invoiceDateRequired: "Tanggal Invoice harus diisi",
  invoiceDateFuture: "Tanggal Invoice tidak boleh lebih dari hari ini",
  pusatDocumentMissing:
    "Surat Pengantar Klaim belum diunggah — unggah dulu sebelum meneruskan ke Finance",
} as const;

/** ID akun petugas Pusat efektif sebuah SKP. */
export function pusatOfficerIds(
  campaign: SpecialUploaderCampaign,
  appointedForPusatDocument: AppointedUploader[]
): string[] {
  return effectiveSpecialUploaderIds(campaign, appointedForPusatDocument);
}

export type ClaimFlowRoute = "pusat" | "direct";

export function claimFlowRoute(officerIds: string[]): ClaimFlowRoute {
  return officerIds.length > 0 ? "pusat" : "direct";
}

/** Status asal yang boleh dikirim ke Pusat. */
export const SEND_TO_PUSAT_STATUSES: readonly string[] = ["approved", "ongoing", "paid"];

function isAdminRole(role: string): boolean {
  return role === "admin" || role === "superadmin";
}

/**
 * Pesan penolakan Kirim ke Pusat, atau null jika boleh. `accessError` = hasil
 * distributorClaimActionError untuk akun ini (null untuk admin / akun yang
 * boleh bertindak).
 */
export function sendToPusatError(input: {
  actor: { id: string; role: string };
  campaign: { status: string; is_national?: boolean | null };
  officerIds: string[];
  accessError: string | null;
}): string | null {
  const m = CLAIM_FLOW_MESSAGES;
  const { actor, campaign } = input;
  if (actor.role !== "distributor" && !isAdminRole(actor.role)) return m.notAllowedRole;
  if (campaign.is_national) return m.nationalParent;
  if (!isAdminRole(actor.role) && input.accessError) return input.accessError;
  if (claimFlowRoute(input.officerIds) !== "pusat") return m.noPusatStage;
  if (campaign.status === "pusat_review") return m.alreadyAtPusat;
  if (!SEND_TO_PUSAT_STATUSES.includes(campaign.status)) return m.sendStatusClosed;
  return null;
}

// ============================================================
// Invoice Pusat + Teruskan ke Finance (Fase 3)
// ============================================================

/** Isian invoice. `date` = "YYYY-MM-DD". */
export type ClaimInvoiceInput = {
  number: string | null | undefined;
  amount: number | null | undefined;
  date: string | null | undefined;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Tanggal hari ini (WIB) sebagai "YYYY-MM-DD" — batas atas Tanggal Invoice. */
export function todayInJakarta(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(now);
}

/**
 * Pesan penolakan isian invoice, atau null jika lengkap: No. Invoice terisi,
 * Nilai Invoice bilangan bulat > 0, Tanggal Invoice terisi dan tidak melewati
 * `today` ("YYYY-MM-DD", WIB).
 */
export function claimInvoiceError(invoice: ClaimInvoiceInput, today: string): string | null {
  const m = CLAIM_FLOW_MESSAGES;
  if (!invoice.number || !invoice.number.trim()) return m.invoiceNumberRequired;
  if (
    typeof invoice.amount !== "number" ||
    !Number.isSafeInteger(invoice.amount) ||
    invoice.amount <= 0
  ) {
    return m.invoiceAmountInvalid;
  }
  if (!invoice.date || !ISO_DATE.test(invoice.date) || Number.isNaN(Date.parse(invoice.date))) {
    return m.invoiceDateRequired;
  }
  if (invoice.date > today) return m.invoiceDateFuture;
  return null;
}

/**
 * Pesan penolakan Teruskan ke Finance, atau null jika boleh.
 *
 * `pusatDocument` = keadaan Surat Pengantar Klaim pada SKP ini: `required`
 * bila kategori promosinya mencantumkan dokumen itu di syarat klaim. File
 * hanya wajib bila `required`. Dokumen cabang yang kurang tidak diperiksa di
 * sini — itu hanya peringatan.
 */
export function forwardToFinanceError(input: {
  actor: { id: string; role: string };
  campaign: { status: string };
  officerIds: string[];
  invoice: ClaimInvoiceInput;
  today: string;
  pusatDocument: { required: boolean; fileCount: number };
}): string | null {
  const m = CLAIM_FLOW_MESSAGES;
  const { actor } = input;
  if (!isAdminRole(actor.role) && !input.officerIds.includes(actor.id)) return m.forwardNotOfficer;
  if (input.campaign.status !== "pusat_review") return m.forwardStatusClosed;
  const invoiceError = claimInvoiceError(input.invoice, input.today);
  if (invoiceError) return invoiceError;
  if (input.pusatDocument.required && input.pusatDocument.fileCount === 0) {
    return m.pusatDocumentMissing;
  }
  return null;
}

/**
 * Label item nominal pada verifikasi: klaim yang membawa invoice (masuk lewat
 * Teruskan ke Finance) menampilkan "Nilai Invoice"; klaim lama dengan nominal
 * ketikan cabang tetap "Nominal Klaim".
 */
export const CLAIM_INVOICE_ITEM_LABEL = "Nilai Invoice";

/**
 * Pesan penolakan upload / hapus dokumen CABANG selama Menunggu Pusat, atau
 * null di status lain. Tidak dipakai untuk dokumen terkunci yang dikerjakan
 * petugas Pusat / admin — mereka memakai jendela status item terkunci
 * (specialDocumentWindowError).
 */
export function pusatReviewBranchLockError(status: string | null | undefined): string | null {
  return status === "pusat_review" ? CLAIM_FLOW_MESSAGES.branchLocked : null;
}

// ============================================================
// Daftar kerja "Menunggu Pusat" (menggantikan "Menunggu Surat Pengantar")
//
// 1 = item dokumen terkunci diminta revisi Finance (klaim sudah di Finance)
// 2 = klaim Menunggu Pusat dan akun ini petugas Pusat efektifnya
// 3 = klaim sudah di Finance tetapi dokumen terkunci belum ada filenya
//     (klaim yang diajukan sebelum alur Pusat berlaku)
//
// SKP Disetujui / Berjalan yang belum dikirim cabang tidak lagi masuk: belum
// ada yang menunggu Pusat di sana.
// ============================================================

export type PusatWorklistPriority = 1 | 2 | 3;

/**
 * `legacyPriority` = hasil computeSpecialUploaderWorklist untuk SKP ini
 * (lib/claim-document-worklist.ts), hanya dipakai saat Klaim Diajukan.
 */
export function pusatWorklistPriority(
  campaign: { status: string; is_national?: boolean | null },
  isOfficer: boolean,
  legacyPriority: 1 | 2 | 3 | undefined
): PusatWorklistPriority | null {
  if (campaign.is_national) return null;
  if (campaign.status === "pusat_review") return isOfficer ? 2 : null;
  if (campaign.status === "claim_submitted") {
    if (legacyPriority === 1) return 1;
    if (legacyPriority === 2) return 3;
  }
  return null;
}

export const PUSAT_WORKLIST_LABEL = "Menunggu Pusat";

export const PUSAT_WORKLIST_PRIORITY_LABELS: Record<PusatWorklistPriority, string> = {
  1: "Revisi diminta",
  2: "Menunggu Pusat",
  3: "Di Finance — dokumen belum ada",
};
