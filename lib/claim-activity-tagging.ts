/**
 * Penandaan Aktivitas Klaim pada SKP lama (plans/plan-aktivitas-klaim-dokumen.md,
 * Fase 5): usulan dari nama SKP, pembacaan Excel yang sudah disetujui, dan
 * pemeriksaan sesudahnya.
 *
 * Murni, tanpa I/O. Dipakai scripts/tag-claim-activities.mjs. Penentu akhir
 * tetap trigger campaigns_claim_activity_guard (migrasi 106).
 */

import { CLAIM_AT_FINANCE_STATUSES, type ClaimActivityOptions } from "@/lib/claim-activities";

/**
 * SKP yang perlu ditandai: sedang disetujui atau boleh diklaim, belum sampai
 * Finance. Draft dan Ditolak tidak termasuk: aktivitasnya dipilih pembuat SKP
 * saat mengajukan (wajib sejak Fase 3).
 */
export const TAGGABLE_STATUSES: readonly string[] = [
  "submitted",
  "approved_l1",
  "approved_l2",
  "approved_l3",
  "approved_l4",
  "approved",
  "ongoing",
  "pusat_review",
];

export const RAFAKSI = "Rafaksi";
export const ADD_DISCOUNT = "Add. Discount / Trade Promo";

export type TaggingCampaign = {
  id: string;
  skp_number: string | null;
  name: string;
  mechanism: string | null;
  status: string;
  parent_campaign_id: string | null;
  promotion_category_id: string | null;
  claim_activity_id: string | null;
  distributor_name: string | null;
};

const isTaggable = (c: TaggingCampaign) => TAGGABLE_STATUSES.includes(c.status);
const isAtFinance = (c: TaggingCampaign) => CLAIM_AT_FINANCE_STATUSES.includes(c.status);
const choicesOf = (options: ClaimActivityOptions, c: TaggingCampaign) =>
  (c.promotion_category_id ? options[c.promotion_category_id] : undefined) ?? [];

// ============================================================
// USULAN
// ============================================================

const RAFAKSI_WORD = /rafaksi|rafraksi|refaksi/i;
/** Termasuk salah ketik seperti "rafakasi" dan "refraksi". */
const RAFAKSI_LIKE = /raf\w*si|ref\w*aksi/i;
/** "07 Raf Nov '26", "09_Raf_Dec '26". */
const RAFAKSI_ABBREVIATION = /(^|[^a-z])raf([^a-z]|$)/i;
const WITHOUT_RAFAKSI =
  /\b(tanpa|non|bukan|tidak\s+(ada|termasuk))[\s-]+(\w+\s+){0,2}(raf|ref)\w*si/i;
const SAMPLE_SKP = /\b(demo|contoh|tutorial)\b|jangan\s+(dihapus|dipakai)/i;

/** "3333333333", "0108/ASM/WWI/MNH/IX/2026": tidak ada kata yang menjelaskan programnya. */
function isLetterNumberOnly(name: string): boolean {
  if (!/\d/.test(name)) return false;
  const hasSlash = name.includes("/");
  return name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .every(
      (token) =>
        /^\d+$/.test(token) ||
        /^(no|nomor|surat|skp)$/i.test(token) ||
        (hasSlash && /^[A-Z]{1,5}$/.test(token))
    );
}

export type ClaimActivitySuggestion = {
  activityName: string;
  reason: string;
  /** Tidak kosong = masuk lembar meragukan. */
  doubts: string[];
};

export function suggestClaimActivity(campaign: {
  name: string;
  mechanism: string | null;
  distributor_name: string | null;
}): ClaimActivitySuggestion {
  const { name } = campaign;
  const doubts: string[] = [];
  let activityName = ADD_DISCOUNT;
  let reason = "Nama tidak menyebut rafaksi";

  if (WITHOUT_RAFAKSI.test(name)) {
    reason = "Nama menyebut tanpa rafaksi";
    doubts.push(reason);
  } else if (RAFAKSI_WORD.test(name)) {
    activityName = RAFAKSI;
    reason = "Nama menyebut rafaksi";
  } else if (RAFAKSI_LIKE.test(name) || RAFAKSI_ABBREVIATION.test(name)) {
    activityName = RAFAKSI;
    reason = "Nama memuat singkatan atau salah ketik yang mirip rafaksi";
    doubts.push(reason);
  } else if (RAFAKSI_LIKE.test(campaign.mechanism ?? "")) {
    doubts.push("Rafaksi hanya disebut di mekanisme, tidak di nama");
  }
  if (isLetterNumberOnly(name)) doubts.push("Nama hanya berupa nomor surat");
  if (SAMPLE_SKP.test(name) || SAMPLE_SKP.test(campaign.distributor_name ?? "")) {
    doubts.push("SKP contoh/demo");
  }
  return { activityName, reason, doubts };
}

export type TaggingProposal<T extends TaggingCampaign = TaggingCampaign> = {
  campaign: T;
  /** null = usulan tidak ditawarkan kategori SKP ini. */
  activityName: string | null;
  reason: string;
  doubts: string[];
  /** Klaim turunan yang akan mengikuti SKP ini. */
  childCount: number;
};

const needsTagging = (options: ClaimActivityOptions, c: TaggingCampaign) =>
  choicesOf(options, c).length > 1 &&
  !c.claim_activity_id &&
  !c.parent_campaign_id &&
  isTaggable(c);

export function planTaggingPreview<T extends TaggingCampaign>(input: {
  campaigns: T[];
  options: ClaimActivityOptions;
}) {
  const { campaigns, options } = input;
  const childCounts = new Map<string, number>();
  for (const { parent_campaign_id: parentId } of campaigns) {
    if (parentId) childCounts.set(parentId, (childCounts.get(parentId) ?? 0) + 1);
  }

  const clear: TaggingProposal<T>[] = [];
  const doubtful: TaggingProposal<T>[] = [];
  const excluded = { alreadyTagged: 0, atFinance: 0, notRunning: 0, children: 0 };
  for (const campaign of campaigns) {
    const choices = choicesOf(options, campaign);
    if (choices.length < 2) continue;
    if (campaign.parent_campaign_id) excluded.children++;
    else if (campaign.claim_activity_id) excluded.alreadyTagged++;
    else if (isAtFinance(campaign)) excluded.atFinance++;
    else if (!isTaggable(campaign)) excluded.notRunning++;
    else {
      const suggestion = suggestClaimActivity(campaign);
      const offered = choices.some((o) => o.name === suggestion.activityName);
      const doubts = offered
        ? suggestion.doubts
        : [...suggestion.doubts, `${suggestion.activityName} bukan pilihan kategori SKP ini`];
      (doubts.length ? doubtful : clear).push({
        campaign,
        activityName: offered ? suggestion.activityName : null,
        reason: suggestion.reason,
        doubts,
        childCount: childCounts.get(campaign.id) ?? 0,
      });
    }
  }
  return { clear, doubtful, excluded };
}

// ============================================================
// MEMBACA EXCEL
// ============================================================

export type TaggingDecision = {
  sheet: string;
  /** Nomor baris seperti terlihat di Excel. */
  rowNumber: number;
  id: string;
  skpNumber: string;
  name: string;
  decision: string;
};

const cellText = (value: unknown) => String(value ?? "").trim();
const normalize = (value: unknown) => cellText(value).toLowerCase();

/** `sheet` = baris × kolom mulai dari baris 1. Kolom dicari menurut judulnya. */
export function readTaggingDecisions(sheetName: string, sheet: unknown[][]): TaggingDecision[] {
  for (let h = 0; h < sheet.length; h++) {
    const headers = Array.from(sheet[h] ?? [], normalize);
    const idCol = headers.findIndex((t) => t.startsWith("id skp"));
    const numberCol = headers.indexOf("no. skp");
    const nameCol = headers.indexOf("nama skp");
    const decisionCol = headers.indexOf("keputusan");
    if ([idCol, numberCol, nameCol, decisionCol].some((col) => col < 0)) continue;

    return sheet
      .map((cells, index) => ({
        sheet: sheetName,
        rowNumber: index + 1,
        id: cellText(cells?.[idCol]),
        skpNumber: cellText(cells?.[numberCol]),
        name: cellText(cells?.[nameCol]),
        decision: cellText(cells?.[decisionCol]),
      }))
      .slice(h + 1)
      .filter((row) => row.id || row.skpNumber || row.name || row.decision);
  }
  throw new Error(
    `Lembar "${sheetName}" harus punya kolom: Keputusan, No. SKP, Nama SKP, ID SKP.`
  );
}

/** Nama penyetuju dari lembar Petunjuk, atau null bila belum disetujui. */
export function readTaggingApproval(sheet: unknown[][]): string | null {
  const row = sheet.find((cells) => normalize(cells?.[0]).startsWith("disetujui oleh"));
  return cellText(row?.[1]) || null;
}

// ============================================================
// MENERAPKAN
// ============================================================

export type TaggingToApply = TaggingDecision & { activityId: string; activityName: string };

export function planTaggingApply<T extends TaggingCampaign>(input: {
  decisions: TaggingDecision[];
  campaigns: T[];
  options: ClaimActivityOptions;
}) {
  const { decisions, campaigns, options } = input;
  const byId = new Map(campaigns.map((c) => [c.id, c]));
  const occurrences = new Map<string, number>();
  for (const { id } of decisions) occurrences.set(id, (occurrences.get(id) ?? 0) + 1);

  const toApply: TaggingToApply[] = [];
  const skipped: (TaggingDecision & { reason: string })[] = [];
  const undecided: TaggingDecision[] = [];
  const problems: (TaggingDecision & { reason: string })[] = [];

  for (const row of decisions) {
    const problem = (reason: string) => problems.push({ ...row, reason });
    const skip = (reason: string) => skipped.push({ ...row, reason });

    const campaign = byId.get(row.id);
    if (!campaign) {
      problem("ID SKP kosong atau tidak ada di database");
      continue;
    }
    if (occurrences.get(row.id)! > 1) {
      problem("SKP muncul lebih dari satu kali di Excel");
      continue;
    }
    // Menyortir satu kolom saja di Excel memasangkan keputusan dengan SKP lain.
    if (row.skpNumber !== cellText(campaign.skp_number) || row.name !== cellText(campaign.name)) {
      problem("No. SKP atau nama tidak cocok dengan ID-nya; baris mungkin tergeser");
      continue;
    }
    if (campaign.parent_campaign_id) {
      problem("Klaim turunan mengikuti SKP induknya");
      continue;
    }
    if (!row.decision) {
      undecided.push(row);
      continue;
    }
    const choices = choicesOf(options, campaign);
    const activity = choices.find((o) => normalize(o.name) === normalize(row.decision));
    if (!activity) {
      problem(`"${row.decision}" bukan pilihan aktivitas kategori SKP ini`);
      continue;
    }
    if (campaign.claim_activity_id) {
      const current = choices.find((o) => o.id === campaign.claim_activity_id);
      skip(
        campaign.claim_activity_id === activity.id
          ? "sudah terisi"
          : `sudah terisi ${current?.name ?? "aktivitas lain"}, berbeda dari keputusan`
      );
    } else if (isAtFinance(campaign)) skip("klaim sudah di Finance");
    else if (!isTaggable(campaign)) skip("SKP kini Draft, Ditolak, atau Dibatalkan");
    else toApply.push({ ...row, activityId: activity.id, activityName: activity.name });
  }

  const notInFile = campaigns.filter((c) => needsTagging(options, c) && !occurrences.has(c.id));
  return { toApply, skipped, undecided, problems, notInFile };
}

/** Klaim turunan dari `parentIds` yang aktivitasnya belum sama dengan induknya. */
export function planChildSync<T extends TaggingCampaign>(input: {
  parentIds: ReadonlySet<string>;
  campaigns: T[];
}): { toSync: { id: string; activityId: string }[]; atFinance: T[] } {
  const byId = new Map(input.campaigns.map((c) => [c.id, c]));
  const toSync: { id: string; activityId: string }[] = [];
  const atFinance: T[] = [];
  for (const child of input.campaigns) {
    const parentId = child.parent_campaign_id;
    if (!parentId || !input.parentIds.has(parentId)) continue;
    const activityId = byId.get(parentId)?.claim_activity_id;
    if (!activityId || child.claim_activity_id === activityId) continue;
    if (isAtFinance(child)) atFinance.push(child);
    else toSync.push({ id: child.id, activityId });
  }
  return { toSync, atFinance };
}

// ============================================================
// VERIFIKASI
// ============================================================

export function findTaggingGaps<T extends TaggingCampaign>(input: {
  campaigns: T[];
  options: ClaimActivityOptions;
}) {
  const { campaigns, options } = input;
  const byId = new Map(campaigns.map((c) => [c.id, c]));
  const hasActivities = (c: T) => choicesOf(options, c).length > 0;
  return {
    /** Harus kosong sebelum Fase 6. */
    missing: campaigns.filter((c) => isTaggable(c) && hasActivities(c) && !c.claim_activity_id),
    /** Harus kosong: turunan yang belum sampai Finance tetapi berbeda dari induknya. */
    mismatchedChildren: campaigns.filter((c) => {
      if (!c.parent_campaign_id || isAtFinance(c)) return false;
      const expected = byId.get(c.parent_campaign_id)?.claim_activity_id;
      return !!expected && c.claim_activity_id !== expected;
    }),
    /** Informasi: memakai daftar lama selama di Finance, tetapi perlu aktivitas bila kembali. */
    atFinance: campaigns.filter((c) => isAtFinance(c) && hasActivities(c) && !c.claim_activity_id),
    /** Informasi: berjalan, kategorinya memang tidak punya aktivitas. */
    withoutActivityCategory: campaigns.filter((c) => isTaggable(c) && !hasActivities(c)).length,
  };
}
