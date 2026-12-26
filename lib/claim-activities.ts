/**
 * Aktivitas Klaim pada SKP (plans/prd-aktivitas-klaim-dokumen.md, Fase 3).
 * Tiap kategori promosi punya nol, satu, atau beberapa pilihan aktivitas.
 *
 * Murni, tanpa I/O. Padanan di database: trigger campaigns_claim_activity_guard
 * (migrasi 105), yang tetap menjadi penentu akhir.
 */

export type ClaimActivityOption = { id: string; name: string };

/** Pilihan aktivitas per id kategori promosi; kategori tanpa aktivitas tidak punya kunci. */
export type ClaimActivityOptions = Record<string, ClaimActivityOption[]>;

/** Kolom untuk membaca pilihan aktivitas dari claim_activity_categories. */
export const CLAIM_ACTIVITY_OPTIONS_SELECT =
  "promotion_category_id, activity:claim_activities(id, name, sort_order, is_active)";

export type ClaimActivityCategoryJoin = {
  promotion_category_id: string;
  activity: { id: string; name: string; sort_order: number; is_active: boolean } | null;
};

export function claimActivityOptionsByCategory(
  rows: ClaimActivityCategoryJoin[]
): ClaimActivityOptions {
  const sorted = rows
    .flatMap((r) =>
      r.activity?.is_active ? [{ categoryId: r.promotion_category_id, ...r.activity }] : []
    )
    .sort((a, b) => a.sort_order - b.sort_order);
  const out: ClaimActivityOptions = {};
  for (const { categoryId, id, name } of sorted) {
    (out[categoryId] ??= []).push({ id, name });
  }
  return out;
}

/**
 * Aktivitas yang dipegang form untuk sebuah kategori: pilihan yang masih cocok
 * dipertahankan, kategori beraktivitas tunggal terisi sendiri, selain itu kosong.
 */
export function resolveClaimActivity(
  options: ClaimActivityOptions,
  categoryId: string,
  currentId: string
): string {
  const choices = options[categoryId] ?? [];
  if (choices.some((o) => o.id === currentId)) return currentId;
  return choices.length === 1 ? choices[0].id : "";
}

export const CLAIM_ACTIVITY_REQUIRED_ERROR = "Aktivitas Klaim harus dipilih";

/**
 * `choices` = pilihan kategori SKP itu. Draft boleh tanpa aktivitas; pengajuan
 * tidak, bila kategorinya punya lebih dari satu pilihan.
 */
export function claimActivityError(
  choices: ClaimActivityOption[] | undefined,
  activityId: string | null | undefined,
  { submitting }: { submitting: boolean }
): string | null {
  const list = choices ?? [];
  if (activityId) {
    return list.some((o) => o.id === activityId)
      ? null
      : "Aktivitas Klaim tidak termasuk pilihan kategori promosi SKP ini";
  }
  return submitting && list.length > 1 ? CLAIM_ACTIVITY_REQUIRED_ERROR : null;
}

// ============================================================
// "Ubah Aktivitas" oleh admin (Fase 4). Padanan di database: fungsi
// change_campaign_claim_activity dan trigger campaigns_claim_activity_guard
// (migrasi 106).
// ============================================================

/** Klaim sudah sampai Finance: daftar dokumennya tidak boleh berubah lagi. */
export const CLAIM_AT_FINANCE_STATUSES: readonly string[] = [
  "claim_submitted",
  "claim_verified",
  "ready_to_pay",
  "paid",
  "completed",
];

/**
 * Pesan penolakan "Ubah Aktivitas", atau null jika boleh. Klaim turunan selalu
 * mengikuti SKP induknya; SKP lain terkunci sejak Klaim Diajukan.
 */
export function claimActivityChangeBlocker(campaign: {
  status: string;
  parent_campaign_id?: string | null;
}): string | null {
  if (campaign.parent_campaign_id) {
    return "Aktivitas Klaim pada klaim turunan mengikuti SKP induknya. Ubah di SKP induk.";
  }
  if (CLAIM_AT_FINANCE_STATUSES.includes(campaign.status)) {
    return "Aktivitas Klaim tidak dapat diubah karena klaim sudah sampai Finance";
  }
  return null;
}

export type ClaimActivityChangeOutcome = {
  /** Aktivitas SKP ini berubah (dan tercatat). */
  changed: boolean;
  /** Klaim turunan yang ikut berubah. */
  childrenChanged: number;
  /** Klaim turunan yang sudah sampai Finance dan dibiarkan. */
  childrenSkipped: number;
};

/** Kalimat hasil "Ubah Aktivitas" untuk admin. */
export function claimActivityChangeSummary({
  changed,
  childrenChanged,
  childrenSkipped,
}: ClaimActivityChangeOutcome): string {
  const parts: string[] = [];
  if (changed) {
    parts.push("Aktivitas Klaim berhasil diubah.");
    if (childrenChanged > 0) parts.push(`${childrenChanged} klaim turunan ikut berubah.`);
  } else if (childrenChanged > 0) {
    parts.push(`${childrenChanged} klaim turunan disamakan dengan SKP induk.`);
  } else {
    parts.push("Tidak ada perubahan Aktivitas Klaim.");
  }
  if (childrenSkipped > 0) {
    parts.push(`${childrenSkipped} klaim turunan sudah sampai Finance dan tidak berubah.`);
  }
  return parts.join(" ");
}
