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
