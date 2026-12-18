import type { CampaignStatus } from "@/types/database";

// Status yang memotong Budget Tersisa AA: budget dianggap ter-commit sejak
// approval pertama (L1), bukan sejak submit. draft/submitted/rejected/cancelled
// tidak memotong. Dipakai halaman admin AA, pengecekan form, dan layar approval.
export const COMMITTED_CAMPAIGN_STATUSES: readonly CampaignStatus[] = [
  "approved_l1",
  "approved_l2",
  "approved_l3",
  "approved_l4",
  "approved",
  "ongoing",
  "pusat_review",
  "claim_submitted",
  "claim_verified",
  "ready_to_pay",
  "paid",
  "completed",
];

// Status SKP yang tampil di daftar SKP, Rekap, dan export Excel distributor:
// sejak disetujui sampai selesai, agar distributor tetap bisa membuka SKP-nya
// untuk Submit Klaim, revisi, dan memantau pembayaran. Sama dengan RLS
// campaigns_select_distributor (migrasi 038).
export const DISTRIBUTOR_VISIBLE_CAMPAIGN_STATUSES: readonly CampaignStatus[] = [
  "approved",
  "ongoing",
  "pusat_review",
  "claim_submitted",
  "claim_verified",
  "ready_to_pay",
  "paid",
  "completed",
];

export function isCommittedStatus(status: CampaignStatus): boolean {
  return COMMITTED_CAMPAIGN_STATUSES.includes(status);
}

export function sumCommittedBudgetByAA(
  campaigns: readonly {
    action_approval_id: string | null;
    requested_budget: number | null;
    status: CampaignStatus;
  }[]
): Record<string, number> {
  return campaigns.reduce<Record<string, number>>((acc, c) => {
    if (!c.action_approval_id || !isCommittedStatus(c.status)) return acc;
    acc[c.action_approval_id] =
      (acc[c.action_approval_id] ?? 0) + (c.requested_budget ?? 0);
    return acc;
  }, {});
}

// Sisa budget AA = target − total komitmen. Campaign yang sedang direview
// (excludeCampaignId) dikeluarkan dari total agar tidak dihitung terhadap
// dirinya sendiri saat sudah berstatus komitmen.
export function computeAARemainingBudget(
  targetBudget: number,
  campaigns: readonly {
    id: string;
    requested_budget: number | null;
    status: CampaignStatus;
  }[],
  excludeCampaignId?: string
): number {
  const committedTotal = campaigns.reduce((sum, c) => {
    if (c.id === excludeCampaignId || !isCommittedStatus(c.status)) return sum;
    return sum + (c.requested_budget ?? 0);
  }, 0);
  return targetBudget - committedTotal;
}

export function groupCampaignsByCommitment<
  T extends { requested_budget: number | null; status: CampaignStatus },
>(
  campaigns: readonly T[]
): {
  committed: T[];
  notCommitted: T[];
  committedTotal: number;
  notCommittedTotal: number;
} {
  const committed: T[] = [];
  const notCommitted: T[] = [];
  for (const c of campaigns) {
    (isCommittedStatus(c.status) ? committed : notCommitted).push(c);
  }
  const total = (list: T[]) =>
    list.reduce((sum, c) => sum + (c.requested_budget ?? 0), 0);
  return {
    committed,
    notCommitted,
    committedTotal: total(committed),
    notCommittedTotal: total(notCommitted),
  };
}

export const statusConfig: Record<
  CampaignStatus,
  { label: string; className: string }
> = {
  draft: {
    label: "Draft",
    className: "bg-slate-500/15 text-slate-400 border-slate-500/25",
  },
  submitted: {
    label: "Diajukan",
    className: "bg-blue-500/15 text-blue-400 border-blue-500/25",
  },
  approved_l1: {
    label: "Disetujui L1",
    className: "bg-cyan-500/15 text-cyan-400 border-cyan-500/25",
  },
  approved_l2: {
    label: "Disetujui L2",
    className: "bg-sky-500/15 text-sky-400 border-sky-500/25",
  },
  approved_l3: {
    label: "Disetujui L3",
    className: "bg-violet-500/15 text-violet-400 border-violet-500/25",
  },
  approved_l4: {
    label: "Disetujui L4",
    className: "bg-indigo-500/15 text-indigo-400 border-indigo-500/25",
  },
  approved: {
    label: "Disetujui",
    className: "bg-emerald-500/15 text-emerald-400 border-emerald-500/25",
  },
  rejected: {
    label: "Ditolak",
    className: "bg-rose-500/15 text-rose-400 border-rose-500/25",
  },
  ongoing: {
    label: "Berjalan",
    className: "bg-amber-500/15 text-amber-400 border-amber-500/25",
  },
  pusat_review: {
    label: "Menunggu Pusat",
    className: "bg-yellow-500/15 text-yellow-400 border-yellow-500/25",
  },
  claim_submitted: {
    label: "Klaim Diajukan",
    className: "bg-orange-500/15 text-orange-400 border-orange-500/25",
  },
  claim_verified: {
    label: "Terverifikasi",
    className: "bg-lime-500/15 text-lime-400 border-lime-500/25",
  },
  ready_to_pay: {
    label: "Akan Segera Dibayar",
    className: "bg-fuchsia-500/15 text-fuchsia-400 border-fuchsia-500/25",
  },
  paid: {
    label: "Paid",
    className: "bg-teal-500/15 text-teal-400 border-teal-500/25",
  },
  completed: {
    label: "Selesai",
    className: "bg-emerald-700/15 text-emerald-300 border-emerald-700/25",
  },
  cancelled: {
    label: "Dibatalkan",
    className: "bg-slate-700/15 text-slate-500 border-slate-700/25",
  },
};

/**
 * Klaim turunan SKP Nasional lahir berstatus "approved", tapi bagi distributor
 * artinya klaim masih draft (belum diajukan) — label "Disetujui" membuat
 * mereka mengira klaimnya sudah terkirim.
 */
export const CHILD_CLAIM_DRAFT_STATUS_CONFIG = {
  label: "Draft – Belum Diajukan",
  className: "bg-slate-500/15 text-slate-300 border-slate-500/25",
};

export function getStatusConfig(
  status: CampaignStatus,
  opts?: { isChildClaim?: boolean }
) {
  if (opts?.isChildClaim && status === "approved") return CHILD_CLAIM_DRAFT_STATUS_CONFIG;
  return statusConfig[status] ?? statusConfig.draft;
}
