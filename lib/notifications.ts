/**
 * Notifikasi tersimpan (Alur Klaim via Pusat, Fase 1).
 *
 * Baris di tabel `notifications` hanya ditulis dari server lewat klien sistem
 * (RLS tidak memberi izin insert ke pengguna). Pengguna membaca dan menandai
 * dibaca miliknya sendiri lewat app/actions/notifications.ts.
 *
 * Penentuan penerima tidak ada di sini — pemanggil memakai modul penerima
 * yang sudah ada (lib/distributor-notification-recipients.ts) supaya baris
 * notifikasi dan email selalu menuju orang yang sama.
 */

import type { createAdminClient } from "@/lib/supabase/server";

export type NotificationType =
  | "claim_revision_requested"
  | "claim_sent_to_pusat"
  | "claim_forwarded_to_finance"
  | "claim_returned_to_cabang"
  | "claim_withdrawn_from_pusat"
  | "claim_pulled_back_to_pusat"
  | "claim_invoice_updated"
  | "claim_submitted"
  | "claim_verified"
  | "claim_paid";

export type NotificationContent = {
  type: NotificationType | string;
  title: string;
  body: string;
};

/** Murni: isi notifikasi saat Finance meminta revisi atas satu item klaim. */
export function buildClaimRevisionNotification(opts: {
  skpNumber: string | null;
  campaignName: string;
  itemLabel: string;
  note: string;
}): NotificationContent {
  const skp = opts.skpNumber ? `${opts.skpNumber} — ` : "";
  return {
    type: "claim_revision_requested",
    title: `Revisi klaim diminta: ${opts.itemLabel}`,
    body: `${skp}${opts.campaignName}. Catatan Finance: ${opts.note}`,
  };
}

/**
 * Murni: isi notifikasi untuk petugas Pusat saat cabang mengirim klaim
 * (Alur Klaim via Pusat, Fase 2).
 */
export function buildClaimSentToPusatNotification(opts: {
  skpNumber: string | null;
  campaignName: string;
  senderName: string | null;
  missingDocumentNames: string[];
}): NotificationContent {
  const skp = opts.skpNumber ? `${opts.skpNumber} — ` : "";
  const sender = opts.senderName ? ` Dikirim oleh ${opts.senderName}.` : "";
  const missing =
    opts.missingDocumentNames.length > 0
      ? ` ${opts.missingDocumentNames.length} dokumen wajib belum ada: ${opts.missingDocumentNames.join(", ")}.`
      : "";
  return {
    type: "claim_sent_to_pusat",
    title: "Klaim menunggu Pusat",
    body: `${skp}${opts.campaignName}.${sender}${missing}`,
  };
}

/**
 * Murni: isi notifikasi untuk Finance saat petugas Pusat meneruskan klaim
 * (Alur Klaim via Pusat, Fase 3).
 */
export function buildClaimForwardedToFinanceNotification(opts: {
  skpNumber: string | null;
  campaignName: string;
  forwarderName: string | null;
  invoiceNumber: string;
  invoiceAmount: number;
}): NotificationContent {
  const skp = opts.skpNumber ? `${opts.skpNumber} — ` : "";
  const forwarder = opts.forwarderName ? ` Diteruskan oleh ${opts.forwarderName}.` : "";
  const amount = `Rp ${new Intl.NumberFormat("id-ID").format(opts.invoiceAmount)}`;
  return {
    type: "claim_forwarded_to_finance",
    title: "Klaim siap diverifikasi",
    body: `${skp}${opts.campaignName}.${forwarder} Invoice ${opts.invoiceNumber} senilai ${amount}.`,
  };
}

/**
 * Murni: isi notifikasi untuk cabang pengirim saat petugas Pusat
 * mengembalikan klaimnya (Alur Klaim via Pusat, Fase 4).
 */
export function buildClaimReturnedToCabangNotification(opts: {
  skpNumber: string | null;
  campaignName: string;
  returnerName: string | null;
  note: string;
}): NotificationContent {
  const skp = opts.skpNumber ? `${opts.skpNumber} — ` : "";
  const returner = opts.returnerName ? ` Dikembalikan oleh ${opts.returnerName}.` : "";
  return {
    type: "claim_returned_to_cabang",
    title: "Klaim dikembalikan Pusat",
    body: `${skp}${opts.campaignName}.${returner} Catatan Pusat: ${opts.note}`,
  };
}

/**
 * Murni: isi notifikasi untuk petugas Pusat saat pengirim menarik kembali
 * klaim yang sedang menunggunya (Alur Klaim via Pusat, Fase 4).
 */
export function buildClaimWithdrawnFromPusatNotification(opts: {
  skpNumber: string | null;
  campaignName: string;
  withdrawerName: string | null;
}): NotificationContent {
  const skp = opts.skpNumber ? `${opts.skpNumber} — ` : "";
  const by = opts.withdrawerName ? ` oleh ${opts.withdrawerName}` : "";
  return {
    type: "claim_withdrawn_from_pusat",
    title: "Klaim ditarik kembali",
    body: `${skp}${opts.campaignName}. Ditarik kembali${by} — klaim tidak lagi menunggu Pusat.`,
  };
}

/**
 * Murni: isi notifikasi untuk Finance saat petugas Pusat menarik klaim yang
 * sudah diteruskan (Alur Klaim via Pusat, Fase 5).
 */
export function buildClaimPulledBackToPusatNotification(opts: {
  skpNumber: string | null;
  campaignName: string;
  pullerName: string | null;
}): NotificationContent {
  const skp = opts.skpNumber ? `${opts.skpNumber} — ` : "";
  const by = opts.pullerName ? ` oleh ${opts.pullerName}` : "";
  return {
    type: "claim_pulled_back_to_pusat",
    title: "Klaim ditarik ke Pusat",
    body: `${skp}${opts.campaignName}. Ditarik${by} — klaim tidak perlu diverifikasi sampai Pusat meneruskannya lagi.`,
  };
}

/**
 * Murni: isi notifikasi untuk Finance saat petugas Pusat memperbaiki invoice
 * yang diminta revisi (Alur Klaim via Pusat, Fase 6).
 */
export function buildClaimInvoiceUpdatedNotification(opts: {
  skpNumber: string | null;
  campaignName: string;
  updaterName: string | null;
  invoiceNumber: string;
  invoiceAmount: number;
}): NotificationContent {
  const skp = opts.skpNumber ? `${opts.skpNumber} — ` : "";
  const by = opts.updaterName ? ` oleh ${opts.updaterName}` : "";
  const amount = `Rp ${new Intl.NumberFormat("id-ID").format(opts.invoiceAmount)}`;
  return {
    type: "claim_invoice_updated",
    title: "Invoice klaim diperbaiki",
    body: `${skp}${opts.campaignName}. Diperbaiki${by}: invoice ${opts.invoiceNumber} senilai ${amount} — Nilai Invoice siap diperiksa lagi.`,
  };
}

/**
 * Murni: isi notifikasi untuk Finance saat cabang mengajukan klaim langsung
 * (perusahaan tanpa petugas Pusat — Alur Klaim via Pusat, Fase 7).
 */
export function buildClaimSubmittedNotification(opts: {
  skpNumber: string | null;
  campaignName: string;
  submitterName: string | null;
  invoiceNumber: string;
  invoiceAmount: number;
}): NotificationContent {
  const skp = opts.skpNumber ? `${opts.skpNumber} — ` : "";
  const submitter = opts.submitterName ? ` Diajukan oleh ${opts.submitterName}.` : "";
  const amount = `Rp ${new Intl.NumberFormat("id-ID").format(opts.invoiceAmount)}`;
  return {
    type: "claim_submitted",
    title: "Klaim siap diverifikasi",
    body: `${skp}${opts.campaignName}.${submitter} Invoice ${opts.invoiceNumber} senilai ${amount}.`,
  };
}

/**
 * Murni: isi notifikasi untuk cabang pemegang klaim dan petugas Pusat saat
 * Finance menyetujui klaim — Terverifikasi (Alur Klaim via Pusat, Fase 9).
 */
export function buildClaimApprovedNotification(opts: {
  skpNumber: string | null;
  campaignName: string;
}): NotificationContent {
  const skp = opts.skpNumber ? `${opts.skpNumber} — ` : "";
  return {
    type: "claim_verified",
    title: "Klaim disetujui Finance",
    body: `${skp}${opts.campaignName}. Semua dokumen dan nominal klaim sudah diverifikasi — silakan kirim hardcopy dokumen klaim ke Finance.`,
  };
}

/**
 * Murni: isi notifikasi untuk cabang pemegang klaim dan petugas Pusat saat
 * Finance menandai klaim Dibayar (Alur Klaim via Pusat, Fase 9).
 */
export function buildClaimPaidNotification(opts: {
  skpNumber: string | null;
  campaignName: string;
  claimAmount: number | null;
  /** Saat bayar (ISO). */
  paidAt: string;
  paidNote: string | null;
}): NotificationContent {
  const skp = opts.skpNumber ? `${opts.skpNumber} — ` : "";
  const amount =
    opts.claimAmount != null
      ? ` senilai Rp ${new Intl.NumberFormat("id-ID").format(opts.claimAmount)}`
      : "";
  const date = new Date(opts.paidAt).toLocaleDateString("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  });
  const note = opts.paidNote ? ` Catatan Finance: ${opts.paidNote}` : "";
  return {
    type: "claim_paid",
    title: "Klaim dibayar",
    body: `${skp}${opts.campaignName}. Dibayar${amount} pada ${date}.${note}`,
  };
}

type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * Simpan satu baris notifikasi per penerima (tanpa duplikat). Melempar error
 * database; pemanggil menangkapnya supaya aksi utamanya tidak ikut gagal.
 */
export async function insertNotifications(
  admin: AdminClient,
  opts: NotificationContent & {
    recipientIds: string[];
    campaignId: string | null;
    actorId: string | null;
  }
): Promise<void> {
  const ids = [...new Set(opts.recipientIds)];
  if (ids.length === 0) return;

  const { error } = await admin.from("notifications").insert(
    ids.map((userId) => ({
      user_id: userId,
      campaign_id: opts.campaignId,
      actor_id: opts.actorId,
      type: opts.type,
      title: opts.title,
      body: opts.body,
    }))
  );
  if (error) throw new Error(error.message);
}
