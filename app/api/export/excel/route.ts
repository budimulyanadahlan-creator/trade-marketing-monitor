import { NextRequest, NextResponse } from "next/server";
import { depotExportText } from "@/lib/distributor-depots";
import { fetchAllRows } from "@/lib/fetch-all-rows";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import {
  buildNationalClaimSheetRows,
  hideNationalParentSpend,
  mergeChildRealizations,
  NATIONAL_CLAIM_SHEET_COL_WIDTHS,
  NATIONAL_CLAIM_SHEET_HEADERS,
  NATIONAL_CLAIM_SHEET_NAME,
} from "@/lib/national-skp-report";
import { DISTRIBUTOR_VISIBLE_CAMPAIGN_STATUSES } from "@/lib/campaign-status";
import * as XLSX from "xlsx";
import type { UserRole, CampaignStatus } from "@/types/database";

const ALLOWED_ROLES: UserRole[] = ["admin", "finance", "manager", "superadmin", "distributor"];

const STATUS_LABELS: Record<CampaignStatus, string> = {
  draft: "Draft",
  submitted: "Diajukan",
  approved_l1: "Disetujui L1",
  approved_l2: "Disetujui L2",
  approved_l3: "Disetujui L3",
  approved_l4: "Disetujui L4",
  approved: "Disetujui",
  rejected: "Ditolak",
  ongoing: "Berjalan",
  pusat_review: "Menunggu Pusat",
  claim_submitted: "Klaim Diajukan",
  claim_verified: "Terverifikasi",
  ready_to_pay: "Akan Segera Dibayar",
  paid: "Paid",
  completed: "Selesai",
  cancelled: "Dibatalkan",
};

// Escapes PostgREST filter-syntax reserved characters (`,` `.` `(` `)` `\`)
// so a raw search string can be safely embedded in an `.or()` filter value.
function escapeIlikeValue(value: string): string {
  return value.replace(/[\\,.()]/g, (c) => `\\${c}`);
}

function fmtDate(s: string | null): string {
  if (!s) return "";
  return new Date(s).toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

const CAMPAIGN_SELECT = `
  id, name, status, skp_number, aa_reference_number, reference_number,
  is_national, parent_campaign_id,
  requested_budget, actual_spent, sales_projection,
  mechanism, objective, store_id, start_date, end_date, submitted_at, created_at,
  department:departments(name),
  brand:brands(name),
  region:regions(name),
  channel:channels(name),
  promotion_category:promotion_categories(name, account_code),
  action_approval:action_approvals(name),
  vendor:vendors(name),
  distributor:distributors(name),
  campaign_depots(depot:distributor_depots(name)),
  realizations(invoice_number, amount, realization_date)
`;

// Klaim turunan SKP nasional untuk lembar "Klaim Nasional" dan untuk
// menggabungkan invoice realisasinya ke baris induk.
const NATIONAL_CHILD_SELECT = `
  id, parent_campaign_id, skp_number, child_seq, status, claim_amount, actual_spent,
  claim_owner_id,
  distributor:distributors(name),
  campaign_depots(depot:distributor_depots(name)),
  region:regions(name),
  realizations(invoice_number, amount, realization_date)
`;

type NationalChildRow = {
  id: string;
  parent_campaign_id: string | null;
  skp_number: string | null;
  child_seq: number | null;
  status: string;
  claim_amount: number | null;
  actual_spent: number | null;
  claim_owner_id: string | null;
  distributor: JoinedName;
  campaign_depots: { depot: JoinedName }[];
  region: JoinedName;
  realizations: RealizationEntry[] | null;
};

type JoinedName = { name: string } | null;
type JoinedPromoCategory = { name: string; account_code: string } | null;
type RealizationEntry = { invoice_number: string; amount: number; realization_date: string };

type CampaignRow = {
  id: string;
  name: string;
  status: string;
  skp_number: string | null;
  aa_reference_number: string | null;
  reference_number: string | null;
  is_national: boolean | null;
  parent_campaign_id: string | null;
  requested_budget: number;
  actual_spent: number;
  sales_projection: number;
  mechanism: string;
  objective: string | null;
  store_id: string | null;
  start_date: string | null;
  end_date: string | null;
  submitted_at: string | null;
  created_at: string;
  department: JoinedName;
  brand: JoinedName;
  region: JoinedName;
  channel: JoinedName;
  promotion_category: JoinedPromoCategory;
  action_approval: JoinedName;
  vendor: JoinedName;
  distributor: JoinedName;
  campaign_depots: { depot: JoinedName }[];
  realizations: RealizationEntry[];
};

export async function GET(request: NextRequest) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from("users")
    .select("role, department_id, region_id, is_active")
    .eq("id", user.id)
    .single();

  if (!profile?.is_active) {
    return NextResponse.json({ error: "Akun tidak aktif" }, { status: 403 });
  }

  const role = profile.role as UserRole;
  if (!ALLOWED_ROLES.includes(role)) {
    return NextResponse.json({ error: "Tidak punya akses" }, { status: 403 });
  }

  const isDistributor = role === "distributor";
  const { searchParams } = new URL(request.url);
  const dateFrom = searchParams.get("date_from") ?? "";
  const dateTo = searchParams.get("date_to") ?? "";
  const q = (searchParams.get("q") ?? "").trim();

  let query = supabase
    .from("campaigns")
    .select(CAMPAIGN_SELECT)
    .order("created_at", { ascending: false });

  let receiptedSet = new Set<string>();

  if (isDistributor) {
    // Visibilitas distributor (perusahaan × cakupan × region × induk,
    // departemen Sales/TM) ditegakkan RLS lewat distributor_campaign_access
    // (migrasi 067) — sama dengan daftar SKP dan Rekap; hanya jendela status
    // yang diulang di sini.
    query = query.in("status", DISTRIBUTOR_VISIBLE_CAMPAIGN_STATUSES);

    if (dateFrom) query = query.gte("start_date", dateFrom);
    if (dateTo) query = query.lte("start_date", dateTo);

    const { data: receipts } = await supabase
      .from("distributor_receipts")
      .select("campaign_id");
    receiptedSet = new Set((receipts ?? []).map((r) => r.campaign_id));
  } else {
    const statusParam = searchParams.get("status") ?? "";
    const statusFilters = statusParam
      ? (statusParam.split(",").map((s) => s.trim()).filter(Boolean) as CampaignStatus[])
      : [];
    const brandId = searchParams.get("brand") ?? "";
    const regionId = searchParams.get("region") ?? "";
    const departmentId = searchParams.get("department") ?? "";
    const actionApprovalId = searchParams.get("action_approval") ?? "";

    if (statusFilters.length > 0) query = query.in("status", statusFilters);
    if (brandId) query = query.eq("brand_id", brandId);
    if (regionId) query = query.eq("region_id", regionId);
    if (departmentId) query = query.eq("department_id", departmentId);
    if (actionApprovalId) query = query.eq("action_approval_id", actionApprovalId);
    if (dateFrom) query = query.gte("start_date", dateFrom);
    if (dateTo) query = query.lte("start_date", dateTo);

    // SKP nasional = satu baris (induk) dengan realisasi gabungan; klaim
    // turunannya dirinci di lembar "Klaim Nasional" (SKP Nasional Fase 6).
    query = query.is("parent_campaign_id", null);
  }

  if (q) {
    const escaped = escapeIlikeValue(q);
    query = query.or(
      `skp_number.ilike.%${escaped}%,name.ilike.%${escaped}%,store_id.ilike.%${escaped}%`
    );
  }

  // Semua halaman: tanpa ini Excel terpotong di 1.000 SKP (lib/fetch-all-rows).
  const { data: rawData, error } = await fetchAllRows(query);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  let campaigns = (rawData ?? []) as unknown as CampaignRow[];

  // ── SKP Nasional Fase 6 ───────────────────────────────────────────────
  // Klaim turunan dari SKP induk yang ikut diekspor. Role internal: diambil
  // dengan hak layanan (role selain Finance/admin belum tentu punya akses RLS
  // ke baris turunan, sedangkan induknya sudah lolos RLS di atas).
  // Distributor: lewat RLS, jadi hanya klaim yang boleh dilihatnya.
  const nationalParents = campaigns.filter((c) => c.is_national);
  let nationalChildren: NationalChildRow[] = [];
  if (nationalParents.length > 0) {
    const childClient = isDistributor ? supabase : createAdminClient();
    const { data: childData, error: childError } = await childClient
      .from("campaigns")
      .select(NATIONAL_CHILD_SELECT)
      .in(
        "parent_campaign_id",
        nationalParents.map((c) => c.id)
      );
    if (childError) {
      return NextResponse.json({ error: childError.message }, { status: 500 });
    }
    nationalChildren = (childData ?? []) as unknown as NationalChildRow[];
  }

  const ownerNameById = new Map<string, string>();
  const ownerIds = [
    ...new Set(nationalChildren.map((c) => c.claim_owner_id).filter((id): id is string => !!id)),
  ];
  if (ownerIds.length > 0) {
    const { data: owners } = await supabase.from("users").select("id, full_name").in("id", ownerIds);
    for (const o of owners ?? []) ownerNameById.set(o.id, o.full_name);
  }

  if (isDistributor) {
    // Realisasi gabungan induk adalah angka semua cabang — tidak diekspor.
    campaigns = hideNationalParentSpend(campaigns);
  } else {
    campaigns = mergeChildRealizations(campaigns, nationalChildren);
  }

  const nationalClaimRows = buildNationalClaimSheetRows(
    nationalChildren.map((c) => ({
      ...c,
      owner_name: c.claim_owner_id ? (ownerNameById.get(c.claim_owner_id) ?? null) : null,
    })),
    nationalParents,
    (status) => STATUS_LABELS[status as CampaignStatus] ?? status
  );

  let rows: Record<string, string | number>[];
  let colWidths: { wch: number }[];
  let sheetName: string;

  if (isDistributor) {
    rows = campaigns.map((c) => {
      const pctSpent =
        c.requested_budget > 0
          ? parseFloat(((c.actual_spent / c.requested_budget) * 100).toFixed(2))
          : 0;
      return {
        "No. SKP": c.skp_number ?? "—",
        "No. AA Reference": c.aa_reference_number ?? "—",
        "Nama SKP": c.name,
        Departemen: c.department?.name ?? "",
        Region: c.region?.name ?? "",
        Channel: c.channel?.name ?? "",
        "Promo Category": c.promotion_category?.name ?? "",
        "Kode Akun": c.promotion_category?.account_code ?? "",
        "ID Store": c.store_id ?? "",
        Distributor: c.distributor?.name ?? "",
        Depo: depotExportText(c.campaign_depots),
        "Budget (IDR)": c.requested_budget,
        "Sales Projection (IDR)": c.sales_projection,
        "Realisasi (IDR)": c.actual_spent,
        "Serapan (%)": pctSpent,
        Status: STATUS_LABELS[c.status as CampaignStatus] ?? c.status,
        "Tanggal Mulai": fmtDate(c.start_date),
        "Tanggal Selesai": fmtDate(c.end_date),
        // SKP nasional dan klaim turunannya tidak memakai tanda terima.
        "Status Penerimaan":
          c.is_national || c.parent_campaign_id
            ? "Tidak berlaku"
            : receiptedSet.has(c.id)
              ? "Sudah Diterima"
              : "Belum Diterima",
      };
    });
    colWidths = [
      { wch: 18 }, // No. SKP
      { wch: 18 }, // No. AA Reference
      { wch: 30 }, // Nama SKP
      { wch: 18 }, // Departemen
      { wch: 15 }, // Region
      { wch: 12 }, // Channel
      { wch: 22 }, // Promo Category
      { wch: 12 }, // Kode Akun
      { wch: 15 }, // ID Store
      { wch: 20 }, // Distributor
      { wch: 25 }, // Depo
      { wch: 18 }, // Budget
      { wch: 20 }, // Sales Projection
      { wch: 18 }, // Realisasi
      { wch: 12 }, // Serapan
      { wch: 14 }, // Status
      { wch: 14 }, // Tanggal Mulai
      { wch: 14 }, // Tanggal Selesai
      { wch: 16 }, // Status Penerimaan
    ];
    sheetName = "Rekap SKP Distributor";
  } else {
    rows = campaigns.map((c) => {
      const realizations = c.realizations ?? [];
      const pctSpent =
        c.requested_budget > 0
          ? parseFloat(((c.actual_spent / c.requested_budget) * 100).toFixed(2))
          : 0;
      const costRatio =
        c.requested_budget > 0 && c.sales_projection > 0
          ? parseFloat(((c.requested_budget / c.sales_projection) * 100).toFixed(2))
          : null;
      const invoiceNumbers = realizations.map((r) => r.invoice_number).join(", ");

      return {
        "No. SKP": c.skp_number ?? "—",
        "No. AA Reference": c.aa_reference_number ?? "—",
        "Nama SKP": c.name,
        Departemen: c.department?.name ?? "",
        Brand: c.brand?.name ?? "",
        Region: c.region?.name ?? "",
        Channel: c.channel?.name ?? "",
        "Promo Category": c.promotion_category?.name ?? "",
        "Kode Akun": c.promotion_category?.account_code ?? "",
        "ID Store": c.store_id ?? "",
        "Action Approval (AA)": c.action_approval?.name ?? "",
        Vendor: c.vendor?.name ?? "",
        Distributor: c.distributor?.name ?? "",
        Depo: depotExportText(c.campaign_depots),
        Objective: c.objective ?? "",
        Mekanisme: c.mechanism ?? "",
        "Budget (IDR)": c.requested_budget,
        "Sales Projection (IDR)": c.sales_projection,
        "Cost Ratio (%)": costRatio ?? "",
        "Realisasi (IDR)": c.actual_spent,
        "Serapan (%)": pctSpent,
        "Sisa Budget (IDR)": c.requested_budget - c.actual_spent,
        Status: STATUS_LABELS[c.status as CampaignStatus] ?? c.status,
        "Tanggal Mulai": fmtDate(c.start_date),
        "Tanggal Selesai": fmtDate(c.end_date),
        "Tanggal Diajukan": fmtDate(c.submitted_at),
        "Jml Invoice": realizations.length,
        "No. Invoice": invoiceNumbers,
        "Dibuat Pada": fmtDate(c.created_at),
      };
    });
    colWidths = [
      { wch: 18 }, { wch: 18 }, // No. SKP, No. AA Reference
      { wch: 30 }, { wch: 15 }, { wch: 20 }, { wch: 15 }, { wch: 8 },
      { wch: 20 }, { wch: 12 }, { wch: 15 }, { wch: 25 }, { wch: 20 },
      { wch: 20 }, // Distributor
      { wch: 25 }, // Depo
      { wch: 30 }, { wch: 30 }, { wch: 18 }, { wch: 18 }, { wch: 12 },
      { wch: 18 }, { wch: 12 }, { wch: 18 }, { wch: 14 }, { wch: 14 },
      { wch: 14 }, { wch: 14 }, { wch: 10 }, { wch: 35 }, { wch: 14 },
    ];
    sheetName = "Rekap SKP";
  }

  const ws = XLSX.utils.json_to_sheet(rows);
  ws["!cols"] = colWidths;

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);

  // Lembar rincian klaim turunan SKP nasional — selalu ada (hanya judul kolom
  // bila tidak ada klaim) agar bentuk file tetap.
  const wsNational = XLSX.utils.json_to_sheet(nationalClaimRows, {
    header: [...NATIONAL_CLAIM_SHEET_HEADERS],
  });
  wsNational["!cols"] = NATIONAL_CLAIM_SHEET_COL_WIDTHS;
  XLSX.utils.book_append_sheet(wb, wsNational, NATIONAL_CLAIM_SHEET_NAME);

  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  const today = new Date().toISOString().slice(0, 10);
  const filename = isDistributor
    ? `rekap-skp-distributor-${today}.xlsx`
    : `rekap-skp-${today}.xlsx`;

  return new NextResponse(buf, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
