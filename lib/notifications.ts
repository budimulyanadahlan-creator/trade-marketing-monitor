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
  | "claim_forwarded_to_finance";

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
