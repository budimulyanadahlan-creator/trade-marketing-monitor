import { Resend } from "resend";
import { formatIDR } from "@/lib/utils";

const resend = new Resend(process.env.RESEND_API_KEY);
const FROM_EMAIL = process.env.EMAIL_FROM ?? "Trade Marketing Monitor <noreply@example.com>";
const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

export interface SkpSubmittedEmailOptions {
  to: { email: string; name: string }[];
  campaignName: string;
  campaignId: string;
  submitterName: string;
  submittedAt: string;
}

export async function sendSkpSubmittedEmail(opts: SkpSubmittedEmailOptions) {
  if (process.env.SKP_EMAIL_ENABLED !== "true") {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] SKP_EMAIL_ENABLED is not \"true\" — skipping SKP submitted email");
    }
    return;
  }

  if (!process.env.RESEND_API_KEY) {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] RESEND_API_KEY not set — skipping email notification");
    }
    return;
  }

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;
  const dateFormatted = new Date(opts.submittedAt).toLocaleString("id-ID", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  });

  const results = await Promise.allSettled(
    opts.to.map(({ email, name }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[Pengajuan SKP] ${opts.campaignName}`,
        html: buildSkpSubmittedHtml({ ...opts, recipientName: name, campaignUrl, dateFormatted }),
      })
    )
  );

  if (process.env.NODE_ENV === "development") {
    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length > 0) {
      console.error("[Email] Some emails failed to send:", failed);
    }
  }
}

export interface PendingSkpItem {
  campaignId: string;
  campaignName: string;
  departmentName: string | null;
  submittedAt: string;
}

export interface SkpPendingDigestEmailOptions {
  to: { email: string; name: string }[];
  pendingItems: PendingSkpItem[];
}

export async function sendSkpPendingDigestEmail(opts: SkpPendingDigestEmailOptions) {
  if (process.env.SKP_EMAIL_ENABLED !== "true") {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] SKP_EMAIL_ENABLED is not \"true\" — skipping SKP pending digest email");
    }
    return;
  }

  if (!process.env.RESEND_API_KEY) {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] RESEND_API_KEY not set — skipping digest notification");
    }
    return;
  }

  if (opts.pendingItems.length === 0) {
    return;
  }

  const subject = `[Pengingat SKP] ${opts.pendingItems.length} SKP menunggu persetujuan`;
  const approvalsUrl = `${APP_URL}/approvals`;
  const items = opts.pendingItems.map((item) => ({
    ...item,
    dateFormatted: new Date(item.submittedAt).toLocaleString("id-ID", {
      dateStyle: "long",
      timeStyle: "short",
      timeZone: "Asia/Jakarta",
    }),
  }));

  const results = await Promise.allSettled(
    opts.to.map(({ email, name }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject,
        html: buildSkpPendingDigestHtml({ recipientName: name, items, approvalsUrl }),
      })
    )
  );

  if (process.env.NODE_ENV === "development") {
    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length > 0) {
      console.error("[Email] Some digest emails failed to send:", failed);
    }
  }
}

export interface ClaimSubmittedEmailOptions {
  to: { email: string; name: string }[];
  campaignName: string;
  campaignId: string;
  claimAmount: number;
  submittedAt: string;
}

export async function sendClaimSubmittedEmail(opts: ClaimSubmittedEmailOptions) {
  if (process.env.SKP_EMAIL_ENABLED !== "true") {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] SKP_EMAIL_ENABLED is not \"true\" — skipping claim submitted email");
    }
    return;
  }

  if (!process.env.RESEND_API_KEY) {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] RESEND_API_KEY not set — skipping email notification");
    }
    return;
  }

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;
  const dateFormatted = new Date(opts.submittedAt).toLocaleString("id-ID", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  });
  const amountFormatted = formatIDR(opts.claimAmount);

  const results = await Promise.allSettled(
    opts.to.map(({ email, name }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[Klaim Diajukan] ${opts.campaignName}`,
        html: buildClaimSubmittedHtml({
          recipientName: name,
          campaignName: opts.campaignName,
          campaignUrl,
          dateFormatted,
          amountFormatted,
        }),
      })
    )
  );

  if (process.env.NODE_ENV === "development") {
    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length > 0) {
      console.error("[Email] Some emails failed to send:", failed);
    }
  }
}

export interface MarkedAsPaidEmailOptions {
  to: { email: string; name: string }[];
  campaignName: string;
  campaignId: string;
  claimAmount: number | null;
  paidAt: string;
  paidNote: string | null;
}

export async function sendMarkedAsPaidEmail(opts: MarkedAsPaidEmailOptions) {
  if (process.env.SKP_EMAIL_ENABLED !== "true") {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] SKP_EMAIL_ENABLED is not \"true\" — skipping marked-as-paid email");
    }
    return;
  }

  if (!process.env.RESEND_API_KEY) {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] RESEND_API_KEY not set — skipping email notification");
    }
    return;
  }

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;
  const dateFormatted = new Date(opts.paidAt).toLocaleString("id-ID", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  });
  const amountFormatted = opts.claimAmount != null ? formatIDR(opts.claimAmount) : null;

  const results = await Promise.allSettled(
    opts.to.map(({ email, name }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[Klaim Dibayar] ${opts.campaignName}`,
        html: buildMarkedAsPaidHtml({
          recipientName: name,
          campaignName: opts.campaignName,
          campaignUrl,
          dateFormatted,
          amountFormatted,
          paidNote: opts.paidNote,
        }),
      })
    )
  );

  if (process.env.NODE_ENV === "development") {
    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length > 0) {
      console.error("[Email] Some emails failed to send:", failed);
    }
  }
}

export interface ClaimRevisionRequestedEmailOptions {
  to: { email: string; name: string }[];
  campaignName: string;
  campaignId: string;
  itemLabel: string;
  note: string;
  /** Opsional — baris yang kosong tidak ditampilkan. */
  skpNumber?: string | null;
  distributorName?: string | null;
  regionName?: string | null;
}

export async function sendClaimRevisionRequestedEmail(
  opts: ClaimRevisionRequestedEmailOptions
) {
  // Alur Klaim via Pusat Fase 1: email alur klaim punya saklar sendiri,
  // terpisah dari SKP_EMAIL_ENABLED (yang hanya untuk persetujuan SKP).
  if (process.env.CLAIM_FLOW_EMAIL_ENABLED !== "true") {
    if (process.env.NODE_ENV === "development") {
      console.warn(
        "[Email] CLAIM_FLOW_EMAIL_ENABLED is not \"true\" — skipping claim revision requested email"
      );
    }
    return;
  }

  if (!process.env.RESEND_API_KEY) {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] RESEND_API_KEY not set — skipping email notification");
    }
    return;
  }

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;

  const results = await Promise.allSettled(
    opts.to.map(({ email, name }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[Revisi Klaim] ${opts.campaignName}`,
        html: buildClaimRevisionRequestedHtml({
          recipientName: name,
          campaignName: opts.campaignName,
          campaignUrl,
          skpNumber: opts.skpNumber ?? null,
          distributorName: opts.distributorName ?? null,
          regionName: opts.regionName ?? null,
          itemLabel: opts.itemLabel,
          note: opts.note,
        }),
      })
    )
  );

  if (process.env.NODE_ENV === "development") {
    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length > 0) {
      console.error("[Email] Some emails failed to send:", failed);
    }
  }
}

export interface ClaimApprovedEmailOptions {
  to: { email: string; name: string }[];
  campaignName: string;
  campaignId: string;
}

export async function sendClaimApprovedEmail(opts: ClaimApprovedEmailOptions) {
  if (process.env.SKP_EMAIL_ENABLED !== "true") {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] SKP_EMAIL_ENABLED is not \"true\" — skipping claim approved email");
    }
    return;
  }

  if (!process.env.RESEND_API_KEY) {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] RESEND_API_KEY not set — skipping email notification");
    }
    return;
  }

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;

  const results = await Promise.allSettled(
    opts.to.map(({ email, name }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[Klaim Terverifikasi] ${opts.campaignName}`,
        html: buildClaimApprovedHtml({
          recipientName: name,
          campaignName: opts.campaignName,
          campaignUrl,
        }),
      })
    )
  );

  if (process.env.NODE_ENV === "development") {
    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length > 0) {
      console.error("[Email] Some emails failed to send:", failed);
    }
  }
}

export interface ClaimHolderTransferredEmailOptions {
  /** isNewHolder = penerima adalah pemegang baru; lainnya (akun Pusat) sekadar diberi tahu. */
  to: { email: string; name: string; isNewHolder?: boolean }[];
  campaignName: string;
  campaignId: string;
  previousHolderName: string | null;
  newHolderName: string;
  transferredByName: string;
}

// Multi-User Distributor, Fase 10: pemegang klaim baru diberi tahu bahwa
// klaim kini menjadi tanggung jawabnya. Fase 11: akun Pusat perusahaan SKP
// dan Pusat induk ikut diberi tahu dengan teks yang menyebut pemegang baru.
export async function sendClaimHolderTransferredEmail(opts: ClaimHolderTransferredEmailOptions) {
  if (process.env.SKP_EMAIL_ENABLED !== "true") {
    if (process.env.NODE_ENV === "development") {
      console.warn(
        "[Email] SKP_EMAIL_ENABLED is not \"true\" — skipping claim holder transferred email"
      );
    }
    return;
  }

  if (!process.env.RESEND_API_KEY) {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] RESEND_API_KEY not set — skipping email notification");
    }
    return;
  }

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;

  const results = await Promise.allSettled(
    opts.to.map(({ email, name, isNewHolder }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[Pemegang Klaim] ${opts.campaignName}`,
        html: buildClaimHolderTransferredHtml({
          recipientName: name,
          isNewHolder: !!isNewHolder,
          newHolderName: opts.newHolderName,
          campaignName: opts.campaignName,
          campaignUrl,
          previousHolderName: opts.previousHolderName,
          transferredByName: opts.transferredByName,
        }),
      })
    )
  );

  if (process.env.NODE_ENV === "development") {
    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length > 0) {
      console.error("[Email] Some emails failed to send:", failed);
    }
  }
}

function buildClaimHolderTransferredHtml(opts: {
  recipientName: string;
  isNewHolder: boolean;
  newHolderName: string;
  campaignName: string;
  campaignUrl: string;
  previousHolderName: string | null;
  transferredByName: string;
}) {
  const title = opts.isNewHolder ? "Anda Kini Pemegang Klaim" : "Pemegang Klaim Dialihkan";
  const intro = opts.isNewHolder
    ? "Admin mengalihkan pemegang klaim SKP berikut kepada Anda. Mulai sekarang Anda yang menindaklanjuti klaim ini, termasuk revisi dari Finance."
    : `Admin mengalihkan pemegang klaim SKP berikut kepada <strong>${opts.newHolderName}</strong>. Mulai sekarang beliau yang menindaklanjuti klaim ini, termasuk revisi dari Finance.`;
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:#1d4ed8;padding:28px 36px;">
              <p style="margin:0;color:#bfdbfe;font-size:12px;text-transform:uppercase;letter-spacing:1px;font-weight:600;">Trade Marketing Monitor</p>
              <h1 style="margin:8px 0 0;color:#ffffff;font-size:22px;font-weight:700;">${title}</h1>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:32px 36px;">
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Halo, <strong>${opts.recipientName}</strong>,</p>
              <p style="margin:0 0 24px;color:#374151;font-size:15px;">${intro}</p>

              <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:28px;">
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;width:40%;font-size:14px;">Nama Campaign</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${opts.campaignName}</td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;font-size:14px;">Pemegang Sebelumnya</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${opts.previousHolderName ?? "—"}</td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;font-size:14px;">Pemegang Baru</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${opts.newHolderName}</td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;font-weight:600;color:#374151;font-size:14px;">Dialihkan Oleh</td>
                  <td style="padding:12px 16px;color:#111827;font-size:14px;">${opts.transferredByName}</td>
                </tr>
              </table>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${opts.campaignUrl}" style="display:inline-block;background:#1d4ed8;color:#ffffff;padding:13px 32px;border-radius:7px;text-decoration:none;font-weight:700;font-size:15px;">Lihat Detail SKP</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="padding:20px 36px;border-top:1px solid #e5e7eb;background:#f9fafb;">
              <p style="margin:0;color:#9ca3af;font-size:12px;">Email ini dikirim otomatis oleh sistem Trade Marketing Monitor. Mohon tidak membalas email ini.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export interface PasswordResetNotificationEmailOptions {
  to: { email: string; name: string };
}

export async function sendPasswordResetNotificationEmail(
  opts: PasswordResetNotificationEmailOptions
) {
  if (!process.env.RESEND_API_KEY) {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] RESEND_API_KEY not set — skipping password reset notification");
    }
    return;
  }

  await resend.emails.send({
    from: FROM_EMAIL,
    to: opts.to.email,
    subject: "Password Anda Telah Direset",
    html: buildPasswordResetNotificationHtml({ recipientName: opts.to.name }),
  });
}

function buildPasswordResetNotificationHtml(opts: { recipientName: string }) {
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Password Anda Telah Direset</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:#1e3a8a;padding:28px 36px;">
              <p style="margin:0;color:#93c5fd;font-size:12px;text-transform:uppercase;letter-spacing:1px;font-weight:600;">Trade Marketing Monitor</p>
              <h1 style="margin:8px 0 0;color:#ffffff;font-size:22px;font-weight:700;">Password Anda Telah Direset</h1>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:32px 36px;">
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Halo, <strong>${opts.recipientName}</strong>,</p>
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Password akun Anda baru saja direset oleh administrator. Silakan hubungi admin Anda untuk mendapatkan password baru.</p>
              <p style="margin:0;color:#374151;font-size:15px;">Jika Anda tidak merasa meminta perubahan ini, segera hubungi administrator.</p>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="padding:20px 36px;border-top:1px solid #e5e7eb;background:#f9fafb;">
              <p style="margin:0;color:#9ca3af;font-size:12px;">Email ini dikirim otomatis oleh sistem Trade Marketing Monitor. Mohon tidak membalas email ini.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildSkpPendingDigestHtml(opts: {
  recipientName: string;
  items: (PendingSkpItem & { dateFormatted: string })[];
  approvalsUrl: string;
}) {
  const rows = opts.items
    .map(
      (item) => `
                <tr>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${item.campaignName}</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${item.departmentName ?? "—"}</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${item.dateFormatted}</td>
                </tr>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Pengingat SKP Menunggu Persetujuan</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:#1e3a8a;padding:28px 36px;">
              <p style="margin:0;color:#93c5fd;font-size:12px;text-transform:uppercase;letter-spacing:1px;font-weight:600;">Trade Marketing Monitor</p>
              <h1 style="margin:8px 0 0;color:#ffffff;font-size:22px;font-weight:700;">Pengingat SKP Menunggu Persetujuan</h1>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:32px 36px;">
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Halo, <strong>${opts.recipientName}</strong>,</p>
              <p style="margin:0 0 24px;color:#374151;font-size:15px;">Ada <strong>${opts.items.length} SKP</strong> yang masih menunggu persetujuan Anda:</p>

              <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:28px;">
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;font-size:14px;">Nama Campaign</td>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;font-size:14px;">Dept</td>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;font-size:14px;">Diajukan</td>
                </tr>${rows}
              </table>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${opts.approvalsUrl}" style="display:inline-block;background:#1e3a8a;color:#ffffff;padding:13px 32px;border-radius:7px;text-decoration:none;font-weight:700;font-size:15px;">Buka Halaman Persetujuan</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="padding:20px 36px;border-top:1px solid #e5e7eb;background:#f9fafb;">
              <p style="margin:0;color:#9ca3af;font-size:12px;">Email ini dikirim otomatis oleh sistem Trade Marketing Monitor. Mohon tidak membalas email ini.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildClaimSubmittedHtml(opts: {
  recipientName: string;
  campaignName: string;
  dateFormatted: string;
  amountFormatted: string;
  campaignUrl: string;
}) {
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Klaim Diajukan</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:#1e3a8a;padding:28px 36px;">
              <p style="margin:0;color:#93c5fd;font-size:12px;text-transform:uppercase;letter-spacing:1px;font-weight:600;">Trade Marketing Monitor</p>
              <h1 style="margin:8px 0 0;color:#ffffff;font-size:22px;font-weight:700;">Klaim Diajukan</h1>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:32px 36px;">
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Halo, <strong>${opts.recipientName}</strong>,</p>
              <p style="margin:0 0 24px;color:#374151;font-size:15px;">Klaim untuk SKP berikut baru saja diajukan:</p>

              <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:28px;">
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;width:40%;font-size:14px;">Nama Campaign</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${opts.campaignName}</td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;font-size:14px;">Nominal Klaim</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${opts.amountFormatted}</td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;font-weight:600;color:#374151;font-size:14px;">Tanggal Diajukan</td>
                  <td style="padding:12px 16px;color:#111827;font-size:14px;">${opts.dateFormatted}</td>
                </tr>
              </table>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${opts.campaignUrl}" style="display:inline-block;background:#1e3a8a;color:#ffffff;padding:13px 32px;border-radius:7px;text-decoration:none;font-weight:700;font-size:15px;">Lihat Detail SKP</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="padding:20px 36px;border-top:1px solid #e5e7eb;background:#f9fafb;">
              <p style="margin:0;color:#9ca3af;font-size:12px;">Email ini dikirim otomatis oleh sistem Trade Marketing Monitor. Mohon tidak membalas email ini.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildMarkedAsPaidHtml(opts: {
  recipientName: string;
  campaignName: string;
  dateFormatted: string;
  amountFormatted: string | null;
  paidNote: string | null;
  campaignUrl: string;
}) {
  const noteRow = opts.paidNote
    ? `
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;font-weight:600;color:#374151;font-size:14px;">Catatan</td>
                  <td style="padding:12px 16px;color:#111827;font-size:14px;">${opts.paidNote}</td>
                </tr>`
    : "";

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Klaim Dibayar</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:#1e3a8a;padding:28px 36px;">
              <p style="margin:0;color:#93c5fd;font-size:12px;text-transform:uppercase;letter-spacing:1px;font-weight:600;">Trade Marketing Monitor</p>
              <h1 style="margin:8px 0 0;color:#ffffff;font-size:22px;font-weight:700;">Klaim Dibayar</h1>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:32px 36px;">
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Halo, <strong>${opts.recipientName}</strong>,</p>
              <p style="margin:0 0 24px;color:#374151;font-size:15px;">Klaim untuk SKP berikut telah ditandai sebagai dibayar:</p>

              <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:28px;">
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;width:40%;font-size:14px;">Nama Campaign</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${opts.campaignName}</td>
                </tr>
                ${
                  opts.amountFormatted
                    ? `<tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;font-size:14px;">Nominal Klaim</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${opts.amountFormatted}</td>
                </tr>`
                    : ""
                }
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;${opts.paidNote ? "border-bottom:1px solid #e5e7eb;" : ""}font-weight:600;color:#374151;font-size:14px;">Tanggal Dibayar</td>
                  <td style="padding:12px 16px;${opts.paidNote ? "border-bottom:1px solid #e5e7eb;" : ""}color:#111827;font-size:14px;">${opts.dateFormatted}</td>
                </tr>${noteRow}
              </table>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${opts.campaignUrl}" style="display:inline-block;background:#1e3a8a;color:#ffffff;padding:13px 32px;border-radius:7px;text-decoration:none;font-weight:700;font-size:15px;">Lihat Detail SKP</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="padding:20px 36px;border-top:1px solid #e5e7eb;background:#f9fafb;">
              <p style="margin:0;color:#9ca3af;font-size:12px;">Email ini dikirim otomatis oleh sistem Trade Marketing Monitor. Mohon tidak membalas email ini.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildClaimRevisionRequestedHtml(opts: {
  recipientName: string;
  campaignName: string;
  itemLabel: string;
  note: string;
  campaignUrl: string;
  skpNumber: string | null;
  distributorName: string | null;
  regionName: string | null;
}) {
  const detailRow = (label: string, value: string | null) =>
    value
      ? `<tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;font-size:14px;">${label}</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${value}</td>
                </tr>`
      : "";
  const detailRows = [
    detailRow("No. SKP", opts.skpNumber),
    detailRow("Perusahaan", opts.distributorName),
    detailRow("Region", opts.regionName),
  ].join("");

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Revisi Klaim Diminta</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:#b45309;padding:28px 36px;">
              <p style="margin:0;color:#fde68a;font-size:12px;text-transform:uppercase;letter-spacing:1px;font-weight:600;">Trade Marketing Monitor</p>
              <h1 style="margin:8px 0 0;color:#ffffff;font-size:22px;font-weight:700;">Revisi Klaim Diminta</h1>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:32px 36px;">
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Halo, <strong>${opts.recipientName}</strong>,</p>
              <p style="margin:0 0 24px;color:#374151;font-size:15px;">Finance meminta revisi pada salah satu item klaim SKP berikut:</p>

              <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:28px;">
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;width:40%;font-size:14px;">Nama Campaign</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${opts.campaignName}</td>
                </tr>
                ${detailRows}
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;font-size:14px;">Item Direvisi</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${opts.itemLabel}</td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;font-weight:600;color:#374151;font-size:14px;">Catatan Finance</td>
                  <td style="padding:12px 16px;color:#111827;font-size:14px;">${opts.note}</td>
                </tr>
              </table>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${opts.campaignUrl}" style="display:inline-block;background:#b45309;color:#ffffff;padding:13px 32px;border-radius:7px;text-decoration:none;font-weight:700;font-size:15px;">Lihat Detail SKP</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="padding:20px 36px;border-top:1px solid #e5e7eb;background:#f9fafb;">
              <p style="margin:0;color:#9ca3af;font-size:12px;">Email ini dikirim otomatis oleh sistem Trade Marketing Monitor. Mohon tidak membalas email ini.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildClaimApprovedHtml(opts: {
  recipientName: string;
  campaignName: string;
  campaignUrl: string;
}) {
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Klaim Terverifikasi</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:#15803d;padding:28px 36px;">
              <p style="margin:0;color:#bbf7d0;font-size:12px;text-transform:uppercase;letter-spacing:1px;font-weight:600;">Trade Marketing Monitor</p>
              <h1 style="margin:8px 0 0;color:#ffffff;font-size:22px;font-weight:700;">Klaim Terverifikasi</h1>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:32px 36px;">
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Halo, <strong>${opts.recipientName}</strong>,</p>
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Seluruh dokumen klaim untuk SKP <strong>${opts.campaignName}</strong> telah lengkap terverifikasi.</p>
              <p style="margin:0 0 24px;color:#374151;font-size:15px;">Silakan kirim hardcopy dokumen klaim tersebut ke Finance.</p>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${opts.campaignUrl}" style="display:inline-block;background:#15803d;color:#ffffff;padding:13px 32px;border-radius:7px;text-decoration:none;font-weight:700;font-size:15px;">Lihat Detail SKP</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="padding:20px 36px;border-top:1px solid #e5e7eb;background:#f9fafb;">
              <p style="margin:0;color:#9ca3af;font-size:12px;">Email ini dikirim otomatis oleh sistem Trade Marketing Monitor. Mohon tidak membalas email ini.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildSkpSubmittedHtml(opts: {
  recipientName: string;
  campaignName: string;
  submitterName: string;
  dateFormatted: string;
  campaignUrl: string;
}) {
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Pengajuan SKP Baru</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:#1e3a8a;padding:28px 36px;">
              <p style="margin:0;color:#93c5fd;font-size:12px;text-transform:uppercase;letter-spacing:1px;font-weight:600;">Trade Marketing Monitor</p>
              <h1 style="margin:8px 0 0;color:#ffffff;font-size:22px;font-weight:700;">Pengajuan SKP Baru</h1>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:32px 36px;">
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Halo, <strong>${opts.recipientName}</strong>,</p>
              <p style="margin:0 0 24px;color:#374151;font-size:15px;">Ada pengajuan SKP baru yang memerlukan persetujuan Anda. Berikut detailnya:</p>

              <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:28px;">
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;width:40%;font-size:14px;">Nama Campaign</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${opts.campaignName}</td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-weight:600;color:#374151;font-size:14px;">Diajukan Oleh</td>
                  <td style="padding:12px 16px;border-bottom:1px solid #e5e7eb;color:#111827;font-size:14px;">${opts.submitterName}</td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;font-weight:600;color:#374151;font-size:14px;">Tanggal Pengajuan</td>
                  <td style="padding:12px 16px;color:#111827;font-size:14px;">${opts.dateFormatted}</td>
                </tr>
              </table>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${opts.campaignUrl}" style="display:inline-block;background:#1e3a8a;color:#ffffff;padding:13px 32px;border-radius:7px;text-decoration:none;font-weight:700;font-size:15px;">Lihat Detail SKP</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="padding:20px 36px;border-top:1px solid #e5e7eb;background:#f9fafb;">
              <p style="margin:0;color:#9ca3af;font-size:12px;">Email ini dikirim otomatis oleh sistem Trade Marketing Monitor. Mohon tidak membalas email ini.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// ============================================================
// Klaim diajukan → pengunggah khusus (mis. Surat Pengantar Klaim oleh Pusat)
//
// Saklar sendiri, TERPISAH dari SKP_EMAIL_ENABLED, agar email ini bisa
// dinyalakan tanpa menyalakan semua email SKP/klaim lain.
// ============================================================

export interface SpecialUploaderClaimSubmittedEmailOptions {
  to: { email: string; name: string; documentNames: string[] }[];
  campaignName: string;
  campaignId: string;
  claimAmount: number;
  submittedAt: string;
  submitterName: string | null;
}

export async function sendSpecialUploaderClaimSubmittedEmail(
  opts: SpecialUploaderClaimSubmittedEmailOptions
) {
  if (process.env.CLAIM_UPLOADER_EMAIL_ENABLED !== "true") {
    if (process.env.NODE_ENV === "development") {
      console.warn(
        "[Email] CLAIM_UPLOADER_EMAIL_ENABLED is not \"true\" — skipping special uploader email"
      );
    }
    return;
  }

  if (!process.env.RESEND_API_KEY) {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] RESEND_API_KEY not set — skipping email notification");
    }
    return;
  }

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;
  const dateFormatted = new Date(opts.submittedAt).toLocaleString("id-ID", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  });
  const amountFormatted = formatIDR(opts.claimAmount);

  const results = await Promise.allSettled(
    opts.to.map(({ email, name, documentNames }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[${documentNames.length === 1 ? documentNames[0] : "Dokumen Klaim"} Ditunggu] ${opts.campaignName}`,
        html: buildSpecialUploaderClaimSubmittedHtml({
          recipientName: name,
          documentNames,
          campaignName: opts.campaignName,
          campaignUrl,
          dateFormatted,
          amountFormatted,
          submitterName: opts.submitterName,
        }),
      })
    )
  );

  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length > 0) {
    console.error("[Email] Some special uploader emails failed to send:", failed);
  }
}

function escapeHtml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildSpecialUploaderClaimSubmittedHtml(opts: {
  recipientName: string;
  documentNames: string[];
  campaignName: string;
  campaignUrl: string;
  dateFormatted: string;
  amountFormatted: string;
  submitterName: string | null;
}) {
  const docs = opts.documentNames.map(escapeHtml).join(", ");
  const row = (label: string, value: string, last = false) => `
                <tr>
                  <td style="padding:12px 16px;background:#f9fafb;${last ? "" : "border-bottom:1px solid #e5e7eb;"}font-weight:600;color:#374151;width:40%;font-size:14px;">${label}</td>
                  <td style="padding:12px 16px;${last ? "" : "border-bottom:1px solid #e5e7eb;"}color:#111827;font-size:14px;">${value}</td>
                </tr>`;
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Klaim Diajukan — ${docs} Ditunggu</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);">
          <tr>
            <td style="background:#1e3a8a;padding:28px 36px;">
              <p style="margin:0;color:#93c5fd;font-size:12px;text-transform:uppercase;letter-spacing:1px;font-weight:600;">Trade Marketing Monitor</p>
              <h1 style="margin:8px 0 0;color:#ffffff;font-size:22px;font-weight:700;">Klaim Diajukan — ${docs} Ditunggu</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 36px;">
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Halo, <strong>${escapeHtml(opts.recipientName)}</strong>,</p>
              <p style="margin:0 0 24px;color:#374151;font-size:15px;">Klaim untuk SKP berikut baru saja diajukan. <strong>${docs}</strong> belum diunggah dan menunggu dari Anda.</p>

              <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:28px;">${row("Nama SKP", escapeHtml(opts.campaignName))}${row("Nominal Klaim", opts.amountFormatted)}${opts.submitterName ? row("Diajukan oleh", escapeHtml(opts.submitterName)) : ""}${row("Tanggal Diajukan", opts.dateFormatted, true)}
              </table>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${opts.campaignUrl}" style="display:inline-block;background:#1e3a8a;color:#ffffff;padding:13px 32px;border-radius:7px;text-decoration:none;font-weight:700;font-size:15px;">Buka SKP &amp; Unggah Dokumen</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 36px;border-top:1px solid #e5e7eb;background:#f9fafb;">
              <p style="margin:0;color:#9ca3af;font-size:12px;">Email ini dikirim otomatis oleh sistem Trade Marketing Monitor. Mohon tidak membalas email ini.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// ============================================================
// Alur Klaim via Pusat — email langkah alur klaim
//
// Semua email alur klaim memakai saklar CLAIM_FLOW_EMAIL_ENABLED, terpisah
// dari SKP_EMAIL_ENABLED (persetujuan SKP). Kerangka HTML-nya satu
// (buildClaimFlowHtml) supaya langkah berikutnya (diteruskan, dikembalikan,
// ditarik) tinggal mengisi judul dan baris rincian.
// ============================================================

function claimFlowEmailReady(label: string): boolean {
  if (process.env.CLAIM_FLOW_EMAIL_ENABLED !== "true") {
    if (process.env.NODE_ENV === "development") {
      console.warn(`[Email] CLAIM_FLOW_EMAIL_ENABLED is not "true" — skipping ${label} email`);
    }
    return false;
  }
  if (!process.env.RESEND_API_KEY) {
    if (process.env.NODE_ENV === "development") {
      console.warn("[Email] RESEND_API_KEY not set — skipping email notification");
    }
    return false;
  }
  return true;
}

/** `rows`: nilai kosong tidak ditampilkan. Semua teks di-escape di sini. */
function buildClaimFlowHtml(opts: {
  recipientName: string;
  heading: string;
  intro: string;
  rows: [label: string, value: string | null | undefined][];
  campaignUrl: string;
}) {
  const rows = opts.rows.filter(([, value]) => !!value);
  const rowsHtml = rows
    .map(([label, value], i) => {
      const border = i === rows.length - 1 ? "" : "border-bottom:1px solid #e5e7eb;";
      return `<tr>
                  <td style="padding:12px 16px;background:#f9fafb;${border}font-weight:600;color:#374151;width:40%;font-size:14px;">${escapeHtml(label)}</td>
                  <td style="padding:12px 16px;${border}color:#111827;font-size:14px;">${escapeHtml(value as string)}</td>
                </tr>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(opts.heading)}</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08);">
          <tr>
            <td style="background:#a16207;padding:28px 36px;">
              <p style="margin:0;color:#fef08a;font-size:12px;text-transform:uppercase;letter-spacing:1px;font-weight:600;">Trade Marketing Monitor</p>
              <h1 style="margin:8px 0 0;color:#ffffff;font-size:22px;font-weight:700;">${escapeHtml(opts.heading)}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 36px;">
              <p style="margin:0 0 16px;color:#374151;font-size:15px;">Halo, <strong>${escapeHtml(opts.recipientName)}</strong>,</p>
              <p style="margin:0 0 24px;color:#374151;font-size:15px;">${escapeHtml(opts.intro)}</p>

              <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;margin-bottom:28px;">
                ${rowsHtml}
              </table>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${opts.campaignUrl}" style="display:inline-block;background:#a16207;color:#ffffff;padding:13px 32px;border-radius:7px;text-decoration:none;font-weight:700;font-size:15px;">Lihat Detail SKP</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 36px;border-top:1px solid #e5e7eb;background:#f9fafb;">
              <p style="margin:0;color:#9ca3af;font-size:12px;">Email ini dikirim otomatis oleh sistem Trade Marketing Monitor. Mohon tidak membalas email ini.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export interface ClaimSentToPusatEmailOptions {
  to: { email: string; name: string }[];
  campaignName: string;
  campaignId: string;
  skpNumber?: string | null;
  distributorName?: string | null;
  regionName?: string | null;
  /** Akun cabang yang menekan Kirim ke Pusat. */
  senderName?: string | null;
  /** Dokumen wajib yang belum ada filenya saat dikirim. */
  missingDocumentNames?: string[];
}

/** Cabang mengirim klaim ke Pusat → petugas Pusat (Fase 2). */
export async function sendClaimSentToPusatEmail(opts: ClaimSentToPusatEmailOptions) {
  if (!claimFlowEmailReady("claim sent to Pusat")) return;

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;
  const missing = opts.missingDocumentNames ?? [];

  const results = await Promise.allSettled(
    opts.to.map(({ email, name }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[Klaim Menunggu Pusat] ${opts.campaignName}`,
        html: buildClaimFlowHtml({
          recipientName: name,
          heading: "Klaim Menunggu Pusat",
          intro:
            "Cabang mengirim klaim SKP berikut ke Pusat. Klaim menunggu Anda sebelum diteruskan ke Finance.",
          rows: [
            ["Nama Campaign", opts.campaignName],
            ["No. SKP", opts.skpNumber],
            ["Perusahaan", opts.distributorName],
            ["Region", opts.regionName],
            ["Dikirim oleh", opts.senderName],
            ["Dokumen belum ada", missing.length > 0 ? missing.join(", ") : null],
          ],
          campaignUrl,
        }),
      })
    )
  );

  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length > 0) {
    console.error("[Email] Some claim-sent-to-Pusat emails failed to send:", failed);
  }
}

export interface ClaimForwardedToFinanceEmailOptions {
  to: { email: string; name: string }[];
  campaignName: string;
  campaignId: string;
  skpNumber?: string | null;
  distributorName?: string | null;
  regionName?: string | null;
  /** Petugas Pusat (atau admin) yang menekan Teruskan ke Finance. */
  forwarderName?: string | null;
  /**
   * true = klaim diajukan cabang langsung ke Finance (perusahaan tanpa petugas
   * Pusat, Fase 7); `forwarderName` = akun yang menekan Submit Klaim.
   */
  direct?: boolean;
  invoiceNumber: string;
  invoiceAmount: number;
  /** "YYYY-MM-DD". */
  invoiceDate: string;
  /** Dokumen wajib cabang yang belum ada filenya saat diteruskan. */
  missingDocumentNames?: string[];
}

/**
 * Klaim sampai ke Finance → semua akun Finance aktif: diteruskan petugas Pusat
 * (Fase 3) atau diajukan cabang langsung di jalur tanpa Pusat (Fase 7).
 */
export async function sendClaimForwardedToFinanceEmail(opts: ClaimForwardedToFinanceEmailOptions) {
  if (!claimFlowEmailReady("claim forwarded to Finance")) return;

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;
  const missing = opts.missingDocumentNames ?? [];
  const amountFormatted = new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(opts.invoiceAmount);
  // Tanggal kalender, bukan saat — diformat di UTC supaya tidak bergeser hari.
  const dateFormatted = new Date(`${opts.invoiceDate}T00:00:00Z`).toLocaleDateString("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

  const results = await Promise.allSettled(
    opts.to.map(({ email, name }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[Klaim Diajukan] ${opts.campaignName}`,
        html: buildClaimFlowHtml({
          recipientName: name,
          heading: "Klaim Siap Diverifikasi",
          intro: opts.direct
            ? "Distributor mengajukan klaim SKP berikut ke Finance. Klaim menunggu verifikasi dokumen dan Nilai Invoice."
            : "Pusat distributor meneruskan klaim SKP berikut ke Finance. Klaim menunggu verifikasi dokumen dan Nilai Invoice.",
          rows: [
            ["Nama Campaign", opts.campaignName],
            ["No. SKP", opts.skpNumber],
            ["Perusahaan", opts.distributorName],
            ["Region", opts.regionName],
            ["No. Invoice", opts.invoiceNumber],
            ["Nilai Invoice", amountFormatted],
            ["Tanggal Invoice", dateFormatted],
            [opts.direct ? "Diajukan oleh" : "Diteruskan oleh", opts.forwarderName],
            ["Dokumen belum ada", missing.length > 0 ? missing.join(", ") : null],
          ],
          campaignUrl,
        }),
      })
    )
  );

  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length > 0) {
    console.error("[Email] Some claim-forwarded-to-Finance emails failed to send:", failed);
  }
}

export interface ClaimReturnedToCabangEmailOptions {
  to: { email: string; name: string }[];
  campaignName: string;
  campaignId: string;
  skpNumber?: string | null;
  distributorName?: string | null;
  regionName?: string | null;
  /** Petugas Pusat (atau admin) yang menekan Kembalikan ke Cabang. */
  returnerName?: string | null;
  /** Catatan wajib dari Pusat. */
  note: string;
}

/** Petugas Pusat mengembalikan klaim → cabang pengirim (Fase 4). */
export async function sendClaimReturnedToCabangEmail(opts: ClaimReturnedToCabangEmailOptions) {
  if (!claimFlowEmailReady("claim returned to cabang")) return;

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;

  const results = await Promise.allSettled(
    opts.to.map(({ email, name }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[Klaim Dikembalikan] ${opts.campaignName}`,
        html: buildClaimFlowHtml({
          recipientName: name,
          heading: "Klaim Dikembalikan Pusat",
          intro:
            "Pusat mengembalikan klaim SKP berikut. Perbaiki sesuai catatan, lalu kirim ulang ke Pusat.",
          rows: [
            ["Nama Campaign", opts.campaignName],
            ["No. SKP", opts.skpNumber],
            ["Perusahaan", opts.distributorName],
            ["Region", opts.regionName],
            ["Dikembalikan oleh", opts.returnerName],
            ["Catatan Pusat", opts.note],
          ],
          campaignUrl,
        }),
      })
    )
  );

  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length > 0) {
    console.error("[Email] Some claim-returned-to-cabang emails failed to send:", failed);
  }
}

export interface ClaimWithdrawnFromPusatEmailOptions {
  to: { email: string; name: string }[];
  campaignName: string;
  campaignId: string;
  skpNumber?: string | null;
  distributorName?: string | null;
  regionName?: string | null;
  /** Akun pengirim (atau admin) yang menekan Tarik Kembali. */
  withdrawerName?: string | null;
}

/** Pengirim menarik kembali klaim yang menunggu Pusat → petugas Pusat (Fase 4). */
export async function sendClaimWithdrawnFromPusatEmail(opts: ClaimWithdrawnFromPusatEmailOptions) {
  if (!claimFlowEmailReady("claim withdrawn from Pusat")) return;

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;

  const results = await Promise.allSettled(
    opts.to.map(({ email, name }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[Klaim Ditarik Kembali] ${opts.campaignName}`,
        html: buildClaimFlowHtml({
          recipientName: name,
          heading: "Klaim Ditarik Kembali",
          intro:
            "Cabang menarik kembali klaim SKP berikut. Klaim tidak lagi menunggu Pusat sampai dikirim ulang.",
          rows: [
            ["Nama Campaign", opts.campaignName],
            ["No. SKP", opts.skpNumber],
            ["Perusahaan", opts.distributorName],
            ["Region", opts.regionName],
            ["Ditarik oleh", opts.withdrawerName],
          ],
          campaignUrl,
        }),
      })
    )
  );

  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length > 0) {
    console.error("[Email] Some claim-withdrawn-from-Pusat emails failed to send:", failed);
  }
}

export interface ClaimPulledBackToPusatEmailOptions {
  to: { email: string; name: string }[];
  campaignName: string;
  campaignId: string;
  skpNumber?: string | null;
  distributorName?: string | null;
  regionName?: string | null;
  /** Petugas Pusat (atau admin) yang menekan Tarik ke Pusat. */
  pullerName?: string | null;
}

/** Petugas Pusat menarik klaim yang sudah diteruskan → semua akun Finance aktif (Fase 5). */
export async function sendClaimPulledBackToPusatEmail(opts: ClaimPulledBackToPusatEmailOptions) {
  if (!claimFlowEmailReady("claim pulled back to Pusat")) return;

  const campaignUrl = `${APP_URL}/campaigns/${opts.campaignId}`;

  const results = await Promise.allSettled(
    opts.to.map(({ email, name }) =>
      resend.emails.send({
        from: FROM_EMAIL,
        to: email,
        subject: `[Klaim Ditarik ke Pusat] ${opts.campaignName}`,
        html: buildClaimFlowHtml({
          recipientName: name,
          heading: "Klaim Ditarik ke Pusat",
          intro:
            "Pusat distributor menarik kembali klaim SKP berikut. Klaim tidak perlu diverifikasi sampai Pusat meneruskannya lagi; keputusan verifikasi yang sudah ada tetap tersimpan.",
          rows: [
            ["Nama Campaign", opts.campaignName],
            ["No. SKP", opts.skpNumber],
            ["Perusahaan", opts.distributorName],
            ["Region", opts.regionName],
            ["Ditarik oleh", opts.pullerName],
          ],
          campaignUrl,
        }),
      })
    )
  );

  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length > 0) {
    console.error("[Email] Some claim-pulled-back-to-Pusat emails failed to send:", failed);
  }
}
