"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { canEditCampaignDraft, type DraftEditActor } from "@/lib/campaign-edit-access";
import { Plus, ExternalLink, Pencil, CheckSquare, Download, Trash2, CheckCircle2, AlertTriangle, X, Globe, FileClock } from "lucide-react";
import { toast } from "sonner";
import { formatDate, formatIDR } from "@/lib/utils";
import {
  campaignDepotFilterOptions,
  filterCampaignsByDepot,
  joinDepotNames,
  type DepotListRow,
  type DepotsByCampaign,
} from "@/lib/distributor-depots";
import { filterBySearch } from "@/lib/search";
import { getStatusConfig, statusConfig } from "@/lib/campaign-status";
import { Select } from "@/components/ui/select";
import { BudgetProgress } from "@/components/budget-progress";
import { CampaignFormModal } from "./campaign-form-modal";
import type { ClaimActivityOptions } from "@/lib/claim-activities";
import { createDistributorReceiptAction, deleteCampaignAdminAction, getCampaignEditDataAction } from "@/app/actions/campaigns";
import {
  SPECIAL_UPLOADER_WORKLIST_PRIORITY_LABELS,
  type SpecialUploaderWorklistPriority,
} from "@/lib/claim-document-worklist";
import type { UserRole, CampaignRow, CampaignStatus, CampaignFileRow } from "@/types/database";

type CampaignWithJoins = CampaignRow & {
  department: { name: string } | null;
  brand: { name: string } | null;
  region: { name: string } | null;
  channel: { name: string } | null;
  promotion_category: { name: string; account_code: string } | null;
  action_approval: { name: string } | null;
  vendor: { name: string } | null;
  distributor: { name: string } | null;
  realizations: { id: string }[] | null;
};

interface Props {
  campaigns: CampaignWithJoins[];
  userRole: UserRole;
  departments: { id: string; name: string }[];
  brands: { id: string; name: string }[];
  regions: { id: string; name: string }[];
  channels: { id: string; name: string }[];
  categories: { id: string; name: string; type: string; account_code: string }[];
  actionApprovals: { id: string; name: string; brand_id: string | null; start_date: string; end_date: string; target_budget: number; master_budget: { promotion_category_id: string } | null }[];
  vendors: { id: string; name: string }[];
  distributors: { id: string; name: string }[];
  /** Depo aktif untuk isian Depo di form SKP baru. */
  depots: DepotListRow[];
  /** Depo yang dipilih tiap SKP; SKP tanpa depo tidak punya entri. */
  depotsByCampaignId?: DepotsByCampaign;
  /** Pilihan Aktivitas Klaim per kategori untuk form SKP; undefined = gagal dibaca. */
  claimActivityOptions?: ClaimActivityOptions;
  masterBudgets: { id: string; promotion_category_id: string; fiscal_year: number; quarter: number; total_amount: number }[];
  lockedRegionId?: string | null;
  /** Admin only: daftar sedang difilter `?distributor=none` (SKP tanpa distributor). */
  noDistributorOnly?: boolean;
  receiptedCampaignIds?: string[];
  /** Distributor only: SKP yang hanya boleh dilihat (Pusat induk → SKP anak perusahaan; SKP induk nasional). */
  readOnlyCampaignIds?: string[];
  /** Approved SKP only: required vs fulfilled claim-document checklist items. */
  checklistStatusByCampaignId?: Record<string, { required: number; fulfilled: number }>;
  /** claim_submitted SKP only: per-item finance verification progress. */
  claimVerificationProgressByCampaignId?: Record<
    string,
    { total: number; accepted: number; hasRevisionRequested: boolean }
  >;
  /**
   * Klaim turunan SKP nasional (Fase 2): nama SKP induk dan akun pemiliknya,
   * ditampilkan di bawah nama baris turunan.
   */
  childClaimInfoByCampaignId?: Record<
    string,
    { parentName: string | null; ownerName: string | null; viewOnly?: boolean }
  >;
  /**
   * Role internal saja (Fase 5): jumlah klaim turunan yang tidak dibatalkan
   * per SKP induk nasional, untuk lencana "Nasional · N klaim".
   */
  nationalClaimCountByCampaignId?: Record<string, number>;
  /**
   * Pengunggah khusus saja (Pengunggah Khusus Fase 7): label filter daftar
   * kerja ("Menunggu Surat Pengantar Klaim"); null = akun bukan pengunggah
   * khusus, filter tidak tampil.
   */
  worklistLabel?: string | null;
  /** Daftar sedang difilter `?menunggu=dokumen` (sudah diurutkan server). */
  worklistOnly?: boolean;
  /** Label lencana per prioritas; null = label daftar kerja pengunggah khusus. */
  worklistPriorityLabels?: Record<SpecialUploaderWorklistPriority, string> | null;
  /** Daftar kerja "Menunggu Pusat" (petugas Pusat, Alur Klaim via Pusat Fase 2). */
  worklistIsPusat?: boolean;
  /** SKP yang menunggu dokumen dari akun ini → prioritas (1 = paling mendesak). */
  worklistPriorityByCampaignId?: Record<string, SpecialUploaderWorklistPriority>;
  /** Akun yang login: tombol Edit untuk SKP buatannya atau rekan Sales satu region. */
  draftEditActor: DraftEditActor;
}

export function CampaignsClient({
  campaigns,
  userRole,
  departments,
  brands,
  regions,
  channels,
  categories,
  actionApprovals,
  vendors,
  distributors,
  depots,
  depotsByCampaignId = {},
  claimActivityOptions,
  masterBudgets,
  lockedRegionId,
  noDistributorOnly = false,
  receiptedCampaignIds = [],
  readOnlyCampaignIds = [],
  checklistStatusByCampaignId = {},
  claimVerificationProgressByCampaignId = {},
  childClaimInfoByCampaignId = {},
  nationalClaimCountByCampaignId = {},
  worklistLabel = null,
  worklistOnly = false,
  worklistPriorityLabels = null,
  worklistIsPusat = false,
  worklistPriorityByCampaignId = {},
  draftEditActor,
}: Props) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState<CampaignWithJoins | null>(null);
  const [editingCampaignFiles, setEditingCampaignFiles] = useState<CampaignFileRow[]>([]);
  const [editingCampaignDepots, setEditingCampaignDepots] = useState<DepotListRow[] | null>(null);
  const [onlyChecklistReady, setOnlyChecklistReady] = useState(false);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<CampaignStatus | "">("");
  const [depotFilter, setDepotFilter] = useState("");

  const [checklistCampaign, setChecklistCampaign] = useState<CampaignWithJoins | null>(null);
  const [checklistNotes, setChecklistNotes] = useState("");
  const [checklistLoading, setChecklistLoading] = useState(false);

  const [deleteCampaign, setDeleteCampaign] = useState<CampaignWithJoins | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const [localReceiptedIds, setLocalReceiptedIds] = useState<Set<string>>(
    new Set(receiptedCampaignIds)
  );

  const isDistributor = userRole === "distributor";
  const readOnlyIds = new Set(readOnlyCampaignIds);
  // SKP yang bisa dibuka distributor tanpa menekan "Diterima": yang hanya
  // boleh dilihat, serta klaim turunan SKP nasional (tanpa tanda terima).
  const receiptExemptIds = new Set([
    ...readOnlyCampaignIds,
    ...campaigns.filter((c) => c.parent_campaign_id).map((c) => c.id),
  ]);
  const worklistCount = Object.keys(worklistPriorityByCampaignId).length;
  // SKP boleh dibuka tanpa "Diterima" bila hanya-lihat / klaim turunan, atau
  // sedang menunggu dokumen dari akun ini — tanda terima tidak menghalangi
  // pengunggah khusus.
  function canOpen(campaignId: string): boolean {
    return (
      !isDistributor ||
      localReceiptedIds.has(campaignId) ||
      receiptExemptIds.has(campaignId) ||
      worklistPriorityByCampaignId[campaignId] !== undefined
    );
  }
  const isAdminOrSuperadmin = userRole === "admin" || userRole === "superadmin";
  const canSeeChecklistReadiness = ["admin", "superadmin", "finance", "manager"].includes(userRole);
  // Finance queue badge (Phase 5, verifikasi klaim finance) — narrower than
  // checklist readiness: only the roles that actually act on claim_submitted
  // items (per PRD, manager only monitors read-only at the detail page).
  const canSeeClaimVerificationProgress = ["finance", "admin", "superadmin"].includes(userRole);
  const masterData = { departments, brands, regions, channels, categories, actionApprovals, vendors, distributors, depots, claimActivityOptions, masterBudgets, lockedRegionId };

  function isChecklistReady(campaignId: string): boolean {
    const status = checklistStatusByCampaignId[campaignId];
    return !!status && status.required > 0 && status.fulfilled >= status.required;
  }

  const checklistFilteredCampaigns =
    canSeeChecklistReadiness && onlyChecklistReady
      ? campaigns.filter((c) => c.status === "approved" && isChecklistReady(c.id))
      : campaigns;
  // Filter Depo: pilihan dari seluruh daftar yang dimuat. Pilihan yang tidak
  // ada lagi (daftar berganti) diabaikan supaya tidak menyaring diam-diam.
  const depotOptions = campaignDepotFilterOptions(campaigns, depotsByCampaignId);
  const activeDepotId = depotOptions.some((o) => o.id === depotFilter) ? depotFilter : "";
  const depotFilteredCampaigns = filterCampaignsByDepot(
    checklistFilteredCampaigns,
    depotsByCampaignId,
    activeDepotId
  );
  // Filter status (masukan tim Sales): pilihan hanya status yang ada di
  // daftar, berurutan sesuai alur status, dengan jumlah SKP-nya.
  const statusCounts = new Map<CampaignStatus, number>();
  for (const c of depotFilteredCampaigns) {
    const s = c.status as CampaignStatus;
    statusCounts.set(s, (statusCounts.get(s) ?? 0) + 1);
  }
  const statusOptions = (Object.keys(statusConfig) as CampaignStatus[]).filter((s) =>
    statusCounts.has(s)
  );
  const statusFilteredCampaigns = statusFilter
    ? depotFilteredCampaigns.filter((c) => c.status === statusFilter)
    : depotFilteredCampaigns;
  const visibleCampaigns = filterBySearch(statusFilteredCampaigns, query, (c) => [
    c.skp_number,
    c.name,
    c.brand?.name,
    c.department?.name,
    c.region?.name,
    c.distributor?.name,
    c.vendor?.name,
    c.is_national ? "Nasional" : null,
    c.parent_campaign_id ? "Klaim Nasional" : null,
    childClaimInfoByCampaignId[c.id]?.parentName,
    childClaimInfoByCampaignId[c.id]?.ownerName,
    getStatusConfig(c.status, { isChildClaim: !!c.parent_campaign_id }).label,
  ]);

  function canAdminDelete(status: CampaignStatus): boolean {
    if (userRole === "superadmin") return true;
    return status === "draft" || status === "rejected";
  }

  async function openEdit(campaign: CampaignWithJoins) {
    // Fetch existing SKP files and depots *before* opening the modal (rather than
    // opening immediately and patching them in afterwards): the modal
    // is keyed by campaign id and seeds its internal state from props only
    // on mount, so an existingFiles update arriving after mount would be
    // silently ignored — the same class of bug as the initialData one.
    const result = await getCampaignEditDataAction(campaign.id);
    if (result.error) {
      toast.error(`Gagal memuat dokumen dan depo SKP yang sudah ada: ${result.error}`);
      return;
    }
    setEditingCampaign(campaign);
    setEditingCampaignFiles(result.files ?? []);
    setEditingCampaignDepots(result.depots ?? null);
    setModalOpen(true);
  }

  function handleModalClose(open: boolean) {
    setModalOpen(open);
    if (!open) {
      setEditingCampaign(null);
      setEditingCampaignFiles([]);
      setEditingCampaignDepots(null);
    }
  }

  async function handleDelete() {
    if (!deleteCampaign) return;
    setDeleteLoading(true);
    const result = await deleteCampaignAdminAction(deleteCampaign.id);
    setDeleteLoading(false);
    if (result.error) {
      toast.error(result.error);
    } else {
      toast.success("SKP berhasil dihapus");
      setDeleteCampaign(null);
    }
  }

  async function handleChecklist() {
    if (!checklistCampaign) return;
    setChecklistLoading(true);
    const result = await createDistributorReceiptAction(
      checklistCampaign.id,
      checklistNotes || null
    );
    setChecklistLoading(false);
    if (result.error) {
      toast.error(result.error);
    } else {
      toast.success("SKP berhasil di-checklist sebagai diterima");
      setLocalReceiptedIds((prev) => new Set([...prev, checklistCampaign.id]));
      setChecklistCampaign(null);
      setChecklistNotes("");
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">SKP</h1>
          <p className="text-slate-400 text-sm mt-0.5">
            {visibleCampaigns.length} SKP ditemukan
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap justify-end">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Cari no. SKP, nama, brand, status..."
            className="w-72"
          />
          <Select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as CampaignStatus | "")}
            className="w-52"
            aria-label="Filter status"
          >
            <option value="">Semua status</option>
            {statusFilter && !statusCounts.has(statusFilter) && (
              <option value={statusFilter}>{getStatusConfig(statusFilter).label} (0)</option>
            )}
            {statusOptions.map((s) => (
              <option key={s} value={s}>
                {getStatusConfig(s).label} ({statusCounts.get(s)})
              </option>
            ))}
          </Select>
          {depotOptions.length > 0 && (
            <Select
              value={activeDepotId}
              onChange={(e) => setDepotFilter(e.target.value)}
              className="w-52"
              aria-label="Filter depo"
            >
              <option value="">Tanpa filter depo</option>
              {depotOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
          {canSeeChecklistReadiness && (
            <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={onlyChecklistReady}
                onChange={(e) => setOnlyChecklistReady(e.target.checked)}
                className="accent-emerald-500"
              />
              Checklist Siap
            </label>
          )}
          {worklistLabel && (
            <Button
              asChild
              size="sm"
              variant={worklistOnly ? "secondary" : "outline"}
              title="SKP yang menunggu dokumen dari Anda: revisi diminta, lalu klaim yang sudah diajukan, lalu sisanya"
            >
              <Link href={worklistOnly ? "/campaigns" : "/campaigns?menunggu=dokumen"}>
                {worklistOnly ? <X className="h-4 w-4" /> : <FileClock className="h-4 w-4" />}
                {worklistOnly ? "Semua SKP" : `${worklistLabel} (${worklistCount})`}
              </Link>
            </Button>
          )}
          {isAdminOrSuperadmin && (
            <Button
              asChild
              size="sm"
              variant={noDistributorOnly ? "secondary" : "outline"}
              title="SKP Sales/Trade Marketing berstatus Disetujui s.d. Selesai yang belum punya distributor"
            >
              <Link href={noDistributorOnly ? "/campaigns" : "/campaigns?distributor=none"}>
                {noDistributorOnly ? <X className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
                {noDistributorOnly ? "Semua SKP" : "SKP tanpa distributor"}
              </Link>
            </Button>
          )}
          {["user", "manager", "finance", "admin", "superadmin"].includes(userRole) && (
            <Button size="sm" onClick={() => { setEditingCampaign(null); setModalOpen(true); }}>
              <Plus className="h-4 w-4" />
              SKP Baru
            </Button>
          )}
        </div>
      </div>

      {noDistributorOnly && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
          <span>
            Menampilkan {campaigns.length} SKP Sales / Trade Marketing berstatus Disetujui s.d.
            Selesai yang belum punya distributor. SKP ini tidak terlihat oleh distributor mana pun
            sampai kolom Distributor diisi.
          </span>
        </div>
      )}

      {worklistOnly && (
        <div className="flex items-start gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-sm text-sky-200">
          <FileClock className="mt-0.5 h-4 w-4 flex-shrink-0" />
          <span>
            {worklistIsPusat
              ? `${worklistLabel}: ${campaigns.length} SKP. Urutan: revisi diminta Finance, lalu klaim yang dikirim cabang dan menunggu Anda, lalu klaim yang sudah di Finance tetapi dokumennya belum ada.`
              : `${worklistLabel}: ${campaigns.length} SKP. Urutan: revisi diminta, lalu klaim yang sudah diajukan, lalu SKP Disetujui / Berjalan. SKP hilang dari daftar ini setelah dokumennya diunggah.`}
          </span>
        </div>
      )}

      <div
        className="rounded-xl border border-white/8 bg-white/2 overflow-x-auto"
        style={{ transform: "scaleY(-1)" }}
      >
        <div style={{ transform: "scaleY(-1)" }}>
        <Table>
          <TableHeader>
            <TableRow className="border-white/8 hover:bg-transparent">
              <TableHead>No. SKP</TableHead>
              <TableHead>Nama SKP</TableHead>
              <TableHead>Brand</TableHead>
              <TableHead>Departemen</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Budget</TableHead>
              <TableHead className="min-w-[120px]">Serapan</TableHead>
              <TableHead>Invoice</TableHead>
              <TableHead>Diajukan</TableHead>
              {isDistributor && <TableHead>Status Penerimaan</TableHead>}
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleCampaigns.length > 0 ? (
              visibleCampaigns.map((campaign) => {
                const statusCfg = getStatusConfig(campaign.status, {
                  isChildClaim: !!campaign.parent_campaign_id,
                });
                const checklistStatus = checklistStatusByCampaignId[campaign.id];
                const verificationProgress = claimVerificationProgressByCampaignId[campaign.id];
                const depotNames = joinDepotNames(
                  (depotsByCampaignId[campaign.id] ?? []).map((d) => d.name)
                );
                const distributorShown =
                  !!campaign.parent_campaign_id ||
                  (worklistOnly && !!worklistPriorityByCampaignId[campaign.id]);
                return (
                  <TableRow key={campaign.id} className="border-white/8">
                    <TableCell className="text-slate-400 text-xs font-mono">
                      {campaign.skp_number ?? "—"}
                    </TableCell>
                    <TableCell className="font-medium text-slate-100">
                      <div className="flex items-center gap-2 flex-wrap">
                        {!canOpen(campaign.id) ? (
                          campaign.name
                        ) : (
                          <Link
                            href={`/campaigns/${campaign.id}`}
                            className="hover:text-emerald-400 transition-colors"
                          >
                            {campaign.name}
                          </Link>
                        )}
                        {campaign.is_national && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-xs font-medium text-violet-300">
                            <Globe className="h-3 w-3" />
                            {isDistributor
                              ? "Nasional"
                              : `Nasional · ${nationalClaimCountByCampaignId[campaign.id] ?? 0} klaim`}
                          </span>
                        )}
                        {campaign.parent_campaign_id && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-xs font-medium text-violet-300">
                            <Globe className="h-3 w-3" />
                            Klaim Nasional
                          </span>
                        )}
                        {childClaimInfoByCampaignId[campaign.id]?.viewOnly && (
                          // Akun pusat memantau klaim akun lain (Fase 4).
                          <span
                            className="inline-flex items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-xs font-medium text-sky-300"
                            title={`Hanya lihat — klaim milik ${
                              childClaimInfoByCampaignId[campaign.id]?.ownerName ?? "akun lain"
                            }`}
                          >
                            Hanya lihat
                          </span>
                        )}
                      </div>
                      {worklistOnly && worklistPriorityByCampaignId[campaign.id] && (
                        // Daftar kerja: alasan menunggu, perusahaan, dan region.
                        <p className="mt-0.5 flex items-center gap-2 flex-wrap text-xs font-normal text-slate-400">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 font-medium ${
                              worklistPriorityByCampaignId[campaign.id] === 1
                                ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                                : worklistPriorityByCampaignId[campaign.id] === 2
                                ? "border-sky-500/30 bg-sky-500/10 text-sky-300"
                                : "border-slate-600 bg-slate-700/40 text-slate-400"
                            }`}
                          >
                            {
                              (worklistPriorityLabels ?? SPECIAL_UPLOADER_WORKLIST_PRIORITY_LABELS)[
                                worklistPriorityByCampaignId[campaign.id]
                              ]
                            }
                          </span>
                          {[campaign.distributor?.name, campaign.region?.name]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      )}
                      {campaign.parent_campaign_id && (
                        // Klaim turunan: SKP induk, perusahaan, dan akun pemiliknya.
                        <p className="mt-0.5 text-xs font-normal text-slate-500">
                          {[
                            childClaimInfoByCampaignId[campaign.id]?.parentName
                              ? `Induk: ${childClaimInfoByCampaignId[campaign.id]!.parentName}`
                              : null,
                            campaign.distributor?.name,
                            childClaimInfoByCampaignId[campaign.id]?.ownerName
                              ? `Pemilik: ${childClaimInfoByCampaignId[campaign.id]!.ownerName}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      )}
                      {depotNames && (
                        // Tabel tidak punya kolom distributor: namanya ditulis
                        // di sini bila belum tampil di baris atas.
                        <div className="mt-0.5 text-xs font-normal text-slate-500">
                          {!distributorShown && campaign.distributor && (
                            <p>{campaign.distributor.name}</p>
                          )}
                          <p>{depotNames}</p>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-slate-400">
                      {campaign.brand?.name ?? "—"}
                    </TableCell>
                    <TableCell className="text-slate-400">
                      {campaign.department?.name ?? "—"}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusCfg.className}`}
                        >
                          {statusCfg.label}
                        </span>
                        {canSeeChecklistReadiness &&
                          campaign.status === "approved" &&
                          checklistStatus &&
                          checklistStatus.required > 0 &&
                          (checklistStatus.fulfilled >= checklistStatus.required ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-400">
                              <CheckCircle2 className="h-3 w-3" />
                              Checklist Siap
                            </span>
                          ) : (
                            <span className="text-xs text-slate-500">
                              {checklistStatus.fulfilled}/{checklistStatus.required} dokumen
                            </span>
                          ))}
                        {canSeeClaimVerificationProgress &&
                          campaign.status === "claim_submitted" &&
                          verificationProgress &&
                          verificationProgress.total > 0 &&
                          (verificationProgress.hasRevisionRequested ? (
                            <span className="text-xs text-amber-400">
                              Menunggu revisi distributor
                            </span>
                          ) : verificationProgress.accepted >= verificationProgress.total ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-400">
                              <CheckCircle2 className="h-3 w-3" />
                              Siap Approve
                            </span>
                          ) : (
                            <span className="text-xs text-slate-500">
                              {verificationProgress.accepted}/{verificationProgress.total} item ✓
                            </span>
                          ))}
                      </div>
                    </TableCell>
                    <TableCell className="text-slate-300 text-sm">
                      {formatIDR(campaign.requested_budget)}
                    </TableCell>
                    <TableCell>
                      {campaign.requested_budget > 0 && campaign.actual_spent > 0 ? (
                        <BudgetProgress
                          actualSpent={campaign.actual_spent}
                          requestedBudget={campaign.requested_budget}
                          showLabel
                          className="w-28"
                        />
                      ) : (
                        <span className="text-xs text-slate-600">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-slate-400 text-xs">
                      {(campaign.realizations?.length ?? 0) > 0
                        ? `${campaign.realizations!.length} invoice`
                        : <span className="text-slate-600">—</span>}
                    </TableCell>
                    <TableCell className="text-slate-500 text-xs">
                      {campaign.submitted_at
                        ? formatDate(campaign.submitted_at)
                        : "—"}
                    </TableCell>
                    {isDistributor && (
                      <TableCell>
                        {campaign.is_national || campaign.parent_campaign_id ? (
                          // SKP Nasional dan klaim turunannya tidak memakai tanda terima.
                          <span
                            className="text-xs text-slate-500"
                            title="SKP Nasional dan klaimnya tidak memakai tanda terima"
                          >
                            Tidak berlaku
                          </span>
                        ) : readOnlyIds.has(campaign.id) ? (
                          <span
                            className="inline-flex items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-xs font-medium text-sky-300"
                            title="Hanya lihat — SKP anak perusahaan"
                          >
                            Hanya lihat
                          </span>
                        ) : localReceiptedIds.has(campaign.id) ? (
                          <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-400">
                            Sudah Diterima
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full border border-slate-600 bg-slate-700/40 px-2.5 py-0.5 text-xs font-medium text-slate-400">
                            Belum Diterima
                          </span>
                        )}
                      </TableCell>
                    )}
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        {isDistributor &&
                          !localReceiptedIds.has(campaign.id) &&
                          !receiptExemptIds.has(campaign.id) && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-xs gap-1"
                            onClick={() => {
                              setChecklistCampaign(campaign);
                              setChecklistNotes("");
                            }}
                          >
                            <CheckSquare className="h-3 w-3" />
                            Diterima
                          </Button>
                        )}
                        {isAdminOrSuperadmin && canAdminDelete(campaign.status as CampaignStatus) && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 w-7 p-0 border-red-500/30 text-red-400 hover:bg-red-500/10 hover:text-red-300"
                            title="Hapus SKP"
                            onClick={() => setDeleteCampaign(campaign)}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        )}
                        {canEditCampaignDraft(
                          {
                            status: campaign.status,
                            created_by: campaign.created_by,
                            region_id: campaign.region_id ?? null,
                          },
                          draftEditActor
                        ) && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 w-7 p-0"
                            onClick={() => openEdit(campaign)}
                          >
                            <Pencil className="h-3 w-3" />
                          </Button>
                        )}
                        {["approved", "ongoing", "pusat_review", "claim_submitted", "claim_verified", "ready_to_pay", "paid", "completed"].includes(campaign.status) &&
                          canOpen(campaign.id) && (
                          <Button
                            asChild
                            variant="outline"
                            size="sm"
                            className="h-7 w-7 p-0"
                            title="Download PDF SKP"
                          >
                            <a href={`/api/skp-pdf/${campaign.id}`} download>
                              <Download className="h-3 w-3" />
                            </a>
                          </Button>
                        )}
                        {canOpen(campaign.id) && (
                          <Button asChild variant="outline" size="sm" className="h-7 w-7 p-0">
                            <Link href={`/campaigns/${campaign.id}`}>
                              <ExternalLink className="h-3 w-3" />
                            </Link>
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            ) : (
              <TableRow>
                <TableCell
                  colSpan={isDistributor ? 11 : 10}
                  className="text-center py-16 text-slate-500"
                >
                  {query.trim()
                    ? `Tidak ada SKP yang cocok dengan "${query.trim()}".`
                    : worklistOnly
                    ? worklistIsPusat
                      ? "Tidak ada klaim yang menunggu Pusat."
                      : "Tidak ada SKP yang menunggu dokumen dari Anda."
                    : activeDepotId
                    ? "Tidak ada SKP untuk depo ini dengan filter yang dipilih."
                    : onlyChecklistReady
                    ? "Tidak ada SKP approved dengan checklist yang sudah lengkap."
                    : 'Belum ada SKP. Klik "SKP Baru" untuk memulai.'}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        </div>
      </div>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={!!deleteCampaign}
        onOpenChange={(open) => { if (!open) setDeleteCampaign(null); }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Hapus SKP</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-sm text-slate-400">
              Anda akan menghapus SKP:
            </p>
            <p className="font-medium text-slate-100">
              {deleteCampaign?.skp_number
                ? `${deleteCampaign.skp_number} — ${deleteCampaign.name}`
                : deleteCampaign?.name}
            </p>
            <p className="text-sm text-red-400">
              Tindakan ini tidak dapat dibatalkan. Semua data terkait (file, riwayat approval, realisasi) akan ikut terhapus.
            </p>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteCampaign(null)}
              disabled={deleteLoading}
            >
              Batal
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={deleteLoading}
            >
              {deleteLoading ? "Menghapus..." : "Hapus"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Checklist Diterima Modal */}
      <Dialog
        open={!!checklistCampaign}
        onOpenChange={(open) => {
          if (!open) { setChecklistCampaign(null); setChecklistNotes(""); }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Konfirmasi Penerimaan SKP</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-sm text-slate-400">
              SKP: <span className="font-medium text-slate-200">{checklistCampaign?.name}</span>
            </p>
            <Textarea
              placeholder="SKP sudah diterima dengan baik"
              value={checklistNotes}
              onChange={(e) => setChecklistNotes(e.target.value)}
              rows={3}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => { setChecklistCampaign(null); setChecklistNotes(""); }}
              disabled={checklistLoading}
            >
              Batal
            </Button>
            <Button onClick={handleChecklist} disabled={checklistLoading}>
              {checklistLoading ? "Menyimpan..." : "Konfirmasi"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CampaignFormModal
        // Force a fresh mount per campaign being edited (and for the blank
        // "new SKP" state) — CampaignFormModal seeds its formData from
        // initialData via useState, which only runs once per mount and
        // otherwise ignores subsequent initialData changes while the
        // component stays mounted across dialog opens.
        key={editingCampaign?.id ?? "new"}
        open={modalOpen}
        onOpenChange={handleModalClose}
        initialData={editingCampaign ? {
          id: editingCampaign.id,
          name: editingCampaign.name,
          department_id: editingCampaign.department_id,
          brand_id: editingCampaign.brand_id,
          region_id: editingCampaign.region_id,
          channel_id: editingCampaign.channel_id ?? "",
          promotion_category_id: editingCampaign.promotion_category_id ?? "",
          claim_activity_id: editingCampaign.claim_activity_id ?? "",
          action_approval_id: editingCampaign.action_approval_id ?? "",
          vendor_id: editingCampaign.vendor_id ?? "",
          distributor_id: editingCampaign.distributor_id ?? "",
          store_id: editingCampaign.store_id ?? "",
          objective: editingCampaign.objective ?? "",
          mechanism: editingCampaign.mechanism ?? "",
          avg_sales_3months: editingCampaign.avg_sales_3months
            ? String(editingCampaign.avg_sales_3months)
            : "",
          requested_budget: editingCampaign.requested_budget?.toString() ?? "0",
          sales_projection: editingCampaign.sales_projection?.toString() ?? "0",
          start_date: editingCampaign.start_date ?? "",
          end_date: editingCampaign.end_date ?? "",
          is_national: !!editingCampaign.is_national,
          claim_deadline: editingCampaign.claim_deadline ?? "",
        } : undefined}
        existingFiles={editingCampaign ? editingCampaignFiles : []}
        attachedDepots={editingCampaignDepots}
        canMarkNational={isAdminOrSuperadmin}
        {...masterData}
      />
    </div>
  );
}
