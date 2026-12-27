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
 * Fase 4: Kembalikan ke Cabang (catatan wajib) dan Tarik Kembali oleh
 * pengirim — keduanya Menunggu Pusat → status semula.
 * Fase 5: Tarik ke Pusat oleh petugas Pusat setelah klaim diteruskan (Klaim
 * Diajukan jalur Pusat → Menunggu Pusat), selama belum Terverifikasi.
 * Fase 6: revisi Finance diarahkan ke pemilik item, dan petugas Pusat
 * mengubah invoice saat Nilai Invoice diminta revisi (klaim tetap di Finance).
 * Fase 7: jalur tanpa Pusat — cabang Submit Klaim langsung ke Finance dengan
 * No. / Nilai / Tanggal Invoice (Disetujui / Berjalan / Dibayar → Klaim
 * Diajukan), dan pemegang klaim memperbaiki invoicenya sendiri saat direvisi.
 * Fase 8: realisasi SKP distributor hanya dari invoice klaim — satu baris per
 * siklus klaim; realisasi lama siklus berjalan menjadi isian awal invoice dan
 * digantikan saat disimpan.
 * Fase 9: kabar disetujui / dibayar ke cabang pemegang klaim dan petugas Pusat.
 *
 * Murni, tanpa I/O. Padanan database: fungsi claim_pusat_officer_ids,
 * send_claim_to_pusat, forward_claim_to_finance, return_claim_to_cabang,
 * withdraw_claim_from_pusat, pull_claim_back_to_pusat, update_claim_invoice,
 * submit_claim_direct, dan claim_cycle_store_invoice, serta trigger
 * campaigns_guard_pusat_review dan realizations_guard_distributor_skp (migrasi
 * 089, 090, 091, 092, 093, 094, 095).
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
  activityMissing: "Aktivitas Klaim belum ditentukan, hubungi admin",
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
  returnNotOfficer: "Hanya petugas Pusat atau admin yang dapat mengembalikan klaim ke cabang",
  returnStatusClosed: "Hanya klaim berstatus Menunggu Pusat yang dapat dikembalikan ke cabang",
  returnNoteRequired: "Catatan untuk cabang harus diisi",
  returnNoteTooLong: "Catatan untuk cabang paling banyak 1.000 karakter",
  withdrawNotSender:
    "Hanya akun yang mengirim klaim ini atau admin yang dapat menariknya kembali",
  withdrawStatusClosed: "Klaim hanya dapat ditarik kembali selama menunggu Pusat",
  pullNotOfficer: "Hanya petugas Pusat atau admin yang dapat menarik klaim ke Pusat",
  pullAlreadyVerified: "Klaim sudah disetujui Finance — tidak dapat ditarik ke Pusat",
  pullStatusClosed: "Hanya klaim yang sudah diteruskan ke Finance yang dapat ditarik ke Pusat",
  pullNotPusatRoute: "Klaim ini tidak diteruskan lewat Pusat — tidak dapat ditarik ke Pusat",
  cancelPusatRoute:
    "Klaim ini diteruskan lewat Pusat — hanya petugas Pusat yang dapat menariknya kembali dari Finance",
  invoiceEditNotOfficer: "Hanya petugas Pusat atau admin yang dapat mengubah invoice klaim ini",
  invoiceEditStatusClosed:
    "Invoice hanya dapat diubah di sini saat klaim berstatus Klaim Diajukan",
  invoiceEditNotHolder: "Hanya pemegang klaim atau admin yang dapat mengubah invoice klaim ini",
  invoiceEditNoInvoice: "Klaim ini tidak membawa invoice — tidak ada invoice yang dapat diubah",
  invoiceEditNotRevision:
    "Invoice hanya dapat diubah saat Finance meminta revisi atas Nilai Invoice",
  invoiceUnchanged: "Invoice belum diubah — ubah No., Nilai, atau Tanggal Invoice",
  submitNotAllowedRole: "Hanya distributor atau admin yang dapat mengajukan klaim",
  submitNationalParent:
    "SKP Nasional tidak menerima pengajuan klaim — klaim diajukan dari klaim turunannya",
  submitHasPusatStage:
    "Perusahaan distributor SKP ini punya petugas Pusat — klaim dikirim lewat Kirim ke Pusat",
  submitStatusClosed:
    "Klaim hanya dapat diajukan saat SKP berstatus Disetujui, Berjalan, atau Dibayar",
  manualRealizationDistributor:
    "Realisasi SKP distributor berasal dari invoice klaim — tidak dicatat lewat Tambah Realisasi",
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
  /** SKP wajib beraktivitas klaim tetapi masih kosong (claimActivityMissing). */
  activityMissing?: boolean;
}): string | null {
  const m = CLAIM_FLOW_MESSAGES;
  const { actor, campaign } = input;
  if (actor.role !== "distributor" && !isAdminRole(actor.role)) return m.notAllowedRole;
  if (campaign.is_national) return m.nationalParent;
  if (!isAdminRole(actor.role) && input.accessError) return input.accessError;
  if (claimFlowRoute(input.officerIds) !== "pusat") return m.noPusatStage;
  if (campaign.status === "pusat_review") return m.alreadyAtPusat;
  if (!SEND_TO_PUSAT_STATUSES.includes(campaign.status)) return m.sendStatusClosed;
  if (input.activityMissing) return m.activityMissing;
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

/** Nama dokumen wajib yang belum ada filenya, dipisah menurut penyedianya. */
export type MissingClaimDocuments = {
  /** Terkunci untuk Pusat pada SKP ini: menahan Teruskan ke Finance. */
  pusat: string[];
  /** Tugas cabang: hanya peringatan. */
  cabang: string[];
};

/**
 * Pembagiannya mengikuti kunci (pengunggah khusus efektif), bukan nama dokumen
 * (Aktivitas Klaim Fase 8). Dokumen opsional tidak pernah dihitung. Padanan
 * database untuk bagian `pusat`: claim_missing_pusat_documents (migrasi 109).
 */
export function missingRequiredDocuments(
  documents: { name: string; isRequired: boolean; hasFile: boolean; locked: boolean }[]
): MissingClaimDocuments {
  const missing = documents.filter((d) => d.isRequired && !d.hasFile);
  return {
    pusat: missing.filter((d) => d.locked).map((d) => d.name),
    cabang: missing.filter((d) => !d.locked).map((d) => d.name),
  };
}

export function pusatDocumentsMissingMessage(names: string[]): string {
  return `${names.join(", ")} belum diunggah — unggah dulu sebelum meneruskan ke Finance`;
}

/**
 * Pesan penolakan Teruskan ke Finance, atau null jika boleh.
 *
 * `missingPusatDocuments` = bagian `pusat` dari missingRequiredDocuments.
 * Dokumen cabang yang kurang tidak diperiksa di sini — itu hanya peringatan.
 */
export function forwardToFinanceError(input: {
  actor: { id: string; role: string };
  campaign: { status: string };
  officerIds: string[];
  invoice: ClaimInvoiceInput;
  today: string;
  missingPusatDocuments: string[];
  /** SKP wajib beraktivitas klaim tetapi masih kosong (claimActivityMissing). */
  activityMissing?: boolean;
}): string | null {
  const m = CLAIM_FLOW_MESSAGES;
  const { actor } = input;
  if (!isAdminRole(actor.role) && !input.officerIds.includes(actor.id)) return m.forwardNotOfficer;
  if (input.campaign.status !== "pusat_review") return m.forwardStatusClosed;
  if (input.activityMissing) return m.activityMissing;
  const invoiceError = claimInvoiceError(input.invoice, input.today);
  if (invoiceError) return invoiceError;
  if (input.missingPusatDocuments.length > 0) {
    return pusatDocumentsMissingMessage(input.missingPusatDocuments);
  }
  return null;
}

// ============================================================
// Submit Klaim tanpa tahap Pusat (Fase 7)
//
// Perusahaan tanpa petugas Pusat efektif: cabang mengajukan klaim langsung ke
// Finance dan menulis invoicenya sendiri. Dokumen yang kurang tidak diperiksa
// di sini — itu hanya peringatan.
// ============================================================

/** Status asal yang boleh diajukan langsung ke Finance. */
export const SUBMIT_DIRECT_STATUSES: readonly string[] = ["approved", "ongoing", "paid"];

/**
 * Pesan penolakan Submit Klaim (jalur tanpa Pusat), atau null jika boleh.
 * `accessError` = hasil distributorClaimActionError untuk akun ini.
 */
export function submitClaimDirectError(input: {
  actor: { id: string; role: string };
  campaign: { status: string; is_national?: boolean | null };
  officerIds: string[];
  accessError: string | null;
  invoice: ClaimInvoiceInput;
  today: string;
  /** SKP wajib beraktivitas klaim tetapi masih kosong (claimActivityMissing). */
  activityMissing?: boolean;
}): string | null {
  const m = CLAIM_FLOW_MESSAGES;
  const { actor, campaign } = input;
  if (actor.role !== "distributor" && !isAdminRole(actor.role)) return m.submitNotAllowedRole;
  if (campaign.is_national) return m.submitNationalParent;
  if (!isAdminRole(actor.role) && input.accessError) return input.accessError;
  if (claimFlowRoute(input.officerIds) === "pusat") return m.submitHasPusatStage;
  if (!SUBMIT_DIRECT_STATUSES.includes(campaign.status)) return m.submitStatusClosed;
  if (input.activityMissing) return m.activityMissing;
  return claimInvoiceError(input.invoice, input.today);
}

// ============================================================
// Realisasi di SKP distributor (Fase 8)
//
// Di SKP yang punya distributor, realisasi berasal dari invoice klaim: Finance
// tidak menambah realisasi sendiri, dan invoice disimpan sebagai SATU baris
// realisasi per siklus klaim. Siklus berganti setiap kali SKP ditandai Dibayar
// (campaigns.claim_cycle_started_at). Realisasi yang sudah dicatat pada siklus
// berjalan menjadi isian awal invoice dan digantikan saat invoice disimpan.
// ============================================================

/** Pesan penolakan Tambah Realisasi di SKP distributor, atau null jika boleh. */
export function manualRealizationError(campaign: {
  distributor_id?: string | null;
}): string | null {
  return campaign.distributor_id ? CLAIM_FLOW_MESSAGES.manualRealizationDistributor : null;
}

/** Baris realisasi sebuah SKP, seperlunya untuk menyusun isian invoice. */
export type CycleRealization = {
  id: string;
  invoice_number: string | null;
  amount: number;
  /** "YYYY-MM-DD" */
  realization_date: string;
  /** Waktu baris dibuat (ISO). */
  created_at: string;
};

export type ClaimInvoiceDraft = {
  /** Isian awal formulir invoice; null = formulir kosong. */
  prefill: { number: string; amount: number; date: string } | null;
  /**
   * Asal isian: "saved" = invoice siklus ini yang sudah tersimpan;
   * "realizations" = realisasi yang dicatat Finance pada siklus berjalan.
   */
  source: "saved" | "realizations" | null;
  /** Catatan realisasi siklus berjalan yang digantikan saat invoice disimpan. */
  replacedCount: number;
  replacedTotal: number;
  /**
   * Total realisasi yang tetap ada setelah invoice disimpan (siklus yang sudah
   * dibayar). Total SKP sesudahnya = angka ini + Nilai Invoice.
   */
  keptTotal: number;
};

function timeOf(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  return Date.parse(iso);
}

/**
 * Isian awal invoice dan akibat menyimpannya. Padanan fungsi database
 * claim_cycle_store_invoice (migrasi 095) — aturannya harus sama:
 *
 *   - baris invoice = baris yang ditunjuk `pointerId` bila masih ada;
 *   - baris siklus berjalan = dibuat setelah `cycleStartedAt` (kosong = semua);
 *   - `newCycle` (kiriman pertama setelah Dibayar) = selalu baris baru, tidak
 *     ada yang digantikan, formulir kosong;
 *   - tanpa baris invoice, realisasi siklus berjalan menjadi isian awal: Nilai
 *     = jumlahnya, No. dan Tanggal = baris terbaru.
 */
export function claimInvoiceDraft(input: {
  realizations: CycleRealization[];
  /** campaigns.claim_invoice_realization_id; null bila siklus baru. */
  pointerId: string | null;
  /** campaigns.claim_cycle_started_at */
  cycleStartedAt: string | null;
  newCycle: boolean;
}): ClaimInvoiceDraft {
  const { realizations } = input;
  const total = realizations.reduce((sum, r) => sum + r.amount, 0);
  const saved = input.pointerId
    ? (realizations.find((r) => r.id === input.pointerId) ?? null)
    : null;

  const floor = timeOf(input.cycleStartedAt);
  const replaced = input.newCycle
    ? []
    : realizations.filter(
        (r) => r.id !== saved?.id && (Number.isNaN(floor) || timeOf(r.created_at) > floor)
      );
  const replacedTotal = replaced.reduce((sum, r) => sum + r.amount, 0);
  const keptTotal = total - replacedTotal - (saved?.amount ?? 0);

  if (saved) {
    return {
      prefill: {
        number: saved.invoice_number ?? "",
        amount: saved.amount,
        date: saved.realization_date,
      },
      source: "saved",
      replacedCount: replaced.length,
      replacedTotal,
      keptTotal,
    };
  }

  if (replaced.length === 0) {
    return { prefill: null, source: null, replacedCount: 0, replacedTotal: 0, keptTotal };
  }

  const latest = replaced.reduce((a, b) => {
    const ta = timeOf(a.created_at);
    const tb = timeOf(b.created_at);
    if (tb !== ta) return tb > ta ? b : a;
    if (b.realization_date !== a.realization_date) {
      return b.realization_date > a.realization_date ? b : a;
    }
    return b.id > a.id ? b : a;
  });
  return {
    prefill: {
      number: latest.invoice_number ?? "",
      amount: replacedTotal,
      date: latest.realization_date,
    },
    source: "realizations",
    replacedCount: replaced.length,
    replacedTotal,
    keptTotal,
  };
}

/**
 * Kelebihan total invoice atas budget SKP setelah invoice ini disimpan; 0 bila
 * tidak melebihi. Hanya peringatan — tidak pernah memblokir.
 */
export function claimInvoiceOverBudget(input: {
  keptTotal: number;
  invoiceAmount: number;
  requestedBudget: number | null | undefined;
}): number {
  const budget = input.requestedBudget ?? 0;
  if (budget <= 0 || !(input.invoiceAmount > 0)) return 0;
  return Math.max(0, input.keptTotal + input.invoiceAmount - budget);
}

// ============================================================
// Kembalikan ke Cabang + Tarik Kembali (Fase 4)
//
// Keduanya memulihkan status semula (Disetujui / Berjalan / Dibayar) yang
// dicatat saat klaim masuk Menunggu Pusat.
// ============================================================

/** Panjang maksimum catatan pengembalian. */
export const PUSAT_RETURN_NOTE_MAX_LENGTH = 1000;

/**
 * Pesan penolakan Kembalikan ke Cabang, atau null jika boleh. Hanya petugas
 * Pusat efektif atau admin, hanya dari Menunggu Pusat, catatan wajib.
 */
export function returnToCabangError(input: {
  actor: { id: string; role: string };
  campaign: { status: string };
  officerIds: string[];
  note: string | null | undefined;
}): string | null {
  const m = CLAIM_FLOW_MESSAGES;
  const { actor } = input;
  if (!isAdminRole(actor.role) && !input.officerIds.includes(actor.id)) return m.returnNotOfficer;
  if (input.campaign.status !== "pusat_review") return m.returnStatusClosed;
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (!note) return m.returnNoteRequired;
  if (note.length > PUSAT_RETURN_NOTE_MAX_LENGTH) return m.returnNoteTooLong;
  return null;
}

/**
 * Pesan penolakan Tarik Kembali, atau null jika boleh. Hanya selama Menunggu
 * Pusat, dan hanya oleh akun yang mengirim klaim itu (`claim_submitted_by`)
 * atau admin. Rekan seregion dan petugas Pusat tidak menarik klaim orang lain
 * — petugas Pusat memakai Kembalikan ke Cabang, yang mewajibkan catatan.
 * `accessError` = hasil distributorClaimActionError untuk akun ini.
 */
export function withdrawFromPusatError(input: {
  actor: { id: string; role: string };
  campaign: { status: string; claim_submitted_by: string | null };
  accessError: string | null;
}): string | null {
  const m = CLAIM_FLOW_MESSAGES;
  const { actor, campaign } = input;
  if (actor.role !== "distributor" && !isAdminRole(actor.role)) return m.withdrawNotSender;
  if (campaign.status !== "pusat_review") return m.withdrawStatusClosed;
  if (isAdminRole(actor.role)) return null;
  if (input.accessError) return input.accessError;
  if (!campaign.claim_submitted_by || campaign.claim_submitted_by !== actor.id) {
    return m.withdrawNotSender;
  }
  return null;
}

// ============================================================
// Tarik ke Pusat (Fase 5)
//
// Setelah diteruskan, hanya petugas Pusat (atau admin) yang menarik klaim
// kembali ke Menunggu Pusat — cabang tidak lagi bisa menarik atau membatalkan.
// ============================================================

/**
 * Klaim yang sedang di Finance dan masuk lewat tahap Pusat: Klaim Diajukan
 * dengan status asal (`pre_pusat_status`) masih tercatat. Klaim Diajukan lama
 * (nominal ketikan cabang) dan klaim jalur langsung tidak punya status asal.
 */
export function isPusatRouteClaim(campaign: {
  status: string;
  pre_pusat_status?: string | null;
}): boolean {
  return campaign.status === "claim_submitted" && !!campaign.pre_pusat_status;
}

/** Status setelah Finance menyetujui klaim — penarikan tidak lagi mungkin. */
const AFTER_FINANCE_APPROVAL_STATUSES: readonly string[] = [
  "claim_verified",
  "ready_to_pay",
  "paid",
  "completed",
];

/**
 * Pesan penolakan Tarik ke Pusat, atau null jika boleh. Hanya petugas Pusat
 * efektif atau admin, hanya dari Klaim Diajukan yang diteruskan lewat Pusat,
 * dan tidak lagi setelah Finance menyetujui klaim (Terverifikasi).
 */
export function pullBackToPusatError(input: {
  actor: { id: string; role: string };
  campaign: { status: string; pre_pusat_status?: string | null };
  officerIds: string[];
}): string | null {
  const m = CLAIM_FLOW_MESSAGES;
  const { actor, campaign } = input;
  if (!isAdminRole(actor.role) && !input.officerIds.includes(actor.id)) return m.pullNotOfficer;
  if (AFTER_FINANCE_APPROVAL_STATUSES.includes(campaign.status)) return m.pullAlreadyVerified;
  if (campaign.status !== "claim_submitted") return m.pullStatusClosed;
  if (!campaign.pre_pusat_status) return m.pullNotPusatRoute;
  return null;
}

/**
 * Pesan penolakan "Batalkan Klaim" jalur lama, atau null jika boleh. Klaim
 * jalur Pusat yang sudah diteruskan tidak dibatalkan lewat tombol itu (juga
 * tidak oleh admin) — jalurnya Tarik ke Pusat.
 */
export function cancelClaimPusatRouteError(campaign: {
  status: string;
  pre_pusat_status?: string | null;
}): string | null {
  return isPusatRouteClaim(campaign) ? CLAIM_FLOW_MESSAGES.cancelPusatRoute : null;
}

// ============================================================
// Rute revisi ke pemilik item + Ubah Invoice (Fase 6)
//
// Di klaim jalur Pusat, permintaan revisi Finance langsung ke pemilik item —
// tanpa memindahkan klaim kembali ke Menunggu Pusat:
//   - dokumen cabang                            → pemegang klaim (pengirim)
//   - dokumen terkunci (Surat Pengantar, VAT, …) → pengunggah khususnya
//   - Nilai Invoice                             → petugas Pusat
// Petugas Pusat selalu mendapat salinan. Klaim Diajukan lama dan klaim jalur
// langsung tidak memakai aturan ini (lib/distributor-notification-recipients.ts).
// ============================================================

export type RevisionItem =
  | { type: "amount" }
  | {
      type: "document";
      /** Pengunggah khusus efektif jenis dokumen itu; kosong = dokumen cabang. */
      specialUploaderIds: string[];
    };

/**
 * ID penerima permintaan revisi pada klaim jalur Pusat, tanpa duplikat:
 * pemilik item dulu, lalu salinan untuk petugas Pusat. `holderId` = pemegang
 * klaim (pemilik klaim turunan bila ada, selain itu akun yang mengirim).
 * Cabang tidak pernah menerima revisi Nilai Invoice atau dokumen terkunci.
 */
export function pusatRouteRevisionRecipientIds(input: {
  item: RevisionItem;
  holderId: string | null;
  officerIds: string[];
}): string[] {
  const { item } = input;
  const owners =
    item.type === "amount"
      ? input.officerIds
      : item.specialUploaderIds.length > 0
        ? item.specialUploaderIds
        : input.holderId
          ? [input.holderId]
          : [];
  return [...new Set([...owners, ...input.officerIds])];
}

/**
 * ID penerima kabar "klaim disetujui" dan "klaim dibayar" pada klaim jalur
 * Pusat (Fase 9), tanpa duplikat: cabang pemegang klaim dulu, lalu petugas
 * Pusat. Akun Pusat lain yang bukan petugas tidak dikirimi — sama dengan rute
 * revisi. Klaim jalur langsung dan Klaim Diajukan lama memakai aturan lama
 * (lib/distributor-notification-recipients.ts).
 */
export function pusatRouteOutcomeRecipientIds(input: {
  holderId: string | null;
  officerIds: string[];
}): string[] {
  return [...new Set([...(input.holderId ? [input.holderId] : []), ...input.officerIds])];
}

/**
 * Siapa yang memperbaiki invoice klaim yang sedang di Finance (Fase 7):
 *   - "pusat"  → petugas Pusat efektif: klaim diteruskan lewat Pusat dan
 *                petugasnya masih ada;
 *   - "holder" → pemegang klaim (akun yang mengajukan): jalur tanpa Pusat,
 *                atau penunjukan petugas Pusat sudah dicabut — sama dengan
 *                penerima revisinya (aturan lama).
 */
export type ClaimInvoiceOwner = "pusat" | "holder";

export function claimInvoiceOwner(
  campaign: { pre_pusat_status?: string | null },
  officerIds: string[]
): ClaimInvoiceOwner {
  return campaign.pre_pusat_status && officerIds.length > 0 ? "pusat" : "holder";
}

/**
 * Pesan penolakan Ubah Invoice, atau null jika boleh. Hanya pada Klaim
 * Diajukan yang ber-invoice, hanya selama item Nilai Invoice berstatus Revisi
 * Diminta, dan hanya oleh pemilik invoicenya (claimInvoiceOwner) atau admin.
 * Isian yang sama persis dengan invoice tersimpan ditolak — tidak ada yang
 * diperbaiki. `accessError` = hasil distributorClaimActionError untuk akun
 * ini; hanya dipakai bila pemilik invoicenya pemegang klaim.
 */
export function updateClaimInvoiceError(input: {
  actor: { id: string; role: string };
  campaign: {
    status: string;
    pre_pusat_status?: string | null;
    /** Pemegang klaim (akun yang mengajukan). */
    claim_submitted_by?: string | null;
  };
  officerIds: string[];
  accessError?: string | null;
  /** Klaim membawa invoice (claim_invoice_realization_id terisi). */
  hasInvoice: boolean;
  /** Status item verifikasi nominal; null bila itemnya belum ada. */
  amountItemStatus: string | null | undefined;
  /** Invoice tersimpan; null bila baris realisasinya sudah dihapus. */
  savedInvoice: { number: string | null; amount: number; date: string } | null;
  invoice: ClaimInvoiceInput;
  today: string;
}): string | null {
  const m = CLAIM_FLOW_MESSAGES;
  const { actor, campaign, invoice } = input;
  if (!isAdminRole(actor.role)) {
    if (claimInvoiceOwner(campaign, input.officerIds) === "pusat") {
      if (!input.officerIds.includes(actor.id)) return m.invoiceEditNotOfficer;
    } else {
      if (actor.role !== "distributor") return m.invoiceEditNotHolder;
      if (input.accessError) return input.accessError;
      if (!campaign.claim_submitted_by || campaign.claim_submitted_by !== actor.id) {
        return m.invoiceEditNotHolder;
      }
    }
  }
  if (campaign.status !== "claim_submitted") return m.invoiceEditStatusClosed;
  if (!input.hasInvoice) return m.invoiceEditNoInvoice;
  if (input.amountItemStatus !== "revision_requested") return m.invoiceEditNotRevision;
  const invoiceError = claimInvoiceError(invoice, input.today);
  if (invoiceError) return invoiceError;
  const saved = input.savedInvoice;
  if (
    saved &&
    (saved.number ?? "") === (invoice.number ?? "").trim() &&
    saved.amount === invoice.amount &&
    saved.date === invoice.date
  ) {
    return m.invoiceUnchanged;
  }
  return null;
}

/**
 * Label item nominal pada verifikasi: klaim yang membawa invoice (Teruskan ke
 * Finance atau Submit Klaim jalur tanpa Pusat) menampilkan "Nilai Invoice";
 * klaim lama dengan nominal ketikan cabang tetap "Nominal Klaim".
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
// Dokumen cabang yang boleh dilengkapi Pusat (Aktivitas Klaim Fase 9)
//
// Jenis dokumen bertanda `pusat_can_complete` (SKP Number, Recap) tetap tugas
// cabang, tetapi petugas Pusat efektif SKP itu boleh menambah file selama
// Menunggu Pusat, dan saat Finance meminta revisi atas item itu. Ini hak
// TAMBAHAN: aturan cabang tidak berubah. Dokumen terkunci memakai aturan
// pengunggah khusus. Padanan RLS: claim_document_pusat_completion_open
// (migrasi 110).
// ============================================================

/** Akun ini boleh melengkapi dokumen itu; jendela statusnya diperiksa terpisah. */
export function mayPusatCompleteDocument(input: {
  actorId: string;
  /** Petugas Pusat efektif SKP ini (pusatOfficerIds). */
  officerIds: string[];
  /** claim_document_types.pusat_can_complete */
  pusatCanComplete: boolean;
  /** Dokumen punya pengunggah khusus efektif pada SKP ini. */
  locked: boolean;
}): boolean {
  return input.pusatCanComplete && !input.locked && input.officerIds.includes(input.actorId);
}

/**
 * Jendela status petugas Pusat untuk menambah file dan menghapus file
 * unggahannya sendiri. `itemStatus` = status item verifikasi dokumen itu.
 */
export function pusatCompletionOpen(
  campaignStatus: string | null | undefined,
  itemStatus: string | null | undefined
): boolean {
  return (
    campaignStatus === "pusat_review" ||
    (campaignStatus === "claim_submitted" && itemStatus === "revision_requested")
  );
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
