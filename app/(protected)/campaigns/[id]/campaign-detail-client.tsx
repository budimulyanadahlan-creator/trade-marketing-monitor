"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  ChevronLeft,
  Pencil,
  FileText,
  ExternalLink,
  Loader2,
  CheckCircle2,
  Check,
  XCircle,
  Clock,
  Send,
  Plus,
  Trash2,
  Receipt,
  BadgeCheck,
  CircleCheckBig,
  PackageCheck,
  Download,
  Upload,
  TriangleAlert,
  Eye,
  Lock,
  ArrowLeftRight,
  Globe,
  CalendarClock,
  LockOpen,
  Undo2,
} from "lucide-react";
import { Select } from "@/components/ui/select";
import { transferClaimHolderAction } from "@/app/actions/claim-holder";
import {
  cancelChildClaimAction,
  closeNationalAction,
  createChildClaimAction,
  makeNationalAction,
  reopenNationalAction,
  setClaimDeadlineAction,
  transferChildOwnerAction,
  unmakeNationalAction,
} from "@/app/actions/national-skp";
import { toast } from "sonner";
import { formatDate, formatIDR } from "@/lib/utils";
import {
  claimApprovalReady,
  claimItemHoldsApproval,
  optionalDocumentReminder,
  type ApprovalItem,
} from "@/lib/claim-approval";
import { claimFileVersionTag } from "@/lib/claim-document-files";
import { UPLOAD_MAX_LABEL, UPLOAD_MAX_SIZE } from "@/lib/upload-limits";
import { getStatusConfig } from "@/lib/campaign-status";
import {
  isClaimHolderLocked,
  type DistributorCampaignAccess,
} from "@/lib/distributor-campaign-guard";
import { specialDocumentWindowError } from "@/lib/claim-document-uploaders";
import {
  CLAIM_FLOW_MESSAGES,
  CLAIM_INVOICE_ITEM_LABEL,
  PUSAT_RETURN_NOTE_MAX_LENGTH,
  SEND_TO_PUSAT_STATUSES,
  SUBMIT_DIRECT_STATUSES,
  claimInvoiceError,
  claimInvoiceOverBudget,
  claimInvoiceOwner,
  isPusatRouteClaim,
  missingRequiredDocuments,
  pusatCompletionOpen,
  pusatDocumentsMissingMessage,
  todayInJakarta,
  type ClaimInvoiceOwner,
} from "@/lib/claim-flow-route";
import {
  forwardToFinanceAction,
  pullBackToPusatAction,
  returnToCabangAction,
  sendToPusatAction,
  submitClaimDirectAction,
  updateClaimInvoiceAction,
  withdrawFromPusatAction,
} from "@/app/actions/claim-flow";
import { BudgetProgress } from "@/components/budget-progress";
import {
  addRealizationAction,
  deleteRealizationAction,
  cancelKlaimAction,
  approveClaimAction,
  markReadyToPayAction,
  markAsPaidAction,
  markAsCompletedAction,
  updateClaimAmountAction,
} from "@/app/actions/realizations";
import { upsertClaimChecklistAction } from "@/app/actions/claim-checklist";
import {
  acceptClaimItemAction,
  requestClaimItemRevisionAction,
} from "@/app/actions/claim-verification";
import {
  changeCampaignClaimActivityAction,
  changeCampaignDepotsAction,
} from "@/app/actions/campaigns";
import {
  campaignDepotLabel,
  depotOptionsForCampaign,
  type DepotListRow,
} from "@/lib/distributor-depots";
import { formatAuditTimestamp } from "@/lib/posm";
import { DepotCheckboxList } from "../depot-checkbox-list";
import { CampaignFormModal } from "../campaign-form-modal";
import {
  claimActivityChangeBlocker,
  claimActivityChangeSummary,
  type ClaimActivityOption,
  type ClaimActivityOptions,
} from "@/lib/claim-activities";
import type {
  CampaignRow,
  CampaignClaimActivityChangeRow,
  CampaignDepotChangeRow,
  CampaignFileRow,
  ApprovalHistoryRow,
  RealizationRow,
  DistributorReceiptRow,
  ClaimEventRow,
  UserRole,
  CampaignStatus,
} from "@/types/database";
import type {
  AABudgetInfo,
  ClaimDocument,
  OtherClaimDocument,
  ClaimInvoiceDraftInfo,
  ClaimInvoiceInfo,
  ClaimItemVerificationInfo,
  MyChildClaimInfo,
  NationalChildClaimRow,
  NationalClaimDeadlineInfo,
  NationalParentInfo,
  OpenChildClaimInfo,
  PusatStageInfo,
} from "./page";
import type { NationalBudgetSummary } from "@/lib/national-skp";

type RealizationWithCreator = RealizationRow & {
  creator: { full_name: string } | null;
};

type DistributorReceiptWithReceiver = DistributorReceiptRow & {
  receiver: { full_name: string } | null;
};

type CampaignWithJoins = CampaignRow & {
  department: { name: string } | null;
  brand: { name: string } | null;
  region: { name: string } | null;
  channel: { name: string } | null;
  promotion_category: { name: string; account_code: string } | null;
  claim_activity?: { name: string } | null;
  action_approval: { name: string } | null;
  vendor: { name: string } | null;
  distributor: { name: string; parent_distributor_id?: string | null } | null;
  /** Pemegang klaim = `claim_submitted_by` (Fase 9). */
  claim_holder?: { full_name: string } | null;
};

type ApprovalHistoryWithActor = ApprovalHistoryRow & {
  actor: { full_name: string } | null;
};

type ClaimEventWithActor = ClaimEventRow & {
  actor: { full_name: string } | null;
  /** Pemegang lama/baru untuk 'holder_transferred' (Fase 10). */
  from_user?: { full_name: string } | null;
  to_user?: { full_name: string } | null;
};

type DepotChangeWithActor = CampaignDepotChangeRow & {
  actor: { full_name: string } | null;
};

type ClaimActivityChangeWithActor = CampaignClaimActivityChangeRow & {
  actor: { full_name: string } | null;
};

/** Akun distributor yang boleh dipilih sebagai pemegang klaim baru (Fase 10). */
export type ClaimHolderOption = { id: string; full_name: string };

/**
 * Kandidat pemilik baru klaim turunan (SKP Nasional Fase 8). `hasOpenClaim` =
 * akun itu masih punya klaim lain yang belum diajukan atas induk yang sama,
 * sehingga tidak bisa dipilih.
 */
export type ChildOwnerOption = { id: string; full_name: string; hasOpenClaim: boolean };

interface Props {
  campaign: CampaignWithJoins;
  /** Depo SKP; null = gagal dibaca. */
  attachedDepots: DepotListRow[] | null;
  /**
   * Depo aktif milik distributor + region SKP untuk "Ubah Depo"; hanya terisi
   * untuk admin/superadmin pada SKP yang punya distributor.
   */
  correctionDepots: DepotListRow[] | null;
  /** Catatan "Ubah Depo", terbaru di atas. */
  depotChanges: DepotChangeWithActor[];
  /**
   * Pilihan aktivitas kategori SKP ini untuk "Ubah Aktivitas"; hanya terisi
   * untuk admin/superadmin selama klaim belum sampai Finance.
   */
  claimActivityChangeOptions?: ClaimActivityOption[] | null;
  /** Catatan "Ubah Aktivitas", terbaru di atas. */
  claimActivityChanges?: ClaimActivityChangeWithActor[];
  files: CampaignFileRow[];
  approvalHistory: ApprovalHistoryWithActor[];
  realizations: RealizationWithCreator[];
  distributorReceipts: DistributorReceiptWithReceiver[];
  claimDocuments: ClaimDocument[];
  /** File klaim di luar daftar dokumen SKP ini. */
  otherClaimDocuments?: OtherClaimDocument[];
  /** SKP wajib beraktivitas klaim tetapi masih kosong: klaim belum bisa dikirim. */
  claimActivityMissing?: boolean;
  /** SKP Dibayar: dokumen wajib siklus klaim berikutnya yang belum ada filenya. */
  nextCycleMissingDocs?: string[] | null;
  /** SKP Dibayar: dokumen opsional siklus berikutnya yang belum ada filenya. */
  nextCycleOptionalDocs?: string[] | null;
  claimAmountVerification: ClaimItemVerificationInfo | null;
  claimEvents: ClaimEventWithActor[];
  /**
   * Kandidat pemegang klaim baru — hanya terisi untuk admin/superadmin saat
   * SKP berstatus Klaim Diajukan (Fase 10).
   */
  claimHolderCandidates: ClaimHolderOption[];
  /**
   * Kandidat pemilik baru klaim turunan — hanya terisi untuk admin/superadmin
   * pada klaim turunan (SKP Nasional Fase 8).
   */
  childOwnerCandidates: ChildOwnerOption[];
  aaBudgetInfo: AABudgetInfo | null;
  isEditable: boolean;
  userRole: UserRole;
  userId: string;
  /**
   * Hak akses distributor atas SKP ini (Multi-User Distributor, Fase 3):
   * "act" = boleh bertindak, "view" = hanya lihat (Pusat perusahaan induk
   * melihat SKP anak perusahaan). Selalu "act" untuk role lain.
   */
  distributorAccess: DistributorCampaignAccess;
  /**
   * Tahap Pusat pada SKP ini (Alur Klaim via Pusat, lib/claim-flow-route.ts).
   * `applies` = perusahaan SKP punya petugas Pusat efektif (jalur Pusat);
   * `isOfficer` = akun yang login termasuk petugas itu.
   */
  pusatStage: PusatStageInfo;
  /**
   * Invoice siklus klaim berjalan (Fase 3) — ditulis petugas Pusat saat
   * meneruskan klaim. null = klaim tanpa invoice (nominal ketikan cabang).
   */
  claimInvoice: ClaimInvoiceInfo | null;
  /**
   * Isian awal formulir invoice (Fase 8) — hanya terisi untuk akun yang akan
   * mengisi invoice SKP ini pada status sekarang.
   */
  claimInvoiceDraft: ClaimInvoiceDraftInfo | null;
  /** Klaim turunan (SKP Nasional Fase 2): SKP induknya; null untuk SKP lain. */
  nationalParent: NationalParentInfo | null;
  /** Lampiran surat SKP induk, ditampilkan di klaim turunan. */
  nationalParentFiles: CampaignFileRow[];
  /** Nama akun pemilik klaim turunan. */
  claimOwnerName: string | null;
  /** Induk dibuka distributor: klaim turunannya sendiri yang belum diajukan. */
  myOpenChildClaim: OpenChildClaimInfo | null;
  /** Induk dibuka distributor: semua klaim turunan milik akun itu (Fase 3). */
  myChildClaims: MyChildClaimInfo[];
  /** Induk dibuka role internal: semua klaim turunannya (Fase 5). */
  nationalChildClaims: NationalChildClaimRow[];
  /**
   * Ringkasan budget SKP induk (Fase 5): terisi di induk untuk role internal,
   * dan di klaim turunan yang sudah diajukan untuk Finance/admin. Selalu null
   * untuk distributor.
   */
  nationalBudget: NationalBudgetSummary | null;
  /** Peringatan kelebihan klaim hanya untuk admin, superadmin, dan Finance. */
  canSeeOverClaimWarning: boolean;
  /**
   * Batas klaim (Fase 7): milik SKP induk ini, atau milik induknya bila ini
   * klaim turunan. Pengingat saja; `passed` dihitung di server (tanggal WIB).
   */
  nationalClaimDeadline: NationalClaimDeadlineInfo | null;
  /** Klaim turunan ini diajukan setelah batas klaim induknya. */
  claimSubmittedLate: boolean;
  departments: { id: string; name: string }[];
  brands: { id: string; name: string }[];
  regions: { id: string; name: string }[];
  channels: { id: string; name: string }[];
  categories: { id: string; name: string; type: string; account_code: string }[];
  actionApprovals: {
    id: string;
    name: string;
    brand_id: string | null;
    start_date: string;
    end_date: string;
    target_budget: number;
    master_budget: { promotion_category_id: string } | null;
  }[];
  vendors: { id: string; name: string }[];
  distributors: { id: string; name: string }[];
  depots: DepotListRow[];
  masterBudgets: { id: string; promotion_category_id: string; fiscal_year: number; quarter: number; total_amount: number }[];
  /** Pilihan Aktivitas Klaim per kategori untuk form edit; undefined = tidak diketahui. */
  claimActivityOptions?: ClaimActivityOptions;
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex gap-4 py-3 border-b border-white/6 last:border-0">
      <dt className="w-44 flex-shrink-0 text-sm text-slate-500">{label}</dt>
      <dd className="text-sm text-slate-200 flex-1">{value ?? "—"}</dd>
    </div>
  );
}

function SignedFileLink({ fileId, fileName }: { fileId: string; fileName: string }) {
  const [loading, setLoading] = useState(false);

  async function open() {
    setLoading(true);
    try {
      const res = await fetch(`/api/upload?file_id=${fileId}`);
      if (!res.ok) {
        toast.error("Gagal mendapatkan link file");
        return;
      }
      const { url } = await res.json();
      window.open(url, "_blank");
    } finally {
      setLoading(false);
    }
  }

  return (
    <button
      onClick={open}
      disabled={loading}
      className="flex items-center gap-2 text-sm text-emerald-400 hover:text-emerald-300 transition-colors"
    >
      {loading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <FileText className="h-3.5 w-3.5" />
      )}
      {fileName}
      <ExternalLink className="h-3 w-3 opacity-60" />
    </button>
  );
}

const actionIconMap: Record<string, React.ReactNode> = {
  submitted: <Send className="h-3.5 w-3.5 text-blue-400" />,
  approved_l1: <CheckCircle2 className="h-3.5 w-3.5 text-cyan-400" />,
  approved_l2: <CheckCircle2 className="h-3.5 w-3.5 text-cyan-400" />,
  approved_l3: <CheckCircle2 className="h-3.5 w-3.5 text-cyan-400" />,
  approved_l4: <CheckCircle2 className="h-3.5 w-3.5 text-cyan-400" />,
  approved: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />,
  rejected: <XCircle className="h-3.5 w-3.5 text-rose-400" />,
};

const actionLabelMap: Record<string, string> = {
  submitted: "Diajukan",
  approved_l1: "Disetujui (L1)",
  approved_l2: "Disetujui (L2)",
  approved_l3: "Disetujui (L3)",
  approved_l4: "Disetujui (L4)",
  approved: "Disetujui (Final)",
  rejected: "Ditolak",
};

// ============================================================
// Add Realization Dialog
// ============================================================

function AddRealizationDialog({
  campaignId,
  requestedBudget,
  currentActualSpent,
  unfulfilledClaimDocs,
  open,
  onOpenChange,
}: {
  campaignId: string;
  requestedBudget: number;
  currentActualSpent: number;
  unfulfilledClaimDocs: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [amount, setAmount] = useState("");
  const [realizationDate, setRealizationDate] = useState(
    new Date().toISOString().slice(0, 10)
  );
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsedAmount = Number(amount.replace(/\D/g, ""));
    if (!parsedAmount || parsedAmount <= 0) {
      toast.error("Masukkan nominal realisasi yang valid");
      return;
    }

    startTransition(async () => {
      const result = await addRealizationAction({
        campaignId,
        invoiceNumber,
        amount: parsedAmount,
        realizationDate,
      });

      if (result.error) {
        toast.error(result.error);
        return;
      }

      const percent = result.percentSpent ?? 0;
      if (percent >= 100) {
        toast.error("Anggaran SKP telah habis (≥100%)", {
          description: `Total realisasi: ${formatIDR(result.newActualSpent ?? 0)}`,
        });
      } else if (percent >= 80) {
        toast.warning("Anggaran SKP mendekati batas (≥80%)", {
          description: `Total realisasi: ${formatIDR(result.newActualSpent ?? 0)}`,
        });
      } else {
        toast.success("Realisasi berhasil dicatat");
      }

      setInvoiceNumber("");
      setAmount("");
      setRealizationDate(new Date().toISOString().slice(0, 10));
      onOpenChange(false);
    });
  }

  const parsedAmount = Number(amount.replace(/\D/g, "") || "0");
  const projectedSpent = currentActualSpent + parsedAmount;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Tambah Realisasi</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          {unfulfilledClaimDocs.length > 0 && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4">
              <div className="flex items-start gap-2">
                <TriangleAlert className="h-4 w-4 text-amber-400 mt-0.5 flex-shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-amber-400">
                    Dokumen klaim belum lengkap
                  </p>
                  <ul className="mt-1.5 space-y-0.5">
                    {unfulfilledClaimDocs.map((name) => (
                      <li key={name} className="text-xs text-amber-300/80">
                        • {name}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="invoice">No. Invoice</Label>
            <Input
              id="invoice"
              placeholder="INV-2024-001"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="amount">Nominal (IDR)</Label>
            <Input
              id="amount"
              placeholder="contoh: 5000000"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, ""))}
              required
            />
            {amount && (
              <p className="text-xs text-slate-400">{formatIDR(parsedAmount)}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="date">Tanggal Realisasi</Label>
            <Input
              id="date"
              type="date"
              value={realizationDate}
              onChange={(e) => setRealizationDate(e.target.value)}
              max={new Date().toISOString().split("T")[0]}
              required
            />
          </div>

          {requestedBudget > 0 && parsedAmount > 0 && (
            <div className="space-y-1.5 p-3 rounded-lg border border-white/8 bg-white/2">
              <p className="text-xs text-slate-500">Proyeksi setelah pencatatan</p>
              <BudgetProgress
                actualSpent={projectedSpent}
                requestedBudget={requestedBudget}
                showLabel
              />
              <p className="text-xs text-slate-500">
                Budget: {formatIDR(requestedBudget)} · Realisasi saat ini:{" "}
                {formatIDR(currentActualSpent)}
              </p>
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Batal
            </Button>
            <Button
              type="submit"
              disabled={isPending || !invoiceNumber || !amount}
            >
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Simpan
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Claim Checklist Section
// ============================================================

// "claim_submitted" is intentionally excluded — once a claim is submitted,
// checklist/upload changes are locked until it's cancelled (Phase 3) or paid.
// Mirrors CHECKLIST_EDITABLE_STATUSES in app/actions/claim-checklist.ts.
const CHECKLIST_EDITABLE_STATUSES: CampaignStatus[] = ["approved", "ongoing"];

const CLAIM_DOCUMENT_ACCEPT = "application/pdf,image/jpeg,image/jpg,image/png";

function ClaimFileRow({
  file,
  canDelete,
  onDeleted,
  versionTag = null,
}: {
  file: ClaimDocument["files"][number];
  canDelete: boolean;
  onDeleted: () => void;
  // Phase 3 (Loop Revisi): re-uploads never delete the old file, so once an
  // item has more than one file, tell latest from stale at a glance.
  versionTag?: "terbaru" | "usang" | null;
}) {
  const [opening, setOpening] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function open() {
    setOpening(true);
    try {
      const res = await fetch(`/api/upload?file_id=${file.id}`);
      if (!res.ok) {
        toast.error("Gagal mendapatkan link file");
        return;
      }
      const { url } = await res.json();
      window.open(url, "_blank");
    } finally {
      setOpening(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      const res = await fetch("/api/upload", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileId: file.id }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error ?? "Gagal menghapus file");
        return;
      }
      toast.success("Dokumen dihapus");
      onDeleted();
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="flex items-center gap-1.5">
      <button
        onClick={open}
        disabled={opening}
        className={`flex items-center gap-1.5 text-xs transition-colors ${
          versionTag === "usang"
            ? "text-slate-500 hover:text-slate-400"
            : "text-emerald-400 hover:text-emerald-300"
        }`}
      >
        {opening ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <FileText className="h-3 w-3" />
        )}
        {file.fileName}
      </button>
      {/* Fase 8: banyak akun satu perusahaan bisa mengupload ke SKP yang
          sama — tampilkan siapa pengunggahnya. */}
      <span className="text-[11px] text-slate-500 whitespace-nowrap">
        oleh {file.uploaderName ?? "—"}
      </span>
      {versionTag && (
        <span
          className={`text-[10px] rounded-full px-1.5 py-0.5 border whitespace-nowrap ${
            versionTag === "terbaru"
              ? "text-emerald-400 border-emerald-500/30 bg-emerald-500/10"
              : "text-slate-500 border-slate-600/40 bg-slate-500/10"
          }`}
        >
          {versionTag}
        </span>
      )}
      {canDelete && (
        <button
          onClick={handleDelete}
          disabled={deleting}
          className="text-slate-600 hover:text-rose-400 transition-colors disabled:opacity-40"
        >
          {deleting ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Trash2 className="h-3 w-3" />
          )}
        </button>
      )}
    </div>
  );
}

function ClaimFileUploadButton({
  campaignId,
  documentTypeId,
  onUploaded,
}: {
  campaignId: string;
  documentTypeId: string;
  onUploaded: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);

  async function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > UPLOAD_MAX_SIZE) {
      toast.error(`${file.name}: ukuran melebihi ${UPLOAD_MAX_LABEL}`);
      return;
    }

    setIsUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("campaign_id", campaignId);
      formData.append("document_type_id", documentTypeId);

      const res = await fetch("/api/upload/claim-document", {
        method: "POST",
        body: formData,
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error ?? "Gagal mengupload dokumen");
        return;
      }
      toast.success("Dokumen berhasil diupload");
      onUploaded();
    } finally {
      setIsUploading(false);
    }
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={CLAIM_DOCUMENT_ACCEPT}
        className="hidden"
        onChange={handleChange}
        disabled={isUploading}
      />
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => inputRef.current?.click()}
        disabled={isUploading}
        className="h-7 px-2 text-xs"
      >
        {isUploading ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Upload className="h-3 w-3" />
        )}
        Upload
      </Button>
    </>
  );
}

// ============================================================
// Claim Item Verification (Phase 2 — finance Accept / Minta Revisi)
// ============================================================

const ITEM_STATUS_CONFIG: Record<
  ClaimItemVerificationInfo["status"],
  { label: string; className: string }
> = {
  pending: {
    label: "Menunggu Verifikasi",
    className: "text-slate-400 bg-slate-500/10 border-slate-500/30",
  },
  accepted: {
    label: "Diterima",
    className: "text-emerald-400 bg-emerald-500/10 border-emerald-500/30",
  },
  revision_requested: {
    label: "Revisi Diminta",
    className: "text-amber-400 bg-amber-500/10 border-amber-500/30",
  },
};

/** Item verifikasi klaim (dokumen + nominal) sebagai bahan aturan Approve Klaim. */
function claimApprovalItems(
  documents: ClaimDocument[],
  amount: ClaimItemVerificationInfo | null
): ApprovalItem[] {
  return [
    ...documents.flatMap((d) => (d.verification ? [documentApprovalItem(d, d.verification)] : [])),
    ...(amount
      ? [
          {
            status: amount.status,
            isRequired: true,
            revisionRequestedBefore: amount.revisionRequestedBefore,
            hasFile: false,
          },
        ]
      : []),
  ];
}

function documentApprovalItem(
  doc: ClaimDocument,
  verification: ClaimItemVerificationInfo
): ApprovalItem {
  return {
    status: verification.status,
    isRequired: doc.isRequired,
    revisionRequestedBefore: verification.revisionRequestedBefore,
    hasFile: doc.files.length > 0,
  };
}

/** Pengingat dokumen opsional yang belum ada filenya; tidak pernah menahan. */
function OptionalDocumentReminders({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  return (
    <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2.5 space-y-1">
      {names.map((name) => (
        <p key={name} className="text-xs text-sky-200">
          {optionalDocumentReminder(name)}
        </p>
      ))}
    </div>
  );
}

function ClaimItemStatusBadge({ status }: { status: ClaimItemVerificationInfo["status"] }) {
  const cfg = ITEM_STATUS_CONFIG[status];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${cfg.className}`}
    >
      {status === "accepted" && <CheckCircle2 className="h-3 w-3" />}
      {status === "revision_requested" && <TriangleAlert className="h-3 w-3" />}
      {status === "pending" && <Clock className="h-3 w-3" />}
      {cfg.label}
    </span>
  );
}

function ClaimItemDecisionDialog({
  open,
  onOpenChange,
  mode,
  itemLabel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "accept" | "revision";
  itemLabel: string;
  onConfirm: (note: string) => Promise<void>;
}) {
  const [note, setNote] = useState("");
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    if (open) setNote("");
  }, [open]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === "revision" && !note.trim()) {
      toast.error("Catatan wajib diisi saat meminta revisi");
      return;
    }
    startTransition(async () => {
      await onConfirm(note.trim());
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !isPending && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {mode === "accept" ? "Terima" : "Minta Revisi"} — {itemLabel}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="item-decision-note">
              Catatan {mode === "revision" ? "(wajib)" : "(opsional)"}
            </Label>
            <Textarea
              id="item-decision-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                mode === "revision"
                  ? "Jelaskan apa yang perlu diperbaiki distributor..."
                  : "Catatan tambahan (opsional)..."
              }
              rows={3}
              disabled={isPending}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Batal
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {mode === "accept" ? "Terima" : "Kirim Revisi"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ClaimItemVerificationControls({
  campaignId,
  itemId,
  itemLabel,
  verification,
  canVerify,
  awaitingPusat = false,
}: {
  campaignId: string;
  itemId: string;
  itemLabel: string;
  verification: ClaimItemVerificationInfo;
  canVerify: boolean;
  /**
   * Pengunggah Khusus Fase 5: item dokumen terkunci yang belum ada filenya —
   * berlabel "Menunggu dari Pusat" dan tidak bisa di-Accept (server menolak
   * juga). Minta Revisi tetap boleh.
   */
  awaitingPusat?: boolean;
}) {
  const router = useRouter();
  const [dialogMode, setDialogMode] = useState<"accept" | "revision" | null>(null);

  async function handleConfirm(note: string) {
    const result =
      dialogMode === "accept"
        ? await acceptClaimItemAction(campaignId, itemId, note || undefined)
        : await requestClaimItemRevisionAction(campaignId, itemId, note);

    if (result.error) {
      toast.error(result.error);
      return;
    }
    toast.success(dialogMode === "accept" ? "Item diterima" : "Revisi diminta");
    setDialogMode(null);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-1 items-end flex-shrink-0">
      <div className="flex items-center gap-2 flex-wrap justify-end">
        {awaitingPusat && (
          <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-sky-400 bg-sky-500/10 border-sky-500/30">
            <Clock className="h-3 w-3" />
            Menunggu dari Pusat
          </span>
        )}
        <ClaimItemStatusBadge status={verification.status} />
        {canVerify && (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-6 px-2 text-[11px] border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/10"
              onClick={() => setDialogMode("accept")}
              disabled={awaitingPusat}
              title={
                awaitingPusat
                  ? "Dokumen ini masih ditunggu dari Pusat — belum ada file untuk di-Accept"
                  : undefined
              }
            >
              Terima
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-6 px-2 text-[11px] border-amber-500/40 text-amber-400 hover:bg-amber-500/10"
              onClick={() => setDialogMode("revision")}
            >
              Minta Revisi
            </Button>
          </div>
        )}
      </div>
      {verification.note && (
        <p className="text-[11px] text-slate-500 text-right max-w-xs">
          Catatan: {verification.note}
        </p>
      )}
      <ClaimItemDecisionDialog
        open={dialogMode !== null}
        onOpenChange={(o) => !o && setDialogMode(null)}
        mode={dialogMode ?? "accept"}
        itemLabel={itemLabel}
        onConfirm={handleConfirm}
      />
    </div>
  );
}

// ============================================================
// Claim Amount Editor (Phase 3 — distributor fixes the nominal while its
// verification item is revision_requested, without cancelling the claim)
// ============================================================

function ClaimAmountEditor({
  campaignId,
  claimAmount,
}: {
  campaignId: string;
  claimAmount: number | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(claimAmount != null ? String(claimAmount) : "");
  const [isPending, startTransition] = useTransition();

  function handleSave() {
    const parsedAmount = Number(value.replace(/\D/g, ""));
    if (!parsedAmount || parsedAmount <= 0) {
      toast.error("Masukkan nominal klaim yang valid");
      return;
    }
    startTransition(async () => {
      const result = await updateClaimAmountAction(campaignId, parsedAmount);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Nominal klaim diperbarui");
      setEditing(false);
      router.refresh();
    });
  }

  if (!editing) {
    return (
      <div className="flex items-center gap-2 flex-wrap">
        {claimAmount != null && (
          <span className="font-semibold text-amber-400">{formatIDR(claimAmount)}</span>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-6 px-2 text-[11px] border-amber-500/40 text-amber-400 hover:bg-amber-500/10"
          onClick={() => {
            setValue(claimAmount != null ? String(claimAmount) : "");
            setEditing(true);
          }}
        >
          <Pencil className="h-3 w-3" />
          Edit Nominal
        </Button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <Input
        value={value}
        onChange={(e) => setValue(e.target.value.replace(/[^0-9]/g, ""))}
        disabled={isPending}
        autoFocus
        className="h-7 w-36 text-xs"
      />
      <Button
        type="button"
        size="sm"
        className="h-7 px-2 text-xs"
        onClick={handleSave}
        disabled={isPending || !value}
      >
        {isPending && <Loader2 className="h-3 w-3 animate-spin" />}
        Simpan
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-7 px-2 text-xs"
        onClick={() => setEditing(false)}
        disabled={isPending}
      >
        Batal
      </Button>
    </div>
  );
}

// ============================================================
// Ubah Invoice (Alur Klaim via Pusat Fase 6)
//
// Pemilik invoice (petugas Pusat, atau pemegang klaim di jalur tanpa Pusat —
// Fase 7) memperbaiki No. / Nilai / Tanggal Invoice saat Finance meminta
// revisi atas Nilai Invoice. Klaim tetap di Finance. Server memeriksa ulang
// (updateClaimInvoiceError + fungsi update_claim_invoice).
// ============================================================

function ClaimInvoiceEditor({
  campaignId,
  savedInvoice,
}: {
  campaignId: string;
  savedInvoice: ClaimInvoiceInfo;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [invoiceNumber, setInvoiceNumber] = useState(savedInvoice.number ?? "");
  const [amount, setAmount] = useState(String(savedInvoice.amount));
  const [invoiceDate, setInvoiceDate] = useState(savedInvoice.date ?? "");
  const [isPending, startTransition] = useTransition();
  const today = todayInJakarta();
  const parsedAmount = Number(amount || "0");
  const unchanged =
    invoiceNumber.trim() === (savedInvoice.number ?? "") &&
    parsedAmount === savedInvoice.amount &&
    invoiceDate === savedInvoice.date;

  function handleOpenChange(next: boolean) {
    if (next) {
      setInvoiceNumber(savedInvoice.number ?? "");
      setAmount(String(savedInvoice.amount));
      setInvoiceDate(savedInvoice.date ?? "");
    }
    setOpen(next);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const invalid = claimInvoiceError(
      { number: invoiceNumber, amount: parsedAmount, date: invoiceDate },
      today
    );
    if (invalid) {
      toast.error(invalid);
      return;
    }
    if (unchanged) {
      toast.error(CLAIM_FLOW_MESSAGES.invoiceUnchanged);
      return;
    }

    startTransition(async () => {
      const result = await updateClaimInvoiceAction(campaignId, {
        invoiceNumber: invoiceNumber.trim(),
        invoiceAmount: parsedAmount,
        invoiceDate,
      });
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Invoice diperbarui — Finance akan memeriksa ulang");
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-6 px-2 text-[11px] border-amber-500/40 text-amber-400 hover:bg-amber-500/10"
        onClick={() => handleOpenChange(true)}
      >
        <Pencil className="h-3 w-3" />
        Ubah Invoice
      </Button>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Ubah Invoice</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4">
            <p className="text-sm text-slate-300">
              Perbaiki invoice sesuai catatan Finance. Klaim tetap di Finance — setelah disimpan,
              Nilai Invoice diperiksa ulang.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="edit-invoice-number">No. Invoice</Label>
              <Input
                id="edit-invoice-number"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                maxLength={100}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-invoice-amount">Nilai Invoice (IDR)</Label>
              <Input
                id="edit-invoice-amount"
                inputMode="numeric"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, ""))}
                required
              />
              {amount && <p className="text-xs text-slate-400">{formatIDR(parsedAmount)}</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-invoice-date">Tanggal Invoice</Label>
              <Input
                id="edit-invoice-date"
                type="date"
                max={today}
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                required
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
                disabled={isPending}
              >
                Batal
              </Button>
              <Button type="submit" disabled={isPending || unchanged}>
                {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                Simpan Invoice
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * File klaim yang jenis dokumennya tidak diminta Aktivitas Klaim SKP ini.
 * Hanya untuk dibuka: tidak diverifikasi dan tidak menahan klaim.
 */
export function OtherClaimDocumentsSection({ documents }: { documents: OtherClaimDocument[] }) {
  if (documents.length === 0) return null;
  return (
    <div className="rounded-xl border border-white/8 bg-white/2 p-6">
      <h2 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">
        Dokumen lain
      </h2>
      <p className="text-xs text-slate-500 mt-1 mb-3">
        File klaim yang tidak diminta untuk klaim ini. Tetap tersimpan dan tidak perlu diperiksa.
      </p>
      <div className="space-y-2">
        {documents.map((doc) => (
          <div key={doc.documentTypeId} className="rounded-lg border border-white/8 px-4 py-3">
            <span className="text-sm text-slate-400">{doc.name}</span>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
              {doc.files.map((f) => (
                <ClaimFileRow key={f.id} file={f} canDelete={false} onDeleted={() => {}} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ClaimChecklistSection({
  campaignId,
  campaignStatus,
  userRole,
  userId,
  documents,
  claimAmount,
  claimAmountVerification,
  claimInvoice = null,
  canEditInvoice = false,
  invoiceOwner = "pusat",
  canAct = true,
}: {
  campaignId: string;
  campaignStatus: CampaignStatus;
  userRole: UserRole;
  userId: string;
  documents: ClaimDocument[];
  claimAmount: number | null;
  claimAmountVerification: ClaimItemVerificationInfo | null;
  /**
   * Invoice klaim (Fase 3 & 7): item nominal berlabel "Nilai Invoice" beserta
   * No. dan Tanggal Invoice; angkanya hanya berubah lewat Ubah Invoice.
   */
  claimInvoice?: ClaimInvoiceInfo | null;
  /**
   * Fase 6 & 7: akun ini pemilik invoice (atau admin) — boleh mengubah invoice
   * selama item Nilai Invoice diminta revisi.
   */
  canEditInvoice?: boolean;
  /**
   * Fase 7: pemilik invoice — petugas Pusat (klaim jalur Pusat) atau pemegang
   * klaim (jalur tanpa Pusat). Hanya menentukan keterangan revisi.
   */
  invoiceOwner?: ClaimInvoiceOwner;
  /**
   * false = distributor hanya lihat (Pusat induk → SKP anak perusahaan).
   * Baris dokumen terkunci tetap aktif bagi pengunggah khususnya
   * (`specialUpload.canUpload`).
   */
  canAct?: boolean;
}) {
  const router = useRouter();
  const isDistributor = userRole === "distributor";
  // Semua aksi distributor (centang, upload, hapus, ubah nominal) hanya
  // untuk akun yang boleh bertindak — server menolak selebihnya.
  const canActAsDistributor = isDistributor && canAct;
  const isEditable =
    canActAsDistributor && CHECKLIST_EDITABLE_STATUSES.includes(campaignStatus);
  const canVerifyItems =
    ["finance", "admin", "superadmin"].includes(userRole) &&
    campaignStatus === "claim_submitted";
  // Admin/superadmin: jalan terakhir untuk item terkunci (pengunggah khusus).
  const isAdminActor = userRole === "admin" || userRole === "superadmin";

  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  // Optimistic toggles only; the server value (doc.isFulfilled) is the
  // source of truth for everything else.
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  // `documents` only gets a new reference when the page's server data is
  // actually refetched (router.refresh() after upload/delete/toggle). Drop
  // the overrides then so auto-fulfillment from a new file (or an unchecked
  // item after the last file is removed) shows up. Done during render (React's
  // "adjust state when a prop changes" pattern) rather than in an effect, so
  // there is no extra render showing the stale value first.
  const [syncedDocuments, setSyncedDocuments] = useState(documents);
  if (syncedDocuments !== documents) {
    setSyncedDocuments(documents);
    setOverrides({});
  }

  const isFulfilled = (doc: ClaimDocument) => overrides[doc.documentTypeId] ?? doc.isFulfilled;

  async function handleToggle(documentTypeId: string) {
    if (!isEditable || pendingIds.has(documentTypeId)) return;

    const doc = documents.find((d) => d.documentTypeId === documentTypeId);
    // Item terkunci (pengunggah khusus): centang hanya mengikuti file.
    if (doc?.specialUpload?.locked) return;
    const current = doc ? isFulfilled(doc) : false;
    const next = !current;

    setPendingIds((prev) => new Set(prev).add(documentTypeId));
    setOverrides((prev) => ({ ...prev, [documentTypeId]: next }));

    const result = await upsertClaimChecklistAction(campaignId, documentTypeId, next);

    setPendingIds((prev) => {
      const s = new Set(prev);
      s.delete(documentTypeId);
      return s;
    });

    if (result.error) {
      setOverrides((prev) => ({ ...prev, [documentTypeId]: current }));
      toast.error(result.error);
    }
  }

  // Dokumen opsional tidak dihitung dalam kesiapan.
  const requiredDocuments = documents.filter((d) => d.isRequired);
  const fulfilledCount = requiredDocuments.filter(isFulfilled).length;
  const totalCount = requiredDocuments.length;

  // Dokumen opsional yang tidak menahan Approve tidak ikut dihitung.
  const verifiableItems = claimApprovalItems(documents, claimAmountVerification).filter(
    (v) => v.status === "accepted" || claimItemHoldsApproval(v)
  );
  const acceptedCount = verifiableItems.filter((v) => v.status === "accepted").length;

  const pusatCompletableNames = documents.filter((d) => d.mayPusatComplete).map((d) => d.name);

  return (
    <div className="rounded-xl border border-white/8 bg-white/2 p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">
          Dokumen Klaim
        </h2>
        <div className="flex items-center gap-3">
          {verifiableItems.length > 0 && (
            <span className="text-xs text-slate-500">
              {acceptedCount}/{verifiableItems.length} item terverifikasi
            </span>
          )}
          <span className="text-xs text-slate-500">
            {fulfilledCount}/{totalCount} dokumen siap
          </span>
        </div>
      </div>

      {!isDistributor && (
        <p className="text-xs text-slate-500 mb-3">
          Status checklist dokumen klaim yang diisi distributor (read-only).
        </p>
      )}
      {isDistributor && !isEditable && (
        <p className="text-xs text-slate-500 mb-3">
          {campaignStatus === "claim_submitted"
            ? "Checklist terkunci — hanya item yang diminta revisi finance yang bisa diupload ulang."
            : campaignStatus === "pusat_review"
              ? pusatCompletableNames.length > 0
                ? `Dokumen cabang terkunci. Anda dapat melengkapi ${pusatCompletableNames.join(" dan ")}.`
                : "Checklist terkunci — klaim sedang menunggu Pusat."
              : "Checklist tidak dapat diubah saat SKP berstatus ini."}
        </p>
      )}

      <div className="space-y-2">
        {documents.map((doc) => {
          const fulfilled = isFulfilled(doc);
          const pending = pendingIds.has(doc.documentTypeId);
          const hasFiles = doc.files.length > 0;
          // Once a file is attached, fulfillment is file-driven (see
          // lib/claim-checklist-sync.ts) — manual toggling only applies
          // to items with no files attached.
          // Pengunggah Khusus Fase 2: item "terkunci" hanya diunggah akun yang
          // ditunjuk (atau admin), dan centangnya hanya mengikuti file.
          // Server (route upload/hapus, action checklist, RLS) menegakkan
          // aturan yang sama.
          const special = doc.specialUpload;
          const locked = !!special?.locked;
          const mayUploadLocked = !!special?.canUpload;
          const canToggleManually = isEditable && !hasFiles && !locked;
          // Phase 3 (Loop Revisi): once a claim is submitted, this one item
          // reopens for re-upload only while finance has it as
          // revision_requested — everything else stays locked.
          const canReupload =
            canActAsDistributor &&
            campaignStatus === "claim_submitted" &&
            doc.verification?.status === "revision_requested" &&
            (!locked || mayUploadLocked);
          // Fase 3: `mayUploadLocked` sudah memuat jangkauan SKP, jadi baris
          // terkunci ini aktif bagi pengunggah khususnya walaupun seluruh aksi
          // lain tersembunyi karena ia hanya bisa melihat SKP-nya (`canAct`
          // false: SKP anak perusahaan / klaim turunan milik akun lain).
          // Fase 4: jendela status item terkunci — Disetujui / Berjalan, dan
          // Klaim Diajukan selama item ini belum di-Accept Finance (tanpa
          // kunci pemegang klaim).
          const lockedRowActive =
            locked &&
            mayUploadLocked &&
            (isDistributor || isAdminActor) &&
            specialDocumentWindowError(campaignStatus, doc.verification?.status ?? null) === null;
          // Aktivitas Klaim Fase 9: petugas Pusat melengkapi dokumen cabang
          // ini, juga di SKP yang selebihnya hanya bisa ia lihat.
          const pusatCompletionActive =
            !!doc.mayPusatComplete &&
            pusatCompletionOpen(campaignStatus, doc.verification?.status ?? null);
          const revisionOpen =
            canReupload ||
            ((lockedRowActive || pusatCompletionActive) &&
              campaignStatus === "claim_submitted" &&
              doc.verification?.status === "revision_requested");
          const canUpload = locked
            ? lockedRowActive || canReupload
            : (canActAsDistributor && isEditable) || canReupload || pusatCompletionActive;
          const canDeleteFile = (f: ClaimDocument["files"][number]) =>
            (((canActAsDistributor && isEditable) || pusatCompletionActive) &&
              f.uploadedBy === userId) ||
            (lockedRowActive && (!!special?.canDeleteAny || f.uploadedBy === userId));
          // Fase 5: bagi Finance/admin, item terkunci yang belum ada filenya
          // "Menunggu dari Pusat" — bukan keterlambatan cabang — dan belum
          // bisa di-Accept. Tampilan cabang (keterangan "menunggu Pusat" di
          // samping nama dokumen) tidak berubah. Dokumen opsional boleh
          // di-Accept tanpa file.
          const awaitingPusat =
            locked &&
            doc.isRequired &&
            !hasFiles &&
            !isDistributor &&
            !!doc.verification &&
            doc.verification.status !== "accepted";
          const optionalNotHolding =
            canVerifyItems &&
            !!doc.verification &&
            doc.verification.status !== "accepted" &&
            !claimItemHoldsApproval(documentApprovalItem(doc, doc.verification));

          return (
            <div
              key={doc.documentTypeId}
              className="rounded-lg border border-white/8 px-4 py-3"
            >
              <div className="flex items-start justify-between gap-3">
              <label
                className={`flex items-center gap-3 transition-colors flex-1 min-w-0 ${
                  canToggleManually && !pending ? "cursor-pointer" : "cursor-default"
                }`}
              >
                {pending ? (
                  <Loader2 className="h-4 w-4 animate-spin text-slate-400 flex-shrink-0" />
                ) : !isEditable ? (
                  <div
                    className={`h-4 w-4 rounded flex-shrink-0 border flex items-center justify-center ${
                      fulfilled
                        ? "bg-rose-500 border-rose-500"
                        : "border-slate-600 bg-slate-800"
                    }`}
                  >
                    {fulfilled && <Check className="h-2.5 w-2.5 text-white" />}
                  </div>
                ) : (
                  <input
                    type="checkbox"
                    checked={fulfilled}
                    onChange={() => handleToggle(doc.documentTypeId)}
                    disabled={pending || !canToggleManually}
                    className="h-4 w-4 rounded border-slate-600 bg-slate-800 accent-emerald-500 flex-shrink-0 disabled:opacity-60"
                  />
                )}
                <span
                  className={`text-sm flex-1 ${
                    fulfilled ? "text-slate-200" : "text-slate-400"
                  }`}
                >
                  {doc.name}
                  {!doc.isRequired && (
                    <span className="ml-2 text-[10px] rounded-full px-1.5 py-0.5 border whitespace-nowrap text-slate-400 border-slate-600/40 bg-slate-500/10">
                      Opsional
                    </span>
                  )}
                </span>
                {locked && !mayUploadLocked && (
                  <span className="text-[11px] text-sky-400 whitespace-nowrap">
                    Diunggah oleh Pusat
                  </span>
                )}
                {locked &&
                  !mayUploadLocked &&
                  !fulfilled &&
                  !awaitingPusat &&
                  (doc.isRequired || doc.verification?.status === "revision_requested") && (
                  <span className="text-[10px] rounded-full px-1.5 py-0.5 border whitespace-nowrap text-amber-400 border-amber-500/30 bg-amber-500/10">
                    menunggu Pusat
                  </span>
                )}
                {locked && mayUploadLocked && !hasFiles && (
                  <span className="text-[11px] text-slate-500 whitespace-nowrap">
                    centang mengikuti file
                  </span>
                )}
                {isEditable && hasFiles && (
                  <span className="text-[11px] text-slate-500">
                    otomatis dari dokumen
                  </span>
                )}
                {isEditable && fulfilled && !pending && (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 flex-shrink-0" />
                )}
              </label>
              {doc.verification && (
                <ClaimItemVerificationControls
                  campaignId={campaignId}
                  itemId={doc.verification.id}
                  itemLabel={doc.name}
                  verification={doc.verification}
                  canVerify={canVerifyItems}
                  awaitingPusat={awaitingPusat}
                />
              )}
              </div>

              {optionalNotHolding && (
                <p className="mt-2 ml-7 text-[11px] text-slate-500">
                  Belum ada file — tidak menahan Approve Klaim. Minta Revisi bila tokonya ternyata
                  wajib punya dokumen ini.
                </p>
              )}

              {revisionOpen && (
                <p className="mt-2 ml-7 text-[11px] text-amber-400">
                  Finance meminta revisi — upload ulang dokumen ini.
                </p>
              )}

              {(hasFiles || canUpload) && (
                <div className="mt-2 ml-7 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                  {doc.files.map((f) => (
                    <ClaimFileRow
                      key={f.id}
                      file={f}
                      canDelete={canDeleteFile(f)}
                      onDeleted={() => router.refresh()}
                      versionTag={claimFileVersionTag(doc.name, doc.files.length, f.isLatest)}
                    />
                  ))}
                  {canUpload && (
                    <ClaimFileUploadButton
                      campaignId={campaignId}
                      documentTypeId={doc.documentTypeId}
                      onUploaded={() => router.refresh()}
                    />
                  )}
                </div>
              )}
            </div>
          );
        })}

        {claimAmountVerification && (() => {
          // Phase 3 (Loop Revisi): distributor edits the nominal in place
          // instead of the plain read-only figure, but only while finance
          // has it marked revision_requested.
          // Klaim ber-invoice: angkanya baris realisasi — diubah lewat Ubah
          // Invoice oleh pemilik invoicenya, bukan lewat Edit Nominal.
          const canEditAmount =
            canActAsDistributor &&
            !claimInvoice &&
            campaignStatus === "claim_submitted" &&
            claimAmountVerification.status === "revision_requested";
          const amountItemLabel = claimInvoice ? CLAIM_INVOICE_ITEM_LABEL : "Nominal Klaim";
          // Fase 6 & 7: revisi Nilai Invoice diperbaiki pemilik invoicenya di
          // tempat — klaim tidak ditarik dari Finance.
          const invoiceRevisionOpen =
            !!claimInvoice &&
            campaignStatus === "claim_submitted" &&
            claimAmountVerification.status === "revision_requested";
          const canEditInvoiceNow = invoiceRevisionOpen && canEditInvoice;

          return (
            <div className="rounded-lg border border-white/8 px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <span className="text-sm text-slate-200">{amountItemLabel}</span>
                  {claimInvoice && (
                    <p className="mt-0.5 text-xs text-slate-400">
                      No. Invoice {claimInvoice.number} · Tanggal {formatDate(claimInvoice.date)}
                    </p>
                  )}
                  <div className="mt-1">
                    {canEditAmount ? (
                      <ClaimAmountEditor campaignId={campaignId} claimAmount={claimAmount} />
                    ) : (
                      <div className="flex items-center gap-2 flex-wrap">
                        {claimAmount != null && (
                          <span className="font-semibold text-amber-400">
                            {formatIDR(claimAmount)}
                          </span>
                        )}
                        {canEditInvoiceNow && claimInvoice && (
                          <ClaimInvoiceEditor campaignId={campaignId} savedInvoice={claimInvoice} />
                        )}
                      </div>
                    )}
                  </div>
                  {invoiceRevisionOpen && (
                    <p className="mt-1.5 text-[11px] text-amber-400">
                      {canEditInvoiceNow
                        ? "Finance meminta revisi — perbaiki invoice ini."
                        : invoiceOwner === "pusat"
                          ? isDistributor
                            ? "Finance meminta revisi — diperbaiki oleh Pusat."
                            : "Revisi diminta — menunggu perbaikan dari Pusat."
                          : isDistributor
                            ? "Finance meminta revisi — diperbaiki oleh pemegang klaim."
                            : "Revisi diminta — menunggu perbaikan dari distributor."}
                    </p>
                  )}
                </div>
                <ClaimItemVerificationControls
                  campaignId={campaignId}
                  itemId={claimAmountVerification.id}
                  itemLabel={amountItemLabel}
                  verification={claimAmountVerification}
                  canVerify={canVerifyItems}
                />
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}

// ============================================================
// Submit Klaim Dialog (Alur Klaim via Pusat Fase 7 — jalur tanpa Pusat)
//
// Perusahaan tanpa petugas Pusat: cabang mengajukan klaim langsung ke Finance
// dengan No. / Nilai / Tanggal Invoice. Dokumen yang kurang hanya peringatan.
// Server memeriksa ulang (submitClaimDirectError + fungsi submit_claim_direct).
// ============================================================


// ============================================================
// Keterangan isian awal invoice + peringatan melebihi budget (Fase 8)
//
// Dipakai dialog Ajukan Klaim (jalur tanpa Pusat) dan Teruskan ke Finance.
// Realisasi yang sudah dicatat Finance pada siklus berjalan menjadi isian awal
// dan digantikan saat invoice disimpan. Melebihi budget hanya peringatan.
// ============================================================

function ClaimInvoiceDraftNotice({
  draft,
  requestedBudget,
  invoiceAmount,
}: {
  draft: ClaimInvoiceDraftInfo | null;
  requestedBudget: number;
  invoiceAmount: number;
}) {
  const keptTotal = draft?.keptTotal ?? 0;
  const overBudget = claimInvoiceOverBudget({ keptTotal, invoiceAmount, requestedBudget });
  const replaced = draft?.replacedCount ?? 0;

  if (replaced === 0 && overBudget === 0) return null;

  return (
    <>
      {draft && replaced > 0 && (
        <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2.5">
          <p className="text-xs text-sky-200">
            {draft.source === "realizations"
              ? `Isian di atas diambil dari ${replaced} catatan realisasi yang sudah dicatat Finance (total ${formatIDR(draft.replacedTotal)}). Periksa dan sesuaikan dengan invoice Anda.`
              : `SKP ini juga punya ${replaced} catatan realisasi lain pada klaim ini (total ${formatIDR(draft.replacedTotal)}).`}
          </p>
          <p className="mt-1 text-xs text-sky-300/80">
            Saat disimpan, catatan itu digantikan invoice ini supaya realisasi tidak terhitung dua
            kali.
          </p>
        </div>
      )}
      {overBudget > 0 && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
          <p className="flex items-start gap-2 text-xs font-medium text-amber-200">
            <TriangleAlert className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
            Total invoice SKP ini menjadi {formatIDR(keptTotal + invoiceAmount)} — melebihi budget
            SKP ({formatIDR(requestedBudget)}) sebesar {formatIDR(overBudget)}.
          </p>
          <p className="mt-1.5 text-xs text-amber-300/80">
            Anda tetap bisa melanjutkan; Finance akan menilai kelebihannya.
          </p>
        </div>
      )}
    </>
  );
}

function SubmitKlaimDialog({
  campaignId,
  draft,
  requestedBudget,
  missingDocs,
  optionalDocs,
  open,
  onOpenChange,
}: {
  campaignId: string;
  /**
   * Isian awal (Fase 8): invoice siklus berjalan yang sudah tersimpan
   * (pengajuan ulang setelah dibatalkan) atau realisasi yang dicatat Finance.
   */
  draft: ClaimInvoiceDraftInfo | null;
  requestedBudget: number;
  /** Dokumen wajib yang belum ada filenya. */
  missingDocs: string[];
  /** Dokumen opsional yang belum ada filenya (pengingat). */
  optionalDocs: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const prefill = draft?.prefill ?? null;
  const [invoiceNumber, setInvoiceNumber] = useState(prefill?.number ?? "");
  const [amount, setAmount] = useState(prefill ? String(prefill.amount) : "");
  const [invoiceDate, setInvoiceDate] = useState(prefill?.date ?? "");
  const [isPending, startTransition] = useTransition();
  const today = todayInJakarta();
  const parsedAmount = Number(amount || "0");

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const invalid = claimInvoiceError(
      { number: invoiceNumber, amount: parsedAmount, date: invoiceDate },
      today
    );
    if (invalid) {
      toast.error(invalid);
      return;
    }

    startTransition(async () => {
      const result = await submitClaimDirectAction(campaignId, {
        invoiceNumber: invoiceNumber.trim(),
        invoiceAmount: parsedAmount,
        invoiceDate,
      });

      if (result.error) {
        toast.error(result.error);
        return;
      }

      toast.success("Klaim berhasil diajukan ke Finance");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Ajukan Klaim</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-sm text-slate-300">
            Isi invoice yang ditagihkan untuk SKP ini. Nilai Invoice menjadi nominal klaim yang
            diverifikasi Finance.
          </p>

          <div className="space-y-1.5">
            <Label htmlFor="claim-invoice-number">No. Invoice</Label>
            <Input
              id="claim-invoice-number"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              maxLength={100}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="claim-invoice-amount">Nilai Invoice (IDR)</Label>
            <Input
              id="claim-invoice-amount"
              inputMode="numeric"
              placeholder="contoh: 5000000"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, ""))}
              required
            />
            {amount && <p className="text-xs text-slate-400">{formatIDR(parsedAmount)}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="claim-invoice-date">Tanggal Invoice</Label>
            <Input
              id="claim-invoice-date"
              type="date"
              max={today}
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
              required
            />
          </div>

          <ClaimInvoiceDraftNotice
            draft={draft}
            requestedBudget={requestedBudget}
            invoiceAmount={parsedAmount}
          />

          {missingDocs.length > 0 && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
              <p className="flex items-center gap-2 text-xs font-medium text-amber-200">
                <TriangleAlert className="h-3.5 w-3.5 flex-shrink-0" />
                {missingDocs.length} dokumen wajib belum diunggah
              </p>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-xs text-amber-300/90">
                {missingDocs.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-amber-300/80">
                Anda tetap bisa mengajukan; Finance akan melihat dokumen ini belum ada.
              </p>
            </div>
          )}
          <OptionalDocumentReminders names={optionalDocs} />

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Batal
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {missingDocs.length > 0 ? "Tetap ajukan" : "Ajukan"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Alihkan Kepemilikan klaim turunan (SKP Nasional, Fase 8) — admin
// ============================================================

function TransferChildOwnerDialog({
  campaignId,
  currentOwnerName,
  movesHolder,
  candidates,
  open,
  onOpenChange,
}: {
  campaignId: string;
  currentOwnerName: string | null;
  /** Klaim sedang berstatus Klaim Diajukan: pemegang klaim ikut berpindah. */
  movesHolder: boolean;
  candidates: ChildOwnerOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [newOwnerId, setNewOwnerId] = useState("");
  const [isPending, startTransition] = useTransition();
  const selectable = candidates.filter((c) => !c.hasOpenClaim);
  const blocked = candidates.filter((c) => c.hasOpenClaim);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!newOwnerId) {
      toast.error("Pilih pemilik klaim baru");
      return;
    }

    startTransition(async () => {
      const result = await transferChildOwnerAction(campaignId, newOwnerId);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Kepemilikan klaim berhasil dialihkan");
      setNewOwnerId("");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Alihkan Kepemilikan Klaim</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-sm text-slate-400">
            Pemilik saat ini:{" "}
            <span className="text-slate-200">{currentOwnerName ?? "—"}</span>. Pemilik lama tidak
            lagi bisa mengerjakan klaim ini; pemilik baru melanjutkannya. Status, region, dokumen,
            dan verifikasi Finance tidak berubah.
            {movesHolder ? " Pemegang klaim ikut berpindah ke pemilik baru." : ""}
          </p>

          {selectable.length === 0 ? (
            <p className="text-sm text-amber-300">
              Tidak ada akun distributor aktif lain dari perusahaan klaim ini yang bisa dipilih.
            </p>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="new-child-owner">Pemilik Baru</Label>
              <Select
                id="new-child-owner"
                value={newOwnerId}
                onChange={(e) => setNewOwnerId(e.target.value)}
                placeholder="Pilih akun distributor"
              >
                {selectable.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.full_name}
                  </option>
                ))}
              </Select>
              <p className="text-xs text-slate-500">
                Hanya akun aktif dari perusahaan distributor klaim ini.
              </p>
            </div>
          )}

          {blocked.length > 0 && (
            <p className="text-xs text-slate-500">
              Tidak bisa dipilih karena masih punya klaim lain yang belum diajukan atas SKP Nasional
              ini: {blocked.map((c) => c.full_name).join(", ")}.
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Batal
            </Button>
            <Button type="submit" disabled={isPending || !newOwnerId}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Alihkan
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Ubah Depo — admin/superadmin, status apa pun (Isian Depo Fase 8)
// ============================================================

function ChangeDepotsDialog({
  campaignId,
  options,
  attachedIds,
  onClose,
}: {
  campaignId: string;
  options: DepotListRow[];
  attachedIds: string[];
  onClose: () => void;
}) {
  const [selectedIds, setSelectedIds] = useState(attachedIds);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const result = await changeCampaignDepotsAction(campaignId, selectedIds);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      if (result.changed) toast.success("Depo SKP berhasil diubah");
      else toast.info("Tidak ada perubahan depo");
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !isPending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Ubah Depo</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-sm text-slate-400">
            Status SKP tidak berubah dan tidak perlu approval ulang. Perubahan dicatat di halaman
            ini.
          </p>
          <div className="space-y-1.5">
            <DepotCheckboxList
              options={options}
              selectedIds={selectedIds}
              onChange={setSelectedIds}
            />
            <p className="text-xs text-slate-500">Kosong = berlaku untuk semua depo</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
              Batal
            </Button>
            <Button type="submit" disabled={isPending || options.length === 0}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Simpan
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DepotChangesSection({ changes }: { changes: DepotChangeWithActor[] }) {
  return (
    <div className="rounded-xl border border-white/8 bg-white/2 p-6">
      <h2 className="text-sm font-semibold text-slate-300 mb-3 uppercase tracking-wider">
        Riwayat Perubahan Depo
      </h2>
      <ol className="divide-y divide-white/6">
        {changes.map((c) => (
          <li key={c.id} className="py-3 first:pt-0 last:pb-0">
            <p className="text-xs text-slate-500">
              {c.actor?.full_name ?? "—"} · {formatAuditTimestamp(c.created_at)}
            </p>
            <p className="mt-1 text-sm text-slate-200">
              {campaignDepotLabel(c.before_names)} → {campaignDepotLabel(c.after_names)}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ============================================================
// Ubah Aktivitas — admin/superadmin, selama klaim belum sampai Finance
// (Aktivitas Klaim Fase 4)
// ============================================================

function ChangeClaimActivityDialog({
  campaignId,
  options,
  currentId,
  isNational,
  onClose,
}: {
  campaignId: string;
  options: ClaimActivityOption[];
  currentId: string;
  isNational: boolean;
  onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState(
    options.some((o) => o.id === currentId) ? currentId : ""
  );
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const result = await changeCampaignClaimActivityAction(campaignId, selectedId);
      if (result.error !== undefined) {
        toast.error(result.error);
        return;
      }
      const message = claimActivityChangeSummary(result);
      if (result.changed || result.childrenChanged > 0) toast.success(message);
      else toast.info(message);
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !isPending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Ubah Aktivitas</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-sm text-slate-400">
            Status SKP tidak berubah dan tidak perlu approval ulang. Perubahan dicatat di halaman
            ini.
            {isNational &&
              " Klaim turunan yang belum sampai Finance ikut berubah; yang sudah di Finance tidak."}
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="change-claim-activity">Aktivitas Klaim</Label>
            <Select
              id="change-claim-activity"
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              placeholder="Pilih Aktivitas Klaim"
            >
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
              Batal
            </Button>
            <Button type="submit" disabled={isPending || !selectedId}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Simpan
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ClaimActivityChangesSection({ changes }: { changes: ClaimActivityChangeWithActor[] }) {
  return (
    <div className="rounded-xl border border-white/8 bg-white/2 p-6">
      <h2 className="text-sm font-semibold text-slate-300 mb-3 uppercase tracking-wider">
        Riwayat Perubahan Aktivitas Klaim
      </h2>
      <ol className="divide-y divide-white/6">
        {changes.map((c) => (
          <li key={c.id} className="py-3 first:pt-0 last:pb-0">
            <p className="text-xs text-slate-500">
              {c.actor?.full_name ?? "—"} · {formatAuditTimestamp(c.created_at)}
            </p>
            <p className="mt-1 text-sm text-slate-200">
              {c.before_name ?? "Belum ditentukan"} → {c.after_name}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ============================================================
// Transfer Claim Holder Dialog (Fase 10)
// ============================================================

function TransferClaimHolderDialog({
  campaignId,
  currentHolderName,
  candidates,
  open,
  onOpenChange,
}: {
  campaignId: string;
  currentHolderName: string | null;
  candidates: ClaimHolderOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [newHolderId, setNewHolderId] = useState("");
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!newHolderId) {
      toast.error("Pilih pemegang klaim baru");
      return;
    }

    startTransition(async () => {
      const result = await transferClaimHolderAction(campaignId, newHolderId);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Pemegang klaim berhasil dialihkan");
      setNewHolderId("");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Alihkan Pemegang Klaim</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-sm text-slate-400">
            Pemegang saat ini:{" "}
            <span className="text-slate-200">{currentHolderName ?? "—"}</span>. Status SKP dan
            status verifikasi Finance per item tidak berubah.
          </p>

          {candidates.length === 0 ? (
            <p className="text-sm text-amber-300">
              Tidak ada akun distributor aktif lain dari perusahaan SKP ini.
            </p>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="new-holder">Pemegang Baru</Label>
              <Select
                id="new-holder"
                value={newHolderId}
                onChange={(e) => setNewHolderId(e.target.value)}
                placeholder="Pilih akun distributor"
              >
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.full_name}
                  </option>
                ))}
              </Select>
              <p className="text-xs text-slate-500">
                Hanya akun aktif dari perusahaan distributor SKP ini. Pemegang baru akan menerima
                email pemberitahuan.
              </p>
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Batal
            </Button>
            <Button type="submit" disabled={isPending || !newHolderId}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Alihkan
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Mark Paid Dialog
// ============================================================

function MarkPaidDialog({
  campaignId,
  open,
  onOpenChange,
}: {
  campaignId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [paidDate, setPaidDate] = useState("");
  const [note, setNote] = useState("");
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    startTransition(async () => {
      const result = await markAsPaidAction(
        campaignId,
        paidDate || undefined,
        note || undefined
      );

      if (result.error) {
        toast.error(result.error);
        return;
      }

      toast.success("SKP ditandai sebagai Paid");
      setPaidDate("");
      setNote("");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Tandai Dibayar</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="paid-date">Tanggal Bayar (opsional)</Label>
            <Input
              id="paid-date"
              type="date"
              value={paidDate}
              max={new Date().toISOString().slice(0, 10)}
              onChange={(e) => setPaidDate(e.target.value)}
            />
            <p className="text-xs text-slate-500">
              Kosongkan untuk memakai waktu saat ini.
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="paid-note">Catatan (opsional)</Label>
            <Textarea
              id="paid-note"
              placeholder="contoh: dibayar via transfer BCA"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Batal
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Tandai Dibayar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Kirim ke Pusat Dialog (Alur Klaim via Pusat Fase 2)
//
// Tanpa isian nominal — angka klaim hanya berasal dari invoice Pusat.
// Dokumen wajib yang belum ada filenya ditampilkan sebagai peringatan; cabang
// tetap boleh mengirim ("Tetap kirim").
// ============================================================

function SendToPusatDialog({
  campaignId,
  missingDocs,
  open,
  onOpenChange,
}: {
  campaignId: string;
  missingDocs: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const hasMissing = missingDocs.length > 0;

  function handleConfirm() {
    startTransition(async () => {
      const result = await sendToPusatAction(campaignId);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Klaim dikirim ke Pusat");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Kirim Klaim ke Pusat</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm text-slate-300">
          <p>
            Klaim SKP ini akan dikirim ke Pusat distributor Anda. Pusat yang mengisi nilai invoice
            dan meneruskannya ke Finance.
          </p>
          {hasMissing ? (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
              <p className="flex items-center gap-2 text-xs font-medium text-amber-200">
                <TriangleAlert className="h-3.5 w-3.5 flex-shrink-0" />
                {missingDocs.length} dokumen wajib belum diunggah
              </p>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-xs text-amber-300/90">
                {missingDocs.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-amber-300/80">
                Anda tetap bisa mengirim sekarang, tetapi dokumen tidak dapat ditambah selama klaim
                menunggu Pusat.
              </p>
            </div>
          ) : (
            <p className="text-xs text-slate-400">
              Semua dokumen wajib cabang sudah diunggah. Selama klaim menunggu Pusat, dokumen tidak
              dapat diubah.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Batal
          </Button>
          <Button onClick={handleConfirm} disabled={isPending}>
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            {hasMissing ? "Tetap kirim" : "Kirim ke Pusat"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Kembalikan ke Cabang Dialog (Alur Klaim via Pusat Fase 4)
//
// Petugas Pusat (atau admin) mengembalikan klaim dengan catatan wajib; status
// SKP pulih ke status semula. Server memeriksa ulang (returnToCabangError +
// fungsi return_claim_to_cabang).
// ============================================================

function ReturnToCabangDialog({
  campaignId,
  senderName,
  open,
  onOpenChange,
}: {
  campaignId: string;
  senderName: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [note, setNote] = useState("");
  const [isPending, startTransition] = useTransition();
  const trimmed = note.trim();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!trimmed) {
      toast.error(CLAIM_FLOW_MESSAGES.returnNoteRequired);
      return;
    }
    startTransition(async () => {
      const result = await returnToCabangAction(campaignId, trimmed);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Klaim dikembalikan ke cabang");
      setNote("");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Kembalikan Klaim ke Cabang</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-sm text-slate-300">
            Klaim dikembalikan ke {senderName ?? "cabang pengirim"} dan SKP kembali ke status
            semula. Cabang dapat memperbaiki dokumennya lalu mengirim ulang ke Pusat.
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="return-note">Catatan untuk cabang</Label>
            <Textarea
              id="return-note"
              placeholder="contoh: Faktur Pajak belum diunggah, rekap penjualan belum ditandatangani"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={PUSAT_RETURN_NOTE_MAX_LENGTH}
              rows={4}
              required
            />
            <p className="text-xs text-slate-500">
              Wajib diisi. Catatan ini tampil di SKP dan dikirim ke cabang.
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Batal
            </Button>
            <Button type="submit" disabled={isPending || !trimmed}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Kembalikan ke Cabang
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Tarik Kembali Dialog (Alur Klaim via Pusat Fase 4)
//
// Akun yang mengirim klaim (atau admin) menariknya selama masih Menunggu
// Pusat; status SKP pulih ke status semula. Server memeriksa ulang
// (withdrawFromPusatError + fungsi withdraw_claim_from_pusat).
// ============================================================

function WithdrawFromPusatDialog({
  campaignId,
  open,
  onOpenChange,
}: {
  campaignId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [isPending, startTransition] = useTransition();

  function handleConfirm() {
    startTransition(async () => {
      const result = await withdrawFromPusatAction(campaignId);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Klaim ditarik kembali");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Tarik Kembali Klaim</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm text-slate-300">
          <p>
            Klaim ditarik dari Pusat dan SKP kembali ke status semula. Dokumen klaim dapat diubah
            lagi, lalu klaim dikirim ulang ke Pusat.
          </p>
          <p className="text-xs text-slate-400">Pusat diberi tahu bahwa klaim ini ditarik.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Batal
          </Button>
          <Button onClick={handleConfirm} disabled={isPending}>
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            Tarik Kembali
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Tarik ke Pusat Dialog (Alur Klaim via Pusat Fase 5)
//
// Petugas Pusat (atau admin) menarik klaim yang sudah diteruskan, selama
// Finance belum menyetujuinya; klaim kembali Menunggu Pusat dengan invoice
// tetap tersimpan. Server memeriksa ulang (pullBackToPusatError + fungsi
// pull_claim_back_to_pusat).
// ============================================================

function PullBackToPusatDialog({
  campaignId,
  open,
  onOpenChange,
}: {
  campaignId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [isPending, startTransition] = useTransition();

  function handleConfirm() {
    startTransition(async () => {
      const result = await pullBackToPusatAction(campaignId);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Klaim ditarik ke Pusat");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Tarik Klaim ke Pusat</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm text-slate-300">
          <p>
            Klaim ditarik dari Finance dan kembali berstatus Menunggu Pusat. Invoice yang sudah
            diisi tetap tersimpan dan dapat diubah saat klaim diteruskan lagi.
          </p>
          <p className="text-xs text-slate-400">
            Keputusan verifikasi Finance atas dokumen tetap berlaku. Bila invoice diubah, Finance
            memeriksa ulang Nilai Invoice. Finance diberi tahu bahwa klaim ini ditarik.
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Batal
          </Button>
          <Button onClick={handleConfirm} disabled={isPending}>
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            Tarik ke Pusat
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Teruskan ke Finance Dialog (Alur Klaim via Pusat Fase 3)
//
// Petugas Pusat mengisi No. / Nilai / Tanggal Invoice. Dokumen wajib yang
// terkunci untuk Pusat tetapi belum ada filenya memblokir; dokumen cabang
// yang kurang hanya peringatan. Server memeriksa ulang (forwardToFinanceError
// + fungsi forward_claim_to_finance).
//
// Fase 5: invoice siklus berjalan yang sudah tersimpan (klaim pernah
// diteruskan lalu kembali ke Pusat) menjadi isian awal dan dapat diubah.
// ============================================================

function ForwardToFinanceDialog({
  campaignId,
  draft,
  requestedBudget,
  missingBranchDocs,
  optionalDocs,
  missingPusatDocs,
  open,
  onOpenChange,
}: {
  campaignId: string;
  /**
   * Isian awal (Fase 8): invoice siklus berjalan yang sudah tersimpan, atau
   * realisasi yang dicatat Finance pada siklus ini.
   */
  draft: ClaimInvoiceDraftInfo | null;
  requestedBudget: number;
  /** Dokumen wajib cabang yang belum ada filenya (peringatan). */
  missingBranchDocs: string[];
  /** Dokumen opsional yang belum ada filenya (pengingat). */
  optionalDocs: string[];
  /** Dokumen wajib yang terkunci untuk Pusat dan belum ada filenya (pemblokir). */
  missingPusatDocs: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const prefill = draft?.prefill ?? null;
  // Invoice yang sudah pernah diteruskan pada siklus ini (bukan isian dari
  // realisasi Finance): keputusan verifikasinya tetap bila tidak diubah.
  const savedInvoice = draft?.source === "saved" ? prefill : null;
  const [invoiceNumber, setInvoiceNumber] = useState(prefill?.number ?? "");
  const [amount, setAmount] = useState(prefill ? String(prefill.amount) : "");
  const [invoiceDate, setInvoiceDate] = useState(prefill?.date ?? "");
  const invoiceChanged =
    !!savedInvoice &&
    (invoiceNumber.trim() !== savedInvoice.number ||
      Number(amount || "0") !== savedInvoice.amount ||
      invoiceDate !== savedInvoice.date);
  const [isPending, startTransition] = useTransition();
  const today = todayInJakarta();
  const parsedAmount = Number(amount || "0");

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const invalid = claimInvoiceError(
      { number: invoiceNumber, amount: parsedAmount, date: invoiceDate },
      today
    );
    if (invalid) {
      toast.error(invalid);
      return;
    }

    startTransition(async () => {
      const result = await forwardToFinanceAction(campaignId, {
        invoiceNumber: invoiceNumber.trim(),
        invoiceAmount: parsedAmount,
        invoiceDate,
      });
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success("Klaim diteruskan ke Finance");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Teruskan Klaim ke Finance</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-sm text-slate-300">
            Isi invoice yang ditagihkan untuk SKP ini. Nilai Invoice menjadi nominal klaim yang
            diverifikasi Finance.
          </p>
          {savedInvoice && (
            <p className="text-xs text-slate-400">
              {invoiceChanged
                ? "Invoice diubah — Finance akan memeriksa ulang Nilai Invoice."
                : "Invoice yang tersimpan sudah terisi. Ubah bila perlu; bila tidak diubah, keputusan verifikasi Finance tetap berlaku."}
            </p>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="forward-invoice-number">No. Invoice</Label>
            <Input
              id="forward-invoice-number"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              maxLength={100}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="forward-invoice-amount">Nilai Invoice (IDR)</Label>
            <Input
              id="forward-invoice-amount"
              inputMode="numeric"
              placeholder="contoh: 5000000"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, ""))}
              required
            />
            {amount && <p className="text-xs text-slate-400">{formatIDR(parsedAmount)}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="forward-invoice-date">Tanggal Invoice</Label>
            <Input
              id="forward-invoice-date"
              type="date"
              max={today}
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
              required
            />
          </div>

          <ClaimInvoiceDraftNotice
            draft={draft}
            requestedBudget={requestedBudget}
            invoiceAmount={parsedAmount}
          />

          {missingPusatDocs.length > 0 && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2.5">
              <p className="flex items-start gap-2 text-xs font-medium text-rose-200">
                <TriangleAlert className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
                {pusatDocumentsMissingMessage(missingPusatDocs)}
              </p>
            </div>
          )}
          {missingBranchDocs.length > 0 && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
              <p className="flex items-center gap-2 text-xs font-medium text-amber-200">
                <TriangleAlert className="h-3.5 w-3.5 flex-shrink-0" />
                {missingBranchDocs.length} dokumen wajib cabang belum diunggah
              </p>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-xs text-amber-300/90">
                {missingBranchDocs.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-amber-300/80">
                Anda tetap bisa meneruskan; Finance akan melihat dokumen ini belum ada.
              </p>
            </div>
          )}
          <OptionalDocumentReminders names={optionalDocs} />

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Batal
            </Button>
            <Button type="submit" disabled={isPending || missingPusatDocs.length > 0}>
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {missingBranchDocs.length > 0 ? "Tetap teruskan" : "Teruskan ke Finance"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Realizations Section
// ============================================================

export function RealizationsSection({
  campaign,
  realizations,
  canAddRealization,
  realizationFromInvoice = false,
  canSubmitKlaim,
  submitKlaimDraft = null,
  canSendToPusat = false,
  sendToPusatMissingDocs = [],
  submitKlaimOptionalDocs = [],
  canCancelKlaim,
  canApproveClaim,
  approveClaimReady,
  canMarkReadyToPay,
  canMarkPaid,
  canMarkCompleted,
  unfulfilledClaimDocs,
}: {
  campaign: CampaignWithJoins;
  realizations: RealizationWithCreator[];
  canAddRealization: boolean;
  /**
   * Fase 8: SKP distributor dilihat Finance / admin — realisasinya berasal
   * dari invoice klaim, tombol Tambah tidak ada.
   */
  realizationFromInvoice?: boolean;
  /**
   * Jalur tanpa Pusat (Fase 7): Submit Klaim ber-invoice langsung ke Finance
   * dari Disetujui, Berjalan, atau Dibayar.
   */
  canSubmitKlaim: boolean;
  /** Isian awal dialog Submit Klaim (Fase 8). */
  submitKlaimDraft?: ClaimInvoiceDraftInfo | null;
  /** Jalur Pusat: tombol Kirim ke Pusat menggantikan Submit Klaim. */
  canSendToPusat?: boolean;
  /** Dokumen wajib cabang yang belum ada filenya (peringatan di dialog). */
  sendToPusatMissingDocs?: string[];
  /** Dokumen opsional yang belum ada filenya (pengingat di dialog Submit Klaim). */
  submitKlaimOptionalDocs?: string[];
  canCancelKlaim: boolean;
  canApproveClaim: boolean;
  approveClaimReady: boolean;
  canMarkReadyToPay: boolean;
  canMarkPaid: boolean;
  canMarkCompleted: boolean;
  unfulfilledClaimDocs: string[];
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [submitKlaimOpen, setSubmitKlaimOpen] = useState(false);
  const [sendToPusatOpen, setSendToPusatOpen] = useState(false);
  const [markPaidOpen, setMarkPaidOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [, startDelete] = useTransition();
  const [isPendingCancel, startCancel] = useTransition();
  const [isPendingApprove, startApprove] = useTransition();
  const [isPendingReadyToPay, startReadyToPay] = useTransition();
  const [isPendingCompleted, startCompleted] = useTransition();

  function handleDelete(id: string) {
    setDeletingId(id);
    startDelete(async () => {
      const result = await deleteRealizationAction(id, campaign.id);
      setDeletingId(null);
      if (result.error) toast.error(result.error);
      else toast.success("Realisasi dihapus");
    });
  }

  function handleCancelKlaim() {
    startCancel(async () => {
      const result = await cancelKlaimAction(campaign.id);
      if (result.error) toast.error(result.error);
      else toast.success("Pengajuan klaim dibatalkan");
    });
  }

  function handleApproveClaim() {
    startApprove(async () => {
      const result = await approveClaimAction(campaign.id);
      if (result.error) toast.error(result.error);
      else toast.success("Klaim di-approve — SKP Terverifikasi");
    });
  }

  function handleMarkReadyToPay() {
    startReadyToPay(async () => {
      const result = await markReadyToPayAction(campaign.id);
      if (result.error) toast.error(result.error);
      else toast.success("SKP ditandai Akan Segera Dibayar");
    });
  }

  function handleMarkCompleted() {
    startCompleted(async () => {
      const result = await markAsCompletedAction(campaign.id);
      if (result.error) toast.error(result.error);
      else toast.success("SKP diselesaikan");
    });
  }

  const totalRealized = realizations.reduce((sum, r) => sum + r.amount, 0);

  return (
    <div className="rounded-xl border border-white/8 bg-white/2 p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">
          Realisasi
        </h2>
        <div className="flex items-center gap-2">
          {canSubmitKlaim && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setSubmitKlaimOpen(true)}
            >
              <Receipt className="h-4 w-4" />
              Submit Klaim
            </Button>
          )}
          {canSendToPusat && (
            <Button size="sm" variant="outline" onClick={() => setSendToPusatOpen(true)}>
              <Send className="h-4 w-4" />
              Kirim ke Pusat
            </Button>
          )}
          {canCancelKlaim && (
            <Button
              size="sm"
              variant="outline"
              onClick={handleCancelKlaim}
              disabled={isPendingCancel}
              className="border-rose-500/40 text-rose-400 hover:bg-rose-500/10"
            >
              {isPendingCancel ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <XCircle className="h-4 w-4" />
              )}
              Batalkan Pengajuan
            </Button>
          )}
          {canApproveClaim && (
            <Button
              size="sm"
              variant="outline"
              onClick={handleApproveClaim}
              disabled={isPendingApprove || !approveClaimReady}
              title={
                !approveClaimReady
                  ? "Semua item (dokumen & nominal) harus berstatus Diterima sebelum Approve"
                  : undefined
              }
              className="border-lime-500/40 text-lime-400 hover:bg-lime-500/10 disabled:opacity-40"
            >
              {isPendingApprove ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              Approve Klaim
            </Button>
          )}
          {canMarkReadyToPay && (
            <Button
              size="sm"
              variant="outline"
              onClick={handleMarkReadyToPay}
              disabled={isPendingReadyToPay}
              className="border-fuchsia-500/40 text-fuchsia-400 hover:bg-fuchsia-500/10"
            >
              {isPendingReadyToPay ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <PackageCheck className="h-4 w-4" />
              )}
              Akan Segera Dibayar
            </Button>
          )}
          {canMarkPaid && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setMarkPaidOpen(true)}
              className="border-teal-500/40 text-teal-400 hover:bg-teal-500/10"
            >
              <BadgeCheck className="h-4 w-4" />
              Tandai Paid
            </Button>
          )}
          {canMarkCompleted && (
            <Button
              size="sm"
              variant="outline"
              onClick={handleMarkCompleted}
              disabled={isPendingCompleted}
              className="border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/10"
            >
              {isPendingCompleted ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CircleCheckBig className="h-4 w-4" />
              )}
              Selesaikan
            </Button>
          )}
          {canAddRealization && (
            <Button size="sm" onClick={() => setAddOpen(true)}>
              <Plus className="h-4 w-4" />
              Tambah
            </Button>
          )}
        </div>
      </div>

      {realizationFromInvoice && (
        <p className="mb-3 text-xs text-slate-500">
          Realisasi SKP distributor berasal dari invoice klaim — dicatat saat klaim diteruskan
          Pusat atau diajukan cabang, bukan lewat Tambah Realisasi.
        </p>
      )}

      {/* Fase 8: total semua invoice melebihi budget SKP — peringatan saja. */}
      {realizationFromInvoice &&
        campaign.requested_budget > 0 &&
        totalRealized > campaign.requested_budget && (
          <div className="mb-3 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
            <TriangleAlert className="h-4 w-4 text-amber-400 mt-0.5 flex-shrink-0" />
            <p className="text-xs text-amber-200">
              Total invoice SKP ini ({formatIDR(totalRealized)}) melebihi budget SKP (
              {formatIDR(campaign.requested_budget)}) sebesar{" "}
              {formatIDR(totalRealized - campaign.requested_budget)}. Klaim tetap dapat diproses —
              nilai kelebihannya sebelum menyetujui.
            </p>
          </div>
        )}

      {/* Progress bar */}
      {campaign.requested_budget > 0 && (
        <div className="mb-4 p-3 rounded-lg border border-white/6 bg-white/2">
          <div className="flex justify-between text-xs text-slate-500 mb-2">
            <span>Total Realisasi: {formatIDR(totalRealized)}</span>
            <span>Budget: {formatIDR(campaign.requested_budget)}</span>
          </div>
          <BudgetProgress
            actualSpent={totalRealized}
            requestedBudget={campaign.requested_budget}
            showLabel
          />
        </div>
      )}

      {/* Realizations table */}
      {realizations.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-white/8 text-left">
                <th className="pb-2 text-xs text-slate-500 font-medium">
                  No. Invoice
                </th>
                <th className="pb-2 text-xs text-slate-500 font-medium">
                  Nominal
                </th>
                <th className="pb-2 text-xs text-slate-500 font-medium">
                  Tanggal
                </th>
                <th className="pb-2 text-xs text-slate-500 font-medium">
                  Dicatat Oleh
                </th>
                {canAddRealization && (
                  <th className="pb-2 w-8" />
                )}
              </tr>
            </thead>
            <tbody>
              {realizations.map((r) => (
                <tr key={r.id} className="border-b border-white/4 last:border-0">
                  <td className="py-2.5 text-slate-300 font-mono text-xs">
                    {r.invoice_number}
                  </td>
                  <td className="py-2.5 text-slate-200">
                    {formatIDR(r.amount)}
                  </td>
                  <td className="py-2.5 text-slate-400 text-xs">
                    {formatDate(r.realization_date)}
                  </td>
                  <td className="py-2.5 text-slate-400 text-xs">
                    {r.creator?.full_name ?? "-"}
                  </td>
                  {canAddRealization && (
                    <td className="py-2.5">
                      <button
                        onClick={() => handleDelete(r.id)}
                        disabled={deletingId === r.id}
                        className="text-slate-600 hover:text-rose-400 transition-colors disabled:opacity-40"
                      >
                        {deletingId === r.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-slate-600 text-center py-4">
          Belum ada realisasi dicatat.
        </p>
      )}

      <AddRealizationDialog
        campaignId={campaign.id}
        requestedBudget={campaign.requested_budget}
        currentActualSpent={campaign.actual_spent}
        unfulfilledClaimDocs={unfulfilledClaimDocs}
        open={addOpen}
        onOpenChange={setAddOpen}
      />

      <SubmitKlaimDialog
        // Isian awal berubah (mis. setelah Batalkan Pengajuan) → formulir dibuat ulang.
        key={`${campaign.status}:${submitKlaimDraft?.prefill?.number ?? ""}:${submitKlaimDraft?.prefill?.amount ?? ""}:${submitKlaimDraft?.prefill?.date ?? ""}`}
        campaignId={campaign.id}
        draft={submitKlaimDraft}
        requestedBudget={campaign.requested_budget}
        missingDocs={sendToPusatMissingDocs}
        optionalDocs={submitKlaimOptionalDocs}
        open={submitKlaimOpen}
        onOpenChange={setSubmitKlaimOpen}
      />

      <SendToPusatDialog
        campaignId={campaign.id}
        missingDocs={sendToPusatMissingDocs}
        open={sendToPusatOpen}
        onOpenChange={setSendToPusatOpen}
      />

      <MarkPaidDialog
        campaignId={campaign.id}
        open={markPaidOpen}
        onOpenChange={setMarkPaidOpen}
      />
    </div>
  );
}

// ============================================================
// Claim History Section (Riwayat Klaim)
// ============================================================

const claimEventIconMap: Record<string, React.ReactNode> = {
  submitted: <Send className="h-3.5 w-3.5 text-blue-400" />,
  cancelled: <XCircle className="h-3.5 w-3.5 text-rose-400" />,
  claim_verified: <CheckCircle2 className="h-3.5 w-3.5 text-lime-400" />,
  ready_to_pay: <PackageCheck className="h-3.5 w-3.5 text-fuchsia-400" />,
  item_accepted: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />,
  item_revision_requested: <TriangleAlert className="h-3.5 w-3.5 text-amber-400" />,
  holder_transferred: <ArrowLeftRight className="h-3.5 w-3.5 text-sky-400" />,
  sent_to_pusat: <Send className="h-3.5 w-3.5 text-yellow-400" />,
  forwarded_to_finance: <Send className="h-3.5 w-3.5 text-blue-400" />,
  returned_to_cabang: <Undo2 className="h-3.5 w-3.5 text-amber-400" />,
  withdrawn: <Undo2 className="h-3.5 w-3.5 text-slate-300" />,
  invoice_updated: <Pencil className="h-3.5 w-3.5 text-amber-400" />,
  child_cancelled: <XCircle className="h-3.5 w-3.5 text-rose-400" />,
  owner_transferred: <ArrowLeftRight className="h-3.5 w-3.5 text-sky-400" />,
};

const claimEventLabelMap: Record<string, string> = {
  submitted: "Klaim Diajukan",
  cancelled: "Pengajuan Dibatalkan",
  claim_verified: "Klaim Di-approve (Terverifikasi)",
  ready_to_pay: "Akan Segera Dibayar",
  item_accepted: "Item Diterima",
  item_revision_requested: "Revisi Diminta",
  holder_transferred: "Pemegang Klaim Dialihkan",
  sent_to_pusat: "Dikirim ke Pusat",
  forwarded_to_finance: "Diteruskan ke Finance",
  returned_to_cabang: "Dikembalikan ke Cabang",
  withdrawn: "Ditarik Kembali",
  invoice_updated: "Invoice Diubah",
  child_cancelled: "Klaim Dibatalkan",
  owner_transferred: "Kepemilikan Klaim Dialihkan",
};

function ClaimHistorySection({ events }: { events: ClaimEventWithActor[] }) {
  return (
    <div className="rounded-xl border border-white/8 bg-white/2 p-6">
      <h2 className="text-sm font-semibold text-slate-300 mb-4 uppercase tracking-wider">
        Riwayat Klaim
      </h2>
      <ol className="space-y-4">
        {events.map((entry, idx) => (
          <li key={entry.id} className="flex gap-3">
            <div className="flex flex-col items-center">
              <div className="flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-white/4">
                {claimEventIconMap[entry.action] ?? (
                  <Clock className="h-3.5 w-3.5 text-slate-400" />
                )}
              </div>
              {idx < events.length - 1 && (
                <div className="w-px flex-1 bg-white/8 mt-1" />
              )}
            </div>
            <div className="pb-4 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-medium text-slate-200">
                  {claimEventLabelMap[entry.action] ?? entry.action}
                </span>
                <span className="text-xs text-slate-500">·</span>
                <span className="text-xs text-slate-500">
                  {entry.actor?.full_name ?? "—"}
                </span>
                <span className="text-xs text-slate-500">·</span>
                <span className="text-xs text-slate-500">
                  {formatDate(entry.created_at)}
                </span>
              </div>
              {entry.action === "submitted" && entry.claim_amount != null && (
                <p className="mt-1 text-sm text-slate-400">
                  {/* Catatan berisi No. & tanggal invoice = pengajuan ber-invoice (Fase 7). */}
                  {entry.note
                    ? `Nilai Invoice: ${formatIDR(entry.claim_amount)} · ${entry.note}`
                    : `Nominal klaim: ${formatIDR(entry.claim_amount)}`}
                </p>
              )}
              {entry.action === "forwarded_to_finance" && (
                <p className="mt-1 text-sm text-slate-400">
                  {entry.claim_amount != null ? `Nilai Invoice: ${formatIDR(entry.claim_amount)}` : ""}
                  {entry.claim_amount != null && entry.note ? " · " : ""}
                  {entry.note ?? ""}
                </p>
              )}
              {entry.action === "returned_to_cabang" && entry.note && (
                <p className="mt-1 text-sm text-slate-400 whitespace-pre-wrap">
                  Catatan Pusat: {entry.note}
                </p>
              )}
              {entry.action === "invoice_updated" && entry.note && (
                <p className="mt-1 text-sm text-slate-400">{entry.note}</p>
              )}
              {entry.action === "withdrawn" && entry.note && (
                <p className="mt-1 text-sm text-slate-400">{entry.note}</p>
              )}
              {(entry.action === "item_accepted" || entry.action === "item_revision_requested") && (
                <p className="mt-1 text-sm text-slate-400">
                  {entry.item_label ?? "Item"}
                  {entry.note ? ` — ${entry.note}` : ""}
                </p>
              )}
              {(entry.action === "holder_transferred" || entry.action === "owner_transferred") && (
                <p className="mt-1 text-sm text-slate-400">
                  {entry.from_user?.full_name ?? "—"} → {entry.to_user?.full_name ?? "—"}
                </p>
              )}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ============================================================
// Jadikan / Batalkan Nasional (SKP Nasional, Fase 1) — admin/superadmin
// ============================================================

function NationalToggleDialog({
  campaignId,
  mode,
  distributorName,
  regionName,
  open,
  onOpenChange,
}: {
  campaignId: string;
  mode: "make" | "unmake";
  distributorName: string | null;
  regionName: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const regionWillMove = !!regionName && regionName.trim().toLowerCase() !== "national";

  function handleConfirm() {
    startTransition(async () => {
      const result =
        mode === "make"
          ? await makeNationalAction(campaignId)
          : await unmakeNationalAction(campaignId);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(
        mode === "make"
          ? "SKP dijadikan SKP Nasional — kini terlihat semua distributor"
          : "Tanda Nasional dicabut"
      );
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {mode === "make" ? "Jadikan SKP Nasional" : "Batalkan SKP Nasional"}
          </DialogTitle>
        </DialogHeader>
        {mode === "make" ? (
          <div className="space-y-2 text-sm text-slate-400">
            <p>
              SKP ini akan langsung terlihat oleh{" "}
              <span className="text-slate-200">
                semua akun distributor di semua perusahaan dan region
              </span>
              .
            </p>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                Distributor dikosongkan
                {distributorName && (
                  <>
                    {" "}
                    (saat ini: <span className="text-slate-200">{distributorName}</span>)
                  </>
                )}
                .
              </li>
              <li>
                Region dipindah ke National
                {regionWillMove && (
                  <>
                    {" "}
                    (saat ini: <span className="text-slate-200">{regionName}</span>)
                  </>
                )}
                .
              </li>
              <li>
                SKP ini tidak lagi menerima realisasi, checklist, dokumen klaim, atau tanda
                terima.
              </li>
            </ul>
            <p className="text-xs text-slate-500">
              Hanya bisa dilakukan selama SKP belum punya aktivitas klaim.
            </p>
          </div>
        ) : (
          <div className="space-y-2 text-sm text-slate-400">
            <p>
              SKP ini kembali menjadi SKP biasa dan{" "}
              <span className="text-slate-200">
                tidak lagi terlihat oleh distributor mana pun
              </span>
              .
            </p>
            <p className="text-xs text-slate-500">
              Distributor dan region lama tidak dikembalikan otomatis — SKP akan muncul di
              daftar SKP tanpa distributor.
            </p>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Batal
          </Button>
          <Button onClick={handleConfirm} disabled={isPending}>
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            {mode === "make" ? "Jadikan Nasional" : "Batalkan Nasional"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Batas klaim (SKP Nasional, Fase 7) — admin/superadmin. Pengingat saja:
// tidak pernah menolak pembuatan atau pengajuan klaim.
// ============================================================

function ClaimDeadlineDialog({
  campaignId,
  current,
  open,
  onOpenChange,
}: {
  campaignId: string;
  current: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [value, setValue] = useState(current ?? "");

  function save(next: string | null) {
    startTransition(async () => {
      const result = await setClaimDeadlineAction(campaignId, next);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(next ? "Batas klaim disimpan" : "Batas klaim dikosongkan");
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Batas Klaim</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="claim-deadline">Tanggal batas klaim</Label>
            <Input
              id="claim-deadline"
              type="date"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              disabled={isPending}
            />
          </div>
          <p className="text-xs text-slate-500">
            Tenggat penagihan sesuai surat. Hanya pengingat: distributor tetap bisa membuat dan
            mengajukan klaim setelah tanggal ini, dan Finance melihat keterangan pada klaim yang
            terlambat. Untuk menghentikan klaim baru, gunakan &quot;Tutup SKP Nasional&quot;.
          </p>
        </div>
        <DialogFooter>
          {current && (
            <Button
              variant="outline"
              className="sm:mr-auto"
              onClick={() => save(null)}
              disabled={isPending}
            >
              Kosongkan
            </Button>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Batal
          </Button>
          <Button onClick={() => save(value)} disabled={isPending || !value || value === current}>
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            Simpan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Tutup / Buka Kembali SKP Nasional (Fase 7) — admin/superadmin
// ============================================================

function NationalCloseDialog({
  campaignId,
  mode,
  runningClaimCount,
  open,
  onOpenChange,
}: {
  campaignId: string;
  mode: "close" | "reopen";
  /** Klaim turunan yang belum Selesai / Dibatalkan. */
  runningClaimCount: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [isPending, startTransition] = useTransition();

  function handleConfirm() {
    startTransition(async () => {
      if (mode === "close") {
        const result = await closeNationalAction(campaignId);
        if (result.error) {
          toast.error(result.error);
          return;
        }
        toast.success(
          result.completed
            ? "SKP Nasional ditutup dan langsung berstatus Selesai"
            : "SKP Nasional ditutup — klaim yang berjalan tetap diproses"
        );
      } else {
        const result = await reopenNationalAction(campaignId);
        if (result.error) {
          toast.error(result.error);
          return;
        }
        toast.success("SKP Nasional dibuka kembali — distributor dapat membuat klaim lagi");
      }
      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {mode === "close" ? "Tutup SKP Nasional" : "Buka Kembali SKP Nasional"}
          </DialogTitle>
        </DialogHeader>
        {mode === "close" ? (
          <div className="space-y-2 text-sm text-slate-400">
            <p>
              Distributor <span className="text-slate-200">tidak bisa lagi membuat klaim baru</span>{" "}
              atas SKP ini. Klaim yang sudah dibuat tetap diproses sampai selesai.
            </p>
            {runningClaimCount > 0 ? (
              <p>
                Masih ada <span className="text-slate-200">{runningClaimCount} klaim berjalan</span>.
                SKP ini otomatis berstatus Selesai begitu semuanya Selesai atau Dibatalkan; sebelum
                itu Anda masih bisa membukanya kembali.
              </p>
            ) : (
              <p className="text-amber-300">
                Tidak ada klaim yang sedang berjalan, jadi SKP ini langsung berstatus Selesai dan
                tidak dapat dibuka kembali.
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-slate-400">
            Distributor dapat kembali membuat klaim atas SKP ini. SKP tidak akan berstatus Selesai
            otomatis sampai Anda menutupnya lagi.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Batal
          </Button>
          <Button onClick={handleConfirm} disabled={isPending}>
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            {mode === "close" ? "Tutup SKP Nasional" : "Buka Kembali"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Klaim Turunan + ringkasan budget di SKP induk (SKP Nasional, Fase 5) —
// hanya role internal. Angkanya dihitung nationalBudgetSummary di server.
// ============================================================
function NationalChildClaimsSection({
  claims,
  budget,
}: {
  claims: NationalChildClaimRow[];
  budget: NationalBudgetSummary;
}) {
  const stats: { label: string; value: string; className: string }[] = [
    { label: "Nilai SKP", value: formatIDR(budget.skpValue), className: "text-emerald-400" },
    { label: "Total Klaim Diajukan", value: formatIDR(budget.totalClaimed), className: "text-amber-400" },
    { label: "Total Terverifikasi", value: formatIDR(budget.totalVerified), className: "text-slate-100" },
    { label: "Total Realisasi", value: formatIDR(budget.totalRealization), className: "text-slate-100" },
    {
      label: "Sisa",
      value: budget.remaining == null ? "—" : formatIDR(budget.remaining),
      className:
        budget.remaining == null
          ? "text-slate-500"
          : budget.remaining < 0
            ? "text-rose-400"
            : "text-emerald-400",
    },
  ];

  return (
    <div className="rounded-xl border border-white/8 bg-white/2 p-6">
      <h2 className="text-sm font-semibold text-slate-300 mb-1 uppercase tracking-wider">
        Klaim Turunan
      </h2>
      <p className="text-xs text-slate-500 mb-4">
        {budget.activeClaimCount} klaim aktif dari {claims.length} klaim yang pernah dibuat. Total
        klaim menjumlah nominal klaim berstatus Klaim Diajukan ke atas; sisa = nilai SKP − total
        klaim.
        {budget.remaining == null
          ? " SKP ini bernilai Rp0 (nilai mengikuti realisasi), jadi tidak ada sisa maupun peringatan kelebihan."
          : ""}
      </p>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 mb-5">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg border border-white/8 bg-white/2 px-3 py-2.5">
            <dt className="text-xs text-slate-500">{s.label}</dt>
            <dd className={`mt-0.5 text-sm font-semibold tabular-nums ${s.className}`}>{s.value}</dd>
          </div>
        ))}
      </dl>

      {claims.length === 0 ? (
        <p className="text-sm text-slate-500">Belum ada akun distributor yang membuat klaim.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-white/8 text-left text-xs text-slate-500">
                <th className="py-2 pr-4 font-medium">Nomor</th>
                <th className="py-2 pr-4 font-medium">Perusahaan</th>
                <th className="py-2 pr-4 font-medium">Akun</th>
                <th className="py-2 pr-4 font-medium">Region</th>
                <th className="py-2 pr-4 font-medium text-right">Nominal Klaim</th>
                <th className="py-2 pr-4 font-medium text-right">Realisasi</th>
                <th className="py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/8">
              {claims.map((claim) => {
                const cfg = getStatusConfig(claim.status, { isChildClaim: true });
                const cancelled = claim.status === "cancelled";
                return (
                  <tr key={claim.id} className={cancelled ? "text-slate-500" : "text-slate-300"}>
                    <td className="py-2.5 pr-4 whitespace-nowrap">
                      <Link
                        href={`/campaigns/${claim.id}`}
                        className="font-mono font-medium text-emerald-300 hover:text-emerald-200 hover:underline underline-offset-2"
                      >
                        {claim.skp_number ?? "Tanpa nomor"}
                      </Link>
                      {claim.submittedLate && (
                        <span
                          className="ml-2 inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300"
                          title="Diajukan setelah batas klaim"
                        >
                          Lewat batas
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 pr-4">{claim.distributorName ?? "—"}</td>
                    <td className="py-2.5 pr-4">{claim.ownerName ?? "—"}</td>
                    <td className="py-2.5 pr-4">{claim.regionName ?? "—"}</td>
                    <td className="py-2.5 pr-4 text-right tabular-nums whitespace-nowrap">
                      {claim.claim_amount != null ? formatIDR(claim.claim_amount) : "—"}
                    </td>
                    <td className="py-2.5 pr-4 text-right tabular-nums whitespace-nowrap">
                      {claim.actual_spent > 0 ? formatIDR(claim.actual_spent) : "—"}
                    </td>
                    <td className="py-2.5">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${cfg.className}`}
                      >
                        {cfg.label}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t border-white/15 text-slate-200 font-semibold">
                <td className="py-2.5 pr-4" colSpan={4}>
                  Total
                </td>
                <td className="py-2.5 pr-4 text-right tabular-nums whitespace-nowrap">
                  {formatIDR(budget.totalClaimed)}
                </td>
                <td className="py-2.5 pr-4 text-right tabular-nums whitespace-nowrap">
                  {formatIDR(budget.totalRealization)}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

// ============================================================
// Batalkan Klaim turunan (SKP Nasional, Fase 3) — pemilik atau admin
// ============================================================

function CancelChildClaimDialog({
  campaignId,
  skpNumber,
  isOwner,
  open,
  onOpenChange,
}: {
  campaignId: string;
  skpNumber: string | null;
  isOwner: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function handleConfirm() {
    startTransition(async () => {
      const result = await cancelChildClaimAction(campaignId);
      if (result.error) {
        toast.error(result.error);
      } else {
        toast.success("Klaim dibatalkan");
      }
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !isPending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Batalkan Klaim{skpNumber ? ` ${skpNumber}` : ""}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm text-slate-400">
          <p>
            Klaim ini akan berstatus <span className="text-slate-200">Dibatalkan</span> dan tidak
            bisa diaktifkan kembali.
          </p>
          <ul className="list-disc pl-5 space-y-1">
            <li>Dokumen dan checklist yang sudah diisi tetap tersimpan sebagai jejak.</li>
            <li>Nomor klaim ini tidak dipakai ulang.</li>
            <li>
              {isOwner
                ? "Anda dapat membuat klaim baru dari SKP Nasional induknya."
                : "Pemilik klaim dapat membuat klaim baru dari SKP Nasional induknya."}
            </li>
          </ul>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Kembali
          </Button>
          <Button variant="destructive" onClick={handleConfirm} disabled={isPending}>
            {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            Batalkan Klaim
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// Main Client Component
// ============================================================

export function CampaignDetailClient({
  campaign,
  attachedDepots,
  correctionDepots,
  depotChanges,
  claimActivityChangeOptions = null,
  claimActivityChanges = [],
  files,
  approvalHistory,
  realizations,
  distributorReceipts,
  claimDocuments,
  otherClaimDocuments = [],
  claimActivityMissing = false,
  nextCycleMissingDocs = null,
  nextCycleOptionalDocs = null,
  claimAmountVerification,
  claimEvents,
  claimHolderCandidates,
  childOwnerCandidates,
  aaBudgetInfo,
  isEditable,
  userRole,
  userId,
  distributorAccess,
  pusatStage,
  claimInvoice,
  claimInvoiceDraft,
  nationalParent,
  nationalParentFiles,
  claimOwnerName,
  myOpenChildClaim,
  myChildClaims,
  nationalChildClaims,
  nationalBudget,
  canSeeOverClaimWarning,
  nationalClaimDeadline,
  claimSubmittedLate,
  departments,
  brands,
  regions,
  channels,
  categories,
  actionApprovals,
  vendors,
  distributors,
  depots,
  masterBudgets,
  claimActivityOptions,
}: Props) {
  const router = useRouter();
  const [editOpen, setEditOpen] = useState(false);
  const [changeDepotsOpen, setChangeDepotsOpen] = useState(false);
  const [changeActivityOpen, setChangeActivityOpen] = useState(false);
  const statusCfg = getStatusConfig(campaign.status, {
    isChildClaim: !!campaign.parent_campaign_id,
  });

  // SKP induk nasional: terlihat semua distributor, tidak menerima aktivitas
  // klaim apa pun (realisasi, checklist, dokumen klaim, tanda terima).
  const isNational = !!campaign.is_national;
  // Klaim turunan: baris SKP milik satu akun distributor di bawah SKP induk.
  const isNationalChild = !!campaign.parent_campaign_id;
  const isAdminOrSuperadmin = userRole === "admin" || userRole === "superadmin";
  // Server memeriksa ulang peran dan kecocokan depo (migrasi 101).
  const canChangeDepots =
    isAdminOrSuperadmin && !!campaign.distributor_id && !!attachedDepots && !!correctionDepots;
  // Server memeriksa ulang peran, status, dan kecocokan kategori (migrasi 106).
  // Kategori beraktivitas tunggal sudah terisi sendiri: tidak ada yang diubah.
  const canChangeClaimActivity =
    isAdminOrSuperadmin &&
    !!claimActivityChangeOptions &&
    !claimActivityChangeBlocker(campaign) &&
    (claimActivityChangeOptions.length > 1 ||
      (claimActivityChangeOptions.length === 1 &&
        claimActivityChangeOptions[0].id !== campaign.claim_activity_id));
  const canMakeNational =
    isAdminOrSuperadmin && !isNational && !isNationalChild && campaign.status === "approved";

  // Buat Klaim (Fase 2): akun distributor pada induk nasional Disetujui.
  // Selama akun masih punya klaim turunan yang belum diajukan (Fase 3),
  // tombol dinonaktifkan dan diberi tautan ke klaim itu.
  // Induk yang sudah ditutup admin (Fase 7) tidak menerima klaim baru.
  const isNationalClosed = isNational && !!campaign.national_closed_at;
  const canCreateChildClaim =
    userRole === "distributor" &&
    isNational &&
    campaign.status === "approved" &&
    !isNationalClosed;
  const [isCreatingClaim, startCreateClaim] = useTransition();
  function handleCreateChildClaim() {
    startCreateClaim(async () => {
      const result = await createChildClaimAction(campaign.id);
      if (result.error || !result.childId) {
        toast.error(result.error ?? "Klaim gagal dibuat");
        router.refresh();
        return;
      }
      toast.success("Klaim dibuat — lengkapi dokumen dan checklist-nya");
      router.push(`/campaigns/${result.childId}`);
    });
  }
  const canUnmakeNational = isAdminOrSuperadmin && isNational;

  // Batas klaim, tutup, dan buka kembali (Fase 7) — admin/superadmin. Server
  // memeriksa ulang (claimDeadlineError, closeNationalError, reopenNationalError).
  const canSetClaimDeadline = isAdminOrSuperadmin && isNational;
  const canCloseNational =
    isAdminOrSuperadmin && isNational && campaign.status === "approved" && !isNationalClosed;
  const canReopenNational =
    isAdminOrSuperadmin && isNationalClosed && campaign.status !== "completed";
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  const [closeDialog, setCloseDialog] = useState<"close" | "reopen" | null>(null);
  const runningChildClaimCount = nationalChildClaims.filter(
    (c) => c.status !== "completed" && c.status !== "cancelled"
  ).length;
  // "Diajukan setelah batas klaim": bahan pertimbangan Finance, bukan penolakan.
  const showSubmittedLateNotice =
    claimSubmittedLate && ["finance", "admin", "superadmin"].includes(userRole);

  // Pantauan budget (Fase 5). Distributor tidak melihat nilai terpakai induk;
  // peringatan kelebihan klaim hanya untuk admin, superadmin, dan Finance.
  const hideParentSpend = isNational && userRole === "distributor";
  const showOverClaimWarning =
    canSeeOverClaimWarning && !!nationalBudget && nationalBudget.overClaimed;
  const [nationalDialog, setNationalDialog] = useState<"make" | "unmake" | null>(null);

  // Fase 8: di SKP distributor realisasi berasal dari invoice klaim — Tambah
  // Realisasi hanya untuk SKP tanpa distributor. Server memeriksa ulang
  // (manualRealizationError + trigger realizations_guard_distributor_skp).
  const realizationFromInvoice =
    !isNational &&
    !!campaign.distributor_id &&
    ["admin", "superadmin", "finance"].includes(userRole);
  const canAddRealization =
    !isNational &&
    !campaign.distributor_id &&
    ["admin", "superadmin", "finance"].includes(userRole) &&
    (campaign.status === "approved" || campaign.status === "ongoing" || campaign.status === "paid");

  // Claim document files are shown per checklist item in ClaimChecklistSection
  // instead — keep the general "Dokumen" list to plain SKP attachments.
  const skpFiles = files.filter((f) => !f.document_type_id);

  const hasDistributor = distributorReceipts.length > 0;
  const unfulfilledClaimDocs =
    hasDistributor && claimDocuments.length > 0
      ? claimDocuments
          .filter((d) => d.isRequired && !d.isFulfilled)
          // Item terkunci (pengunggah khusus) bukan tugas cabang.
          .map((d) => (d.specialUpload?.locked ? `${d.name} — menunggu Pusat` : d.name))
      : [];

  // Distributor hanya bisa bertindak jika hak aksesnya "act" — Pusat
  // perusahaan induk yang melihat SKP anak perusahaan hanya lihat.
  const distributorCanAct = userRole !== "distributor" || distributorAccess === "act";
  const distributorReadOnly = userRole === "distributor" && distributorAccess === "view";

  // Batalkan Klaim (Fase 3): pemilik atau admin, selama klaim turunan masih
  // Disetujui dan belum punya realisasi. Server memeriksa ulang aturan yang
  // sama (cancelChildClaimError).
  const isCancelledChild = isNationalChild && campaign.status === "cancelled";
  const isChildClaimOwner =
    userRole === "distributor" && !!campaign.claim_owner_id && campaign.claim_owner_id === userId;
  const canCancelChildClaim =
    isNationalChild &&
    campaign.status === "approved" &&
    realizations.length === 0 &&
    (isAdminOrSuperadmin || (isChildClaimOwner && distributorCanAct));
  const [cancelChildOpen, setCancelChildOpen] = useState(false);

  // Fase 9: selama klaim diajukan, aksi klaim hanya untuk pemegang klaim
  // (dan admin). Rekan yang bukan pemegang tetap melihat semuanya.
  const claimHolderName = campaign.claim_holder?.full_name ?? null;
  const holderLocked = isClaimHolderLocked(
    { id: userId, role: userRole },
    { status: campaign.status, claim_submitted_by: campaign.claim_submitted_by ?? null }
  );
  const showHolderNotice =
    userRole === "distributor" && distributorCanAct && !distributorReadOnly && holderLocked;

  // Fase 10: admin/superadmin bisa mengalihkan pemegang klaim selama klaim diajukan.
  const canTransferHolder =
    ["admin", "superadmin"].includes(userRole) &&
    campaign.status === "claim_submitted" &&
    !!campaign.distributor_id &&
    // Klaim turunan dikunci ke pemiliknya: pemegang berpindah bersama
    // pemilik lewat "Alihkan kepemilikan" (Fase 8), bukan lewat tombol ini.
    !isNationalChild;
  const [transferHolderOpen, setTransferHolderOpen] = useState(false);

  // SKP Nasional Fase 8: admin/superadmin mengalihkan kepemilikan klaim
  // turunan pada status apa pun. Server memeriksa ulang (transferChildOwnerError).
  const canTransferChildOwner = isAdminOrSuperadmin && isNationalChild;
  const [transferOwnerOpen, setTransferOwnerOpen] = useState(false);

  // Alur Klaim via Pusat Fase 2: di perusahaan yang punya petugas Pusat
  // efektif, cabang mengirim klaim ke Pusat (tanpa nominal) dari Disetujui,
  // Berjalan, atau Dibayar — menggantikan Submit Klaim langsung ke Finance.
  // Server memeriksa ulang (sendToPusatError + fungsi send_claim_to_pusat).
  const onPusatRoute = pusatStage.applies && !isNational;
  const canSendToPusat =
    onPusatRoute &&
    !claimActivityMissing &&
    ["distributor", "admin", "superadmin"].includes(userRole) &&
    distributorCanAct &&
    SEND_TO_PUSAT_STATUSES.includes(campaign.status);
  // Dokumen wajib yang belum ada filenya — peringatan di dialog, bukan
  // pemblokir. Dokumen terkunci adalah tugas Pusat dan menahan Teruskan.
  // SKP Dibayar memulai siklus baru, jadi memakai daftar siklus berikutnya.
  const missingDocuments = missingRequiredDocuments(
    claimDocuments.map((d) => ({
      name: d.name,
      isRequired: d.isRequired,
      hasFile: d.files.length > 0,
      locked: !!d.specialUpload?.locked,
    }))
  );
  const pusatCompletableNames = claimDocuments
    .filter((d) => d.mayPusatComplete)
    .map((d) => d.name);
  const sendToPusatMissingDocs = nextCycleMissingDocs ?? missingDocuments.cabang;
  // Dokumen opsional yang belum ada filenya: pengingat di dialog Teruskan ke
  // Finance dan Submit Klaim, tidak menahan.
  const optionalDocsWithoutFile =
    nextCycleOptionalDocs ??
    claimDocuments.filter((d) => !d.isRequired && d.files.length === 0).map((d) => d.name);
  const isAtPusat = campaign.status === "pusat_review";
  // Fase 3: petugas Pusat efektif (atau admin) mengisi invoice dan meneruskan
  // klaim ke Finance. Akun Pusat lain tidak melihat tombolnya. Server
  // memeriksa ulang (forwardToFinanceError + fungsi forward_claim_to_finance).
  const canActAtPusat = isAtPusat && (pusatStage.isOfficer || isAdminOrSuperadmin);
  const canForwardToFinance = canActAtPusat && !claimActivityMissing;
  const [forwardOpen, setForwardOpen] = useState(false);
  // Fase 4: petugas Pusat (atau admin) mengembalikan klaim dengan catatan;
  // akun yang mengirim klaim (atau admin) menariknya kembali. Keduanya hanya
  // selama Menunggu Pusat dan memulihkan status semula. Server memeriksa ulang
  // (returnToCabangError / withdrawFromPusatError + fungsi database 091).
  const canReturnToCabang = canActAtPusat;
  const isClaimSender = !!campaign.claim_submitted_by && campaign.claim_submitted_by === userId;
  const canWithdrawFromPusat =
    isAtPusat &&
    (isAdminOrSuperadmin || (userRole === "distributor" && distributorCanAct && isClaimSender));
  const [returnOpen, setReturnOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  // Fase 5: klaim yang sudah diteruskan lewat Pusat hanya dapat ditarik
  // petugas Pusat (atau admin), selama Finance belum menyetujuinya. Cabang
  // tidak lagi punya Batalkan Klaim di sini. Server memeriksa ulang
  // (pullBackToPusatError + fungsi pull_claim_back_to_pusat).
  const isForwardedViaPusat = !isNational && isPusatRouteClaim(campaign);
  const canPullBackToPusat =
    isForwardedViaPusat && (pusatStage.isOfficer || isAdminOrSuperadmin);
  const [pullBackOpen, setPullBackOpen] = useState(false);
  // Catatan pengembalian terakhir: tampil sampai klaim dikirim ulang ke Pusat
  // (trigger mengosongkannya saat masuk Menunggu Pusat).
  const pusatReturnNote =
    !isAtPusat && SEND_TO_PUSAT_STATUSES.includes(campaign.status)
      ? campaign.pusat_return_note?.trim() || null
      : null;
  const lastPusatReturn = pusatReturnNote
    ? claimEvents.reduce<ClaimEventWithActor | null>(
        (latest, e) =>
          e.action === "returned_to_cabang" && (!latest || e.created_at > latest.created_at)
            ? e
            : latest,
        null
      )
    : null;

  // Fase 7: di perusahaan tanpa petugas Pusat, cabang mengajukan klaim langsung
  // ke Finance dari Disetujui, Berjalan, atau Dibayar dengan invoice — tanpa
  // menunggu realisasi Finance. SKP induk nasional tidak menerima klaim
  // langsung. Server memeriksa ulang (submitClaimDirectError + fungsi
  // submit_claim_direct).
  const canSubmitKlaim =
    ["distributor", "admin", "superadmin"].includes(userRole) &&
    distributorCanAct &&
    !isNational &&
    !pusatStage.applies &&
    !claimActivityMissing &&
    SUBMIT_DIRECT_STATUSES.includes(campaign.status);

  // Fase 7: invoice klaim yang sedang di Finance diperbaiki pemiliknya — petugas
  // Pusat pada klaim jalur Pusat, pemegang klaim pada klaim tanpa tahap Pusat
  // (atau bila petugas Pusatnya sudah tidak ada). Admin selalu boleh. Server
  // memeriksa ulang (updateClaimInvoiceError + fungsi update_claim_invoice).
  const invoiceOwner = claimInvoiceOwner(campaign, pusatStage.applies ? ["officer"] : []);
  const canEditInvoice =
    campaign.status === "claim_submitted" &&
    (isAdminOrSuperadmin ||
      (invoiceOwner === "pusat"
        ? pusatStage.isOfficer
        : userRole === "distributor" && distributorCanAct && isClaimSender));

  const canCancelKlaim =
    ["distributor", "admin", "superadmin"].includes(userRole) &&
    distributorCanAct &&
    !holderLocked &&
    // Klaim jalur Pusat ditarik lewat Tarik ke Pusat, bukan dibatalkan.
    !isForwardedViaPusat &&
    campaign.status === "claim_submitted";

  const canApproveClaim =
    ["finance", "admin", "superadmin"].includes(userRole) &&
    campaign.status === "claim_submitted";

  // Gate for the Approve Klaim button: every item (documents + nominal) must
  // be accepted, except optional documents that don't hold it up. An empty
  // list also isn't "ready" — it means the per-item rows haven't been created
  // yet for this claim (mirrors the server-side check in approveClaimAction).
  const approveClaimReady = claimApprovalReady(
    claimApprovalItems(claimDocuments, claimAmountVerification)
  );

  const canMarkReadyToPay =
    ["finance", "admin", "superadmin"].includes(userRole) &&
    campaign.status === "claim_verified";

  // Finance must walk the full verification flow; admin/superadmin keep the
  // shortcut from claim_submitted/claim_verified for claims that predate it.
  const canMarkPaid =
    userRole === "finance"
      ? campaign.status === "ready_to_pay"
      : ["admin", "superadmin"].includes(userRole) &&
        ["claim_submitted", "claim_verified", "ready_to_pay"].includes(
          campaign.status
        );

  const canMarkCompleted =
    ["finance", "admin", "superadmin"].includes(userRole) &&
    campaign.status === "paid";

  const PDF_ELIGIBLE_STATUSES = [
    "approved", "ongoing", "pusat_review", "claim_submitted", "claim_verified", "ready_to_pay", "paid", "completed",
  ] as const;
  const canDownloadPdf = PDF_ELIGIBLE_STATUSES.includes(
    campaign.status as (typeof PDF_ELIGIBLE_STATUSES)[number]
  );

  const showRealizationsSection =
    canAddRealization ||
    canSubmitKlaim ||
    canSendToPusat ||
    canCancelKlaim ||
    canApproveClaim ||
    canMarkReadyToPay ||
    canMarkPaid ||
    canMarkCompleted ||
    realizations.length > 0;

  const initialFormData = {
    id: campaign.id,
    name: campaign.name,
    department_id: campaign.department_id,
    brand_id: campaign.brand_id,
    region_id: campaign.region_id,
    channel_id: campaign.channel_id ?? "",
    promotion_category_id: campaign.promotion_category_id ?? "",
    claim_activity_id: campaign.claim_activity_id ?? "",
    action_approval_id: campaign.action_approval_id ?? "",
    vendor_id: campaign.vendor_id ?? "",
    distributor_id: campaign.distributor_id ?? "",
    store_id: campaign.store_id ?? "",
    objective: campaign.objective ?? "",
    mechanism: campaign.mechanism ?? "",
    avg_sales_3months: campaign.avg_sales_3months ? String(campaign.avg_sales_3months) : "",
    requested_budget: campaign.requested_budget ? String(campaign.requested_budget) : "",
    sales_projection: campaign.sales_projection ? String(campaign.sales_projection) : "",
    start_date: campaign.start_date ?? "",
    end_date: campaign.end_date ?? "",
    is_national: !!campaign.is_national,
    claim_deadline: campaign.claim_deadline ?? "",
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link href="/campaigns">
            <Button variant="outline" size="sm" className="h-8 w-8 p-0">
              <ChevronLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-bold text-slate-100">
                {campaign.name}
              </h1>
              <span
                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusCfg.className}`}
              >
                {statusCfg.label}
              </span>
              {isNational && (
                <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-2.5 py-0.5 text-xs font-medium text-violet-300">
                  <Globe className="h-3 w-3" />
                  Nasional
                </span>
              )}
              {isNationalChild && (
                <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-2.5 py-0.5 text-xs font-medium text-violet-300">
                  <Globe className="h-3 w-3" />
                  Klaim Nasional
                </span>
              )}
            </div>
            <p className="text-sm text-slate-500 mt-0.5">
              Dibuat {formatDate(campaign.created_at)}
              {campaign.submitted_at
                ? ` · Diajukan ${formatDate(campaign.submitted_at)}`
                : ""}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {canCreateChildClaim && myOpenChildClaim && (
            <Button asChild size="sm" variant="outline">
              <Link href={`/campaigns/${myOpenChildClaim.id}`}>
                <Receipt className="h-4 w-4" />
                Buka Klaim Saya{myOpenChildClaim.skp_number ? ` (${myOpenChildClaim.skp_number})` : ""}
              </Link>
            </Button>
          )}
          {canCreateChildClaim && (
            <Button
              size="sm"
              onClick={handleCreateChildClaim}
              disabled={isCreatingClaim || !!myOpenChildClaim}
              title={
                myOpenChildClaim
                  ? "Selesaikan atau batalkan klaim Anda yang belum diajukan sebelum membuat klaim baru"
                  : undefined
              }
            >
              {isCreatingClaim ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              Buat Klaim
            </Button>
          )}
          {canCancelChildClaim && (
            <Button size="sm" variant="outline" onClick={() => setCancelChildOpen(true)}>
              <XCircle className="h-4 w-4" />
              Batalkan Klaim
            </Button>
          )}
          {canMakeNational && (
            <Button size="sm" variant="outline" onClick={() => setNationalDialog("make")}>
              <Globe className="h-4 w-4" />
              Jadikan Nasional
            </Button>
          )}
          {canUnmakeNational && (
            <Button size="sm" variant="outline" onClick={() => setNationalDialog("unmake")}>
              <Globe className="h-4 w-4" />
              Batalkan Nasional
            </Button>
          )}
          {canSetClaimDeadline && (
            <Button size="sm" variant="outline" onClick={() => setDeadlineOpen(true)}>
              <CalendarClock className="h-4 w-4" />
              Batas Klaim
            </Button>
          )}
          {canCloseNational && (
            <Button size="sm" variant="outline" onClick={() => setCloseDialog("close")}>
              <Lock className="h-4 w-4" />
              Tutup SKP Nasional
            </Button>
          )}
          {canReopenNational && (
            <Button size="sm" variant="outline" onClick={() => setCloseDialog("reopen")}>
              <LockOpen className="h-4 w-4" />
              Buka Kembali
            </Button>
          )}
          {canDownloadPdf && (
            <Button asChild size="sm" variant="outline">
              <a href={`/api/skp-pdf/${campaign.id}`} download>
                <Download className="h-4 w-4" />
                Download PDF
              </a>
            </Button>
          )}
          {isEditable && (
            <Button size="sm" onClick={() => setEditOpen(true)}>
              <Pencil className="h-4 w-4" />
              Edit SKP
            </Button>
          )}
        </div>
      </div>

      {/* SKP induk nasional: berlaku untuk semua distributor, tanpa aksi klaim langsung */}
      {isNational && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-5 py-3 flex items-start gap-3">
          <Globe className="h-4 w-4 text-violet-300 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-violet-200">SKP Nasional</p>
            <p className="text-xs text-violet-300/80 mt-0.5">
              {userRole === "distributor"
                ? canCreateChildClaim
                  ? myOpenChildClaim
                    ? "SKP ini berlaku untuk semua distributor. Selesaikan atau batalkan klaim Anda yang belum diajukan (tombol \"Buka Klaim Saya\") sebelum membuat klaim baru — tombol \"Buat Klaim\" aktif lagi setelah klaim itu diajukan atau dibatalkan."
                    : "SKP ini berlaku untuk semua distributor. Untuk menagih, tekan \"Buat Klaim\": Marmot membuat klaim milik akun Anda, tempat Anda mengunggah dokumen, mengisi checklist, dan mengajukan nominal."
                  : "SKP ini berlaku untuk semua distributor. Anda dapat membaca ketentuan dan mengunduh PDF-nya tanpa tanda terima; realisasi, checklist, dan dokumen klaim tidak dicatat langsung di SKP ini."
                : "SKP ini terlihat oleh semua akun distributor di semua perusahaan dan region. Realisasi, checklist, dokumen klaim, dan tanda terima tidak dicatat di SKP ini — aktivitas klaim dilakukan di klaim turunan per akun distributor."}
            </p>
            {nationalClaimDeadline && (
              <p className="text-xs mt-1.5 text-violet-200">
                Batas klaim:{" "}
                <span className="font-medium">{formatDate(nationalClaimDeadline.date)}</span>
                {nationalClaimDeadline.passed && (
                  <span className="font-medium text-amber-300"> · Batas klaim terlewat</span>
                )}
                {nationalClaimDeadline.passed && canCreateChildClaim
                  ? " — Anda tetap dapat membuat dan mengajukan klaim."
                  : ""}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Induk sudah ditutup admin (Fase 7): tidak ada klaim baru, klaim berjalan tetap diproses */}
      {isNationalClosed && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-5 py-3 flex items-start gap-3">
          <Lock className="h-4 w-4 text-amber-300 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-amber-200">SKP Nasional ini sudah ditutup</p>
            <p className="text-xs text-amber-300/80 mt-0.5">
              {userRole === "distributor"
                ? "Klaim baru tidak dapat dibuat lagi. Klaim Anda yang sudah dibuat tetap diproses sampai selesai."
                : campaign.status === "completed"
                  ? `Ditutup ${formatDate(campaign.national_closed_at!)}. Semua klaim turunannya sudah Selesai atau Dibatalkan, jadi SKP ini berstatus Selesai.`
                  : `Ditutup ${formatDate(campaign.national_closed_at!)}: tidak menerima klaim turunan baru. Klaim yang berjalan tetap diproses, dan SKP ini otomatis berstatus Selesai begitu semuanya Selesai atau Dibatalkan.`}
            </p>
          </div>
        </div>
      )}

      {/* Induk dibuka distributor: klaim turunan milik akun ini (Fase 3) */}
      {isNational && userRole === "distributor" && myChildClaims.length > 0 && (
        <div className="rounded-xl border border-white/8 bg-white/2 p-6">
          <h2 className="text-sm font-semibold text-slate-300 mb-1 uppercase tracking-wider">
            Klaim Saya
          </h2>
          <p className="text-xs text-slate-500 mb-3">
            Klaim akun Anda atas SKP Nasional ini. Klaim akun lain tidak ditampilkan.
          </p>
          <ul className="divide-y divide-white/8">
            {myChildClaims.map((claim) => {
              const cfg = getStatusConfig(claim.status, { isChildClaim: true });
              return (
                <li
                  key={claim.id}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5"
                >
                  <div className="min-w-0">
                    <Link
                      href={`/campaigns/${claim.id}`}
                      className="font-mono text-sm font-medium text-emerald-300 hover:text-emerald-200 hover:underline underline-offset-2"
                    >
                      {claim.skp_number ?? "Klaim tanpa nomor"}
                    </Link>
                    <p className="text-xs text-slate-500">
                      Dibuat {formatDate(claim.created_at)}
                      {claim.claim_amount != null
                        ? ` · Nominal klaim ${formatIDR(claim.claim_amount)}`
                        : ""}
                    </p>
                  </div>
                  <span
                    className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${cfg.className}`}
                  >
                    {cfg.label}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Klaim turunan yang dibatalkan: jejaknya tetap ada, tanpa aksi (Fase 3) */}
      {isCancelledChild && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-5 py-3 flex items-start gap-3">
          <XCircle className="h-4 w-4 text-rose-300 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-rose-200">Klaim ini sudah dibatalkan</p>
            <p className="text-xs text-rose-300/80 mt-0.5">
              Dokumen dan checklist yang sudah diisi tetap tersimpan, tetapi klaim ini tidak
              dapat dilanjutkan.
              {userRole === "distributor"
                ? " Untuk menagih, buat klaim baru dari SKP Nasional induknya."
                : ""}
            </p>
          </div>
        </div>
      )}

      {/* Klaim turunan: tautan ke SKP induk, No surat induk, dan pemilik */}
      {isNationalChild && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 px-5 py-3 flex items-start gap-3">
          <Globe className="h-4 w-4 text-violet-300 mt-0.5 flex-shrink-0" />
          <div className="min-w-0">
            <p className="text-sm font-medium text-violet-200">
              Klaim atas SKP Nasional
              {claimOwnerName ? ` — milik ${claimOwnerName}` : ""}
            </p>
            <p className="text-xs text-violet-300/80 mt-0.5">
              {nationalParent ? (
                <>
                  SKP induk:{" "}
                  <Link
                    href={`/campaigns/${nationalParent.id}`}
                    className="font-medium text-violet-200 underline underline-offset-2 hover:text-white"
                  >
                    {nationalParent.name}
                  </Link>
                  {nationalParent.skp_number ? ` · No. SKP ${nationalParent.skp_number}` : ""}
                  {nationalParent.reference_number
                    ? ` · No surat ${nationalParent.reference_number}`
                    : ""}
                  .{" "}
                </>
              ) : (
                "SKP induk tidak dapat ditampilkan untuk akun Anda. "
              )}
              {isCancelledChild || distributorReadOnly
                ? ""
                : userRole === "distributor"
                  ? "Unggah dokumen dan isi checklist di sini, lalu ajukan klaim Anda. Klaim ini tidak memakai tanda terima."
                  : "Alur klaim berjalan di sini seperti SKP biasa. Nilai SKP dan komitmen budget hanya ada di SKP induk."}
            </p>
            {nationalClaimDeadline && !isCancelledChild && (
              <p className="text-xs mt-1.5 text-violet-200">
                Batas klaim:{" "}
                <span className="font-medium">{formatDate(nationalClaimDeadline.date)}</span>
                {nationalClaimDeadline.passed && (
                  <span className="font-medium text-amber-300"> · Batas klaim terlewat</span>
                )}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Klaim terlambat (Fase 7): keterangan untuk Finance/admin, tidak memblokir */}
      {showSubmittedLateNotice && nationalClaimDeadline && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-5 py-3 flex items-start gap-3">
          <CalendarClock className="h-4 w-4 text-amber-300 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-amber-200">Diajukan setelah batas klaim</p>
            <p className="text-xs text-amber-300/80 mt-0.5">
              Klaim ini diajukan
              {campaign.claim_submitted_at ? ` ${formatDate(campaign.claim_submitted_at)}` : ""},
              setelah batas klaim SKP induk ({formatDate(nationalClaimDeadline.date)}). Batas klaim
              hanya pengingat — klaim tetap dapat diverifikasi.
            </p>
          </div>
        </div>
      )}

      {/* Hanya lihat: akun pusat memantau klaim turunan akun lain (Fase 4) */}
      {distributorReadOnly && isNationalChild && !isChildClaimOwner && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-5 py-3 flex items-start gap-3">
          <Eye className="h-4 w-4 text-sky-300 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-sky-200">
              Hanya lihat — klaim milik {claimOwnerName ?? "akun lain"}
            </p>
            <p className="text-xs text-sky-300/80 mt-0.5">
              Klaim ini dikerjakan oleh akun pemiliknya
              {campaign.distributor?.name ? ` (${campaign.distributor.name})` : ""}; tombol aksi
              disembunyikan.
            </p>
          </div>
        </div>
      )}

      {/* Kelebihan klaim SKP nasional (Fase 5): peringatan saja, tidak memblokir */}
      {showOverClaimWarning && nationalBudget && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-5 py-3 flex items-start gap-3">
          <TriangleAlert className="h-4 w-4 text-rose-400 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-semibold text-rose-300">
              Total klaim melebihi nilai SKP Nasional sebesar {formatIDR(nationalBudget.excess)}
            </p>
            <p className="text-xs text-rose-200/80 mt-0.5">
              Nilai SKP{isNationalChild ? " induk" : ""} {formatIDR(nationalBudget.skpValue)} ·
              total klaim diajukan {formatIDR(nationalBudget.totalClaimed)}
              {isNationalChild ? " (termasuk klaim ini)" : ""} · selisih{" "}
              {formatIDR(nationalBudget.excess)}.{" "}
              {isNationalChild
                ? "Klaim ini tetap dapat disetujui — Anda juga dapat meminta revisi nominal atau menahannya."
                : "Klaim turunan tetap dapat diproses — periksa rinciannya di tabel Klaim Turunan."}
            </p>
          </div>
        </div>
      )}

      {/* Hanya lihat: Pusat perusahaan induk melihat SKP anak perusahaan */}
      {distributorReadOnly && !isNational && !isNationalChild && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-5 py-3 flex items-start gap-3">
          <Eye className="h-4 w-4 text-sky-300 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-sky-200">Hanya lihat — SKP anak perusahaan</p>
            <p className="text-xs text-sky-300/80 mt-0.5">
              SKP ini milik {campaign.distributor?.name ?? "anak perusahaan"}. Tanggung jawab
              klaim tetap di perusahaan tersebut; tombol aksi disembunyikan.
            </p>
          </div>
        </div>
      )}

      {/* Fase 9: rekan yang bukan pemegang klaim — lihat saja selama klaim diajukan */}
      {showHolderNotice && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-5 py-3 flex items-start gap-3">
          <Lock className="h-4 w-4 text-amber-300 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-amber-200">
              Klaim dipegang oleh {claimHolderName ?? "akun lain"}
            </p>
            <p className="text-xs text-amber-300/80 mt-0.5">
              Hanya pemegang klaim yang dapat membatalkan, mengubah nominal, atau mengupload
              dokumen revisi. Anda tetap dapat melihat status, dokumen, dan catatan revisi Finance.
              {pusatCompletableNames.length > 0 &&
                ` Sebagai petugas Pusat Anda juga dapat memperbaiki ${pusatCompletableNames.join(" dan ")} saat Finance memintanya direvisi.`}{" "}
              Hubungi admin Marmot jika pemegang klaim perlu dialihkan.
            </p>
          </div>
        </div>
      )}

      {/* Aktivitas Klaim Fase 6: daftar dokumennya belum diketahui */}
      {claimActivityMissing && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-5 py-3 flex items-start gap-3">
          <TriangleAlert className="h-4 w-4 text-rose-400 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-semibold text-rose-300">
              {CLAIM_FLOW_MESSAGES.activityMissing}
            </p>
            <p className="text-xs text-rose-200/80 mt-0.5">
              Daftar dokumen klaim mengikuti Aktivitas Klaim. Klaim belum bisa dikirim sampai
              admin mengisinya.
            </p>
          </div>
        </div>
      )}

      {/* Alur Klaim via Pusat Fase 2: klaim sedang di Pusat distributor */}
      {isAtPusat && (
        <div className="rounded-xl border border-yellow-500/30 bg-yellow-500/10 px-5 py-3 flex items-start gap-3">
          <Clock className="h-4 w-4 text-yellow-300 mt-0.5 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-yellow-200">
              Menunggu Pusat
              {claimHolderName ? ` — dikirim oleh ${claimHolderName}` : ""}
            </p>
            <p className="text-xs text-yellow-300/80 mt-0.5">
              {pusatStage.isOfficer
                ? `Klaim ini menunggu Anda. ${
                    missingDocuments.pusat.length > 0
                      ? `Unggah ${missingDocuments.pusat.join(", ")} di checklist dokumen di bawah, lalu isi`
                      : "Dokumen Pusat yang wajib sudah lengkap. Isi"
                  } invoice dan teruskan ke Finance. ${
                    pusatCompletableNames.length > 0
                      ? `Dokumen cabang terkunci, kecuali ${pusatCompletableNames.join(" dan ")} yang boleh Anda lengkapi.`
                      : "Dokumen cabang terkunci selama klaim di tahap Pusat."
                  }`
                : isAdminOrSuperadmin
                  ? "Klaim sedang di Pusat distributor dan belum sampai ke Finance. Sebagai admin Anda dapat meneruskan, mengembalikan, atau menariknya atas nama Pusat / cabang."
                : canWithdrawFromPusat
                  ? "Klaim sudah dikirim ke Pusat. Dokumen klaim tidak dapat diubah sampai Pusat meneruskannya ke Finance atau mengembalikannya. Perlu memperbaiki sesuatu? Tarik kembali klaim ini, perbaiki, lalu kirim ulang."
                : userRole === "distributor"
                  ? "Klaim sudah dikirim ke Pusat. Dokumen klaim tidak dapat diubah sampai Pusat meneruskannya ke Finance atau mengembalikannya."
                  : "Klaim sedang di Pusat distributor dan belum sampai ke Finance. Belum ada yang perlu dikerjakan di tahap ini."}
            </p>
          </div>
          {(canForwardToFinance || canReturnToCabang || canWithdrawFromPusat) && (
            <div className="flex flex-shrink-0 flex-wrap justify-end gap-2">
              {canWithdrawFromPusat && (
                <Button size="sm" variant="outline" onClick={() => setWithdrawOpen(true)}>
                  <Undo2 className="h-4 w-4" />
                  Tarik Kembali
                </Button>
              )}
              {canReturnToCabang && (
                <Button size="sm" variant="outline" onClick={() => setReturnOpen(true)}>
                  <Undo2 className="h-4 w-4" />
                  Kembalikan ke Cabang
                </Button>
              )}
              {canForwardToFinance && (
                <Button size="sm" onClick={() => setForwardOpen(true)}>
                  <Send className="h-4 w-4" />
                  Teruskan ke Finance
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {canReturnToCabang && (
        <ReturnToCabangDialog
          campaignId={campaign.id}
          senderName={claimHolderName}
          open={returnOpen}
          onOpenChange={setReturnOpen}
        />
      )}
      {canWithdrawFromPusat && (
        <WithdrawFromPusatDialog
          campaignId={campaign.id}
          open={withdrawOpen}
          onOpenChange={setWithdrawOpen}
        />
      )}

      {/* Alur Klaim via Pusat Fase 5: klaim sudah diteruskan Pusat ke Finance.
          Petugas Pusat / admin dapat menariknya; cabang diberi tahu kenapa
          tidak ada tombol batal. Finance dan peran lain tidak perlu banner. */}
      {isForwardedViaPusat && (canPullBackToPusat || userRole === "distributor") && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-5 py-3 flex items-start gap-3">
          <Send className="h-4 w-4 text-sky-300 mt-0.5 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-sky-200">Klaim sudah diteruskan ke Finance</p>
            <p className="text-xs text-sky-300/80 mt-0.5">
              {canPullBackToPusat
                ? "Perlu memperbaiki invoice atau dokumen Pusat? Tarik klaim ini ke Pusat selama Finance belum menyetujuinya, perbaiki, lalu teruskan lagi."
                : "Klaim sedang diverifikasi Finance. Setelah diteruskan, hanya petugas Pusat yang dapat menarik klaim ini kembali — hubungi Pusat bila ada yang perlu diperbaiki."}
            </p>
          </div>
          {canPullBackToPusat && (
            <Button
              size="sm"
              variant="outline"
              className="flex-shrink-0"
              onClick={() => setPullBackOpen(true)}
            >
              <Undo2 className="h-4 w-4" />
              Tarik ke Pusat
            </Button>
          )}
        </div>
      )}
      {canPullBackToPusat && (
        <PullBackToPusatDialog
          campaignId={campaign.id}
          open={pullBackOpen}
          onOpenChange={setPullBackOpen}
        />
      )}

      {/* Alur Klaim via Pusat Fase 4: klaim dikembalikan Pusat — catatannya
          tampil sampai klaim dikirim ulang */}
      {pusatReturnNote && (
        <div className="rounded-xl border border-yellow-500/40 bg-yellow-500/10 px-5 py-3 flex items-start gap-3">
          <Undo2 className="h-4 w-4 text-yellow-300 mt-0.5 flex-shrink-0" />
          <div className="min-w-0">
            <p className="text-sm font-medium text-yellow-200">
              Klaim dikembalikan Pusat
              {lastPusatReturn?.actor?.full_name ? ` — oleh ${lastPusatReturn.actor.full_name}` : ""}
              {lastPusatReturn ? ` · ${formatDate(lastPusatReturn.created_at)}` : ""}
            </p>
            <p className="text-sm text-yellow-100 mt-1 whitespace-pre-wrap break-words">
              {pusatReturnNote}
            </p>
            <p className="text-xs text-yellow-300/80 mt-1.5">
              {canSendToPusat
                ? "Perbaiki sesuai catatan di atas, lalu tekan Kirim ke Pusat lagi. Catatan ini hilang setelah klaim dikirim ulang."
                : "Catatan ini hilang setelah klaim dikirim ulang ke Pusat."}
            </p>
          </div>
        </div>
      )}
      {canForwardToFinance && (
        <ForwardToFinanceDialog
          campaignId={campaign.id}
          draft={claimInvoiceDraft}
          requestedBudget={campaign.requested_budget}
          missingBranchDocs={missingDocuments.cabang}
          optionalDocs={optionalDocsWithoutFile}
          missingPusatDocs={missingDocuments.pusat}
          open={forwardOpen}
          onOpenChange={setForwardOpen}
        />
      )}

      {/* SKP Number & AA Reference */}
      <div className="rounded-xl border border-white/8 bg-white/2 px-6 py-4 flex flex-wrap gap-8">
        <div>
          <p className="text-xs text-slate-500 mb-0.5">Nomor SKP</p>
          <p className={`text-xl font-bold font-mono tracking-wide ${campaign.skp_number ? "text-emerald-300" : "text-slate-600"}`}>
            {campaign.skp_number ?? "—"}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500 mb-0.5">Nomor AA Reference</p>
          <p className={`text-sm font-semibold ${campaign.aa_reference_number ? "text-slate-200" : "text-slate-600"}`}>
            {campaign.aa_reference_number ?? "—"}
          </p>
        </div>
      </div>

      {/* AA budget info for approvers (all levels, informational — never blocks) */}
      {aaBudgetInfo && (
        <div
          className={`rounded-xl border p-6 ${
            aaBudgetInfo.exceeded
              ? "border-rose-500/30 bg-rose-500/10"
              : "border-white/8 bg-white/2"
          }`}
        >
          <h2 className="text-sm font-semibold text-slate-300 mb-3 uppercase tracking-wider">
            Budget Action Approval
          </h2>
          <dl>
            <DetailRow label="AA" value={campaign.action_approval?.name} />
            <DetailRow
              label="Sisa Budget AA Saat Ini"
              value={
                <span
                  className={`font-semibold ${
                    aaBudgetInfo.remaining < 0
                      ? "text-rose-400"
                      : "text-emerald-400"
                  }`}
                >
                  {formatIDR(aaBudgetInfo.remaining)}
                </span>
              }
            />
          </dl>
          {aaBudgetInfo.exceeded && (
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-4">
              <TriangleAlert className="h-4 w-4 text-rose-400 mt-0.5 flex-shrink-0" />
              <div>
                <p className="text-sm font-semibold text-rose-400">
                  Budget yang diajukan melebihi sisa budget AA sebesar{" "}
                  {formatIDR(aaBudgetInfo.shortfall)}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  Persetujuan tetap dapat dilakukan — pastikan Anda menyetujui
                  dengan sadar konsekuensinya.
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Rejection notice */}
      {campaign.status === "rejected" &&
        (() => {
          const latestRejection = [...approvalHistory]
            .reverse()
            .find((h) => h.action === "rejected");
          return (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-4">
              <p className="text-sm font-semibold text-rose-400 mb-1">
                SKP Ditolak
              </p>
              {latestRejection?.comment ? (
                <p className="text-sm text-slate-300 mb-2">
                  &ldquo;{latestRejection.comment}&rdquo;
                </p>
              ) : null}
              <p className="text-xs text-slate-500">
                {latestRejection
                  ? `Ditolak oleh ${latestRejection.actor?.full_name ?? "—"} · ${formatDate(latestRejection.created_at)}`
                  : "Edit dan ajukan kembali untuk diproses ulang."}
              </p>
            </div>
          );
        })()}

      {/* Basic info */}
      <div className="rounded-xl border border-white/8 bg-white/2 p-6">
        <h2 className="text-sm font-semibold text-slate-300 mb-3 uppercase tracking-wider">
          Info Dasar
        </h2>
        <dl>
          <DetailRow label="Nama SKP" value={campaign.name} />
          <DetailRow label="Departemen" value={campaign.department?.name} />
          <DetailRow label="Brand" value={campaign.brand?.name} />
          <DetailRow label="Region" value={campaign.region?.name} />
        </dl>
      </div>

      {/* SKP details */}
      <div className="rounded-xl border border-white/8 bg-white/2 p-6">
        <h2 className="text-sm font-semibold text-slate-300 mb-3 uppercase tracking-wider">
          Detail SKP
        </h2>
        <dl>
          <DetailRow label="Channel" value={campaign.channel?.name} />
          <DetailRow
            label="Kategori Promosi"
            value={
              campaign.promotion_category
                ? `[${campaign.promotion_category.account_code}] ${campaign.promotion_category.name}`
                : null
            }
          />
          <DetailRow
            label="Aktivitas Klaim"
            value={
              canChangeClaimActivity ? (
                <div className="flex flex-wrap items-center gap-3">
                  <span>{campaign.claim_activity?.name ?? "—"}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setChangeActivityOpen(true)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Ubah Aktivitas
                  </Button>
                </div>
              ) : (
                campaign.claim_activity?.name
              )
            }
          />
          <DetailRow label="AA" value={campaign.action_approval?.name} />
          <DetailRow label="Vendor" value={campaign.vendor?.name} />
          <DetailRow
            label="Distributor"
            value={isNational ? "Semua distributor (SKP Nasional)" : campaign.distributor?.name}
          />
          {campaign.distributor_id && (
            <DetailRow
              label="Depo"
              value={
                attachedDepots && (
                  <div className="flex flex-wrap items-center gap-3">
                    <span>{campaignDepotLabel(attachedDepots.map((d) => d.name))}</span>
                    {canChangeDepots && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setChangeDepotsOpen(true)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Ubah Depo
                      </Button>
                    )}
                  </div>
                )
              }
            />
          )}
          {isNationalChild && (
            <DetailRow
              label="Pemilik Klaim"
              value={
                <div className="flex flex-wrap items-center gap-3">
                  <span>{claimOwnerName ?? "—"}</span>
                  {canTransferChildOwner && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setTransferOwnerOpen(true)}
                    >
                      <ArrowLeftRight className="h-3.5 w-3.5" />
                      Alihkan kepemilikan
                    </Button>
                  )}
                </div>
              }
            />
          )}
          {(campaign.claim_submitted_by || canTransferHolder) && (
            <DetailRow
              label="Pemegang Klaim"
              value={
                <div className="flex flex-wrap items-center gap-3">
                  <span>{claimHolderName ?? "—"}</span>
                  {canTransferHolder && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setTransferHolderOpen(true)}
                    >
                      <ArrowLeftRight className="h-3.5 w-3.5" />
                      Alihkan pemegang klaim
                    </Button>
                  )}
                </div>
              }
            />
          )}
          <DetailRow label="Objective" value={campaign.objective} />
          <DetailRow label="Mekanisme" value={campaign.mechanism || null} />
        </dl>
      </div>

      {/* Budget & period */}
      <div className="rounded-xl border border-white/8 bg-white/2 p-6">
        <h2 className="text-sm font-semibold text-slate-300 mb-3 uppercase tracking-wider">
          Budget & Periode
        </h2>
        <dl>
          {campaign.avg_sales_3months > 0 && (
            <DetailRow
              label="Rata-Rata Penjualan 3 Bln"
              value={formatIDR(campaign.avg_sales_3months)}
            />
          )}
          <DetailRow
            label="Budget Diajukan"
            value={
              isNationalChild ? (
                <span className="text-slate-400">Mengikuti SKP induk (nilai klaim ini Rp0)</span>
              ) : (
                <span className="font-semibold text-emerald-400">
                  {formatIDR(campaign.requested_budget)}
                </span>
              )
            }
          />
          {campaign.sales_projection > 0 && (
            <DetailRow
              label="Sales Projection"
              value={formatIDR(campaign.sales_projection)}
            />
          )}
          {campaign.sales_projection > 0 && campaign.requested_budget > 0 && (
            <DetailRow
              label="Cost Ratio"
              value={
                <span className="font-semibold text-slate-200">
                  {(
                    (campaign.requested_budget / campaign.sales_projection) *
                    100
                  ).toFixed(1)}
                  %
                </span>
              }
            />
          )}
          {!hideParentSpend && (
            <DetailRow
              label={isNational ? "Total Realisasi (semua klaim)" : "Total Realisasi"}
              value={formatIDR(campaign.actual_spent)}
            />
          )}
          {claimInvoice && (
            <DetailRow
              label="Invoice"
              value={`${claimInvoice.number} · ${formatDate(claimInvoice.date)}`}
            />
          )}
          {campaign.claim_amount != null && (
            <DetailRow
              label={claimInvoice ? CLAIM_INVOICE_ITEM_LABEL : "Nominal Klaim"}
              value={
                <span className="font-semibold text-amber-400">
                  {formatIDR(campaign.claim_amount)}
                </span>
              }
            />
          )}
          {campaign.paid_at != null && (
            <DetailRow
              label="Tanggal Bayar"
              value={
                <span className="font-semibold text-teal-400">
                  {formatDate(campaign.paid_at)}
                </span>
              }
            />
          )}
          {campaign.paid_note != null && campaign.paid_note !== "" && (
            <DetailRow label="Catatan Bayar" value={campaign.paid_note} />
          )}
          {!hideParentSpend && campaign.requested_budget > 0 && campaign.actual_spent > 0 && (
            <DetailRow
              label="Serapan Anggaran"
              value={
                <BudgetProgress
                  actualSpent={campaign.actual_spent}
                  requestedBudget={campaign.requested_budget}
                  showLabel
                  className="max-w-xs"
                />
              }
            />
          )}
          <DetailRow
            label="Periode"
            value={
              campaign.start_date && campaign.end_date
                ? `${formatDate(campaign.start_date)} — ${formatDate(campaign.end_date)}`
                : null
            }
          />
        </dl>
      </div>

      {/* Induk dibuka role internal: klaim turunan + ringkasan budget (Fase 5) */}
      {isNational && nationalBudget && (
        <NationalChildClaimsSection claims={nationalChildClaims} budget={nationalBudget} />
      )}

      {/* Realizations section */}
      {showRealizationsSection && (
        <RealizationsSection
          campaign={campaign}
          realizations={realizations}
          canAddRealization={canAddRealization}
          realizationFromInvoice={realizationFromInvoice}
          canSubmitKlaim={canSubmitKlaim}
          submitKlaimDraft={canSubmitKlaim ? claimInvoiceDraft : null}
          canSendToPusat={canSendToPusat}
          sendToPusatMissingDocs={sendToPusatMissingDocs}
          submitKlaimOptionalDocs={optionalDocsWithoutFile}
          canCancelKlaim={canCancelKlaim}
          canApproveClaim={canApproveClaim}
          approveClaimReady={approveClaimReady}
          canMarkReadyToPay={canMarkReadyToPay}
          canMarkPaid={canMarkPaid}
          canMarkCompleted={canMarkCompleted}
          unfulfilledClaimDocs={unfulfilledClaimDocs}
        />
      )}

      {/* Claim checklist */}
      {(claimDocuments.length > 0 || claimAmountVerification) && (
        <ClaimChecklistSection
          campaignId={campaign.id}
          campaignStatus={campaign.status}
          userRole={userRole}
          userId={userId}
          documents={claimDocuments}
          claimAmount={campaign.claim_amount}
          claimAmountVerification={claimAmountVerification}
          claimInvoice={claimInvoice}
          canEditInvoice={canEditInvoice}
          invoiceOwner={invoiceOwner}
          canAct={distributorCanAct && !holderLocked}
        />
      )}

      <OtherClaimDocumentsSection documents={otherClaimDocuments} />

      {/* Claim history */}
      {claimEvents.length > 0 && <ClaimHistorySection events={claimEvents} />}

      {depotChanges.length > 0 && <DepotChangesSection changes={depotChanges} />}

      {claimActivityChanges.length > 0 && (
        <ClaimActivityChangesSection changes={claimActivityChanges} />
      )}

      {canChangeClaimActivity && changeActivityOpen && (
        <ChangeClaimActivityDialog
          campaignId={campaign.id}
          options={claimActivityChangeOptions}
          currentId={campaign.claim_activity_id ?? ""}
          isNational={isNational}
          onClose={() => setChangeActivityOpen(false)}
        />
      )}

      {canChangeDepots && changeDepotsOpen && (
        <ChangeDepotsDialog
          campaignId={campaign.id}
          options={depotOptionsForCampaign(
            correctionDepots,
            campaign.distributor_id!,
            campaign.region_id,
            attachedDepots
          )}
          attachedIds={attachedDepots.map((d) => d.id)}
          onClose={() => setChangeDepotsOpen(false)}
        />
      )}

      {(canMakeNational || canUnmakeNational) && nationalDialog && (
        <NationalToggleDialog
          campaignId={campaign.id}
          mode={nationalDialog}
          distributorName={campaign.distributor?.name ?? null}
          regionName={campaign.region?.name ?? null}
          open
          onOpenChange={(o) => !o && setNationalDialog(null)}
        />
      )}

      {canSetClaimDeadline && deadlineOpen && (
        <ClaimDeadlineDialog
          campaignId={campaign.id}
          current={campaign.claim_deadline ?? null}
          open
          onOpenChange={(o) => !o && setDeadlineOpen(false)}
        />
      )}

      {(canCloseNational || canReopenNational) && closeDialog && (
        <NationalCloseDialog
          campaignId={campaign.id}
          mode={closeDialog}
          runningClaimCount={runningChildClaimCount}
          open
          onOpenChange={(o) => !o && setCloseDialog(null)}
        />
      )}

      {canCancelChildClaim && (
        <CancelChildClaimDialog
          campaignId={campaign.id}
          skpNumber={campaign.skp_number ?? null}
          isOwner={isChildClaimOwner}
          open={cancelChildOpen}
          onOpenChange={setCancelChildOpen}
        />
      )}

      {canTransferChildOwner && (
        <TransferChildOwnerDialog
          campaignId={campaign.id}
          currentOwnerName={claimOwnerName}
          movesHolder={campaign.status === "claim_submitted"}
          candidates={childOwnerCandidates}
          open={transferOwnerOpen}
          onOpenChange={setTransferOwnerOpen}
        />
      )}

      {canTransferHolder && (
        <TransferClaimHolderDialog
          campaignId={campaign.id}
          currentHolderName={claimHolderName}
          candidates={claimHolderCandidates}
          open={transferHolderOpen}
          onOpenChange={setTransferHolderOpen}
        />
      )}

      {/* Files */}
      {skpFiles.length > 0 && (
        <div className="rounded-xl border border-white/8 bg-white/2 p-6">
          <h2 className="text-sm font-semibold text-slate-300 mb-3 uppercase tracking-wider">
            Dokumen
          </h2>
          <ul className="space-y-2">
            {skpFiles.map((f) => (
              <li key={f.id}>
                <SignedFileLink fileId={f.id} fileName={f.file_name} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Klaim turunan: lampiran surat SKP induk */}
      {isNationalChild && nationalParentFiles.length > 0 && (
        <div className="rounded-xl border border-white/8 bg-white/2 p-6">
          <h2 className="text-sm font-semibold text-slate-300 mb-3 uppercase tracking-wider">
            Lampiran Surat SKP Induk
          </h2>
          <ul className="space-y-2">
            {nationalParentFiles.map((f) => (
              <li key={f.id}>
                <SignedFileLink fileId={f.id} fileName={f.file_name} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Distributor receipt history */}
      {distributorReceipts.length > 0 && (
        <div className="rounded-xl border border-white/8 bg-white/2 p-6">
          <h2 className="text-sm font-semibold text-slate-300 mb-4 uppercase tracking-wider">
            Riwayat Penerimaan
          </h2>
          <ol className="space-y-4">
            {distributorReceipts.map((receipt, idx) => (
              <li key={receipt.id} className="flex gap-3">
                <div className="flex flex-col items-center">
                  <div className="flex h-7 w-7 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10">
                    <PackageCheck className="h-3.5 w-3.5 text-emerald-400" />
                  </div>
                  {idx < distributorReceipts.length - 1 && (
                    <div className="w-px flex-1 bg-white/8 mt-1" />
                  )}
                </div>
                <div className="pb-4 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium text-slate-200">
                      Diterima
                    </span>
                    <span className="text-xs text-slate-500">·</span>
                    <span className="text-xs text-slate-400">
                      {receipt.receiver?.full_name ?? "—"}
                    </span>
                    <span className="text-xs text-slate-500">·</span>
                    <span className="text-xs text-slate-500">
                      {formatDate(receipt.received_at)}
                    </span>
                  </div>
                  {receipt.notes && (
                    <p className="mt-1 text-sm text-slate-400 italic">
                      &ldquo;{receipt.notes}&rdquo;
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* Approval history timeline */}
      {approvalHistory.length > 0 && (
        <div className="rounded-xl border border-white/8 bg-white/2 p-6">
          <h2 className="text-sm font-semibold text-slate-300 mb-4 uppercase tracking-wider">
            Riwayat Approval
          </h2>
          <ol className="space-y-4">
            {approvalHistory.map((entry, idx) => (
              <li key={entry.id} className="flex gap-3">
                <div className="flex flex-col items-center">
                  <div className="flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-white/4">
                    {actionIconMap[entry.action] ?? (
                      <Clock className="h-3.5 w-3.5 text-slate-400" />
                    )}
                  </div>
                  {idx < approvalHistory.length - 1 && (
                    <div className="w-px flex-1 bg-white/8 mt-1" />
                  )}
                </div>
                <div className="pb-4 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium text-slate-200">
                      {actionLabelMap[entry.action] ?? entry.action}
                    </span>
                    <span className="text-xs text-slate-500">·</span>
                    <span className="text-xs text-slate-500">
                      {entry.actor?.full_name ?? "—"}
                    </span>
                    <span className="text-xs text-slate-500">·</span>
                    <span className="text-xs text-slate-500">
                      {formatDate(entry.created_at)}
                    </span>
                  </div>
                  {(entry.signature_image || entry.signature_text) && (
                    <div className="mt-2 space-y-1">
                      {entry.signature_image ? (
                        <>
                          <p className="text-xs text-slate-500">Tanda tangan:</p>
                          <div className="inline-block rounded border border-white/10 bg-slate-900 p-1">
                            <img
                              src={entry.signature_image}
                              alt="Tanda tangan"
                              className="max-h-16 max-w-[200px] object-contain"
                            />
                          </div>
                          {entry.signature_text && (
                            <p className="text-xs text-slate-500 italic">
                              {entry.signature_text}
                            </p>
                          )}
                        </>
                      ) : (
                        <p className="text-xs text-slate-500">
                          Tanda tangan:{" "}
                          <span className="font-medium text-slate-300 italic">
                            {entry.signature_text}
                          </span>
                        </p>
                      )}
                    </div>
                  )}
                  {entry.comment && (
                    <p className="mt-1 text-sm text-slate-400 italic">
                      &ldquo;{entry.comment}&rdquo;
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* Edit modal — dipasang ulang tiap dibuka: isian form dibaca dari props
          hanya saat dipasang, jadi bila tetap terpasang, membuka lagi setelah
          menyimpan akan menampilkan (dan menyimpan) data lama. */}
      {isEditable && editOpen && (
        <CampaignFormModal
          open={editOpen}
          onOpenChange={setEditOpen}
          initialData={initialFormData}
          existingFiles={files}
          departments={departments}
          brands={brands}
          regions={regions}
          channels={channels}
          categories={categories}
          actionApprovals={actionApprovals}
          vendors={vendors}
          distributors={distributors}
          depots={depots}
          attachedDepots={attachedDepots}
          claimActivityOptions={claimActivityOptions}
          masterBudgets={masterBudgets}
          canMarkNational={isAdminOrSuperadmin}
        />
      )}
    </div>
  );
}
