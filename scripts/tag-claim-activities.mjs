// Aktivitas Klaim — Fase 5 (plans/plan-aktivitas-klaim-dokumen.md):
// menandai SKP lama yang kategorinya punya lebih dari satu aktivitas
// (Trade Promo Fund, Trading Term and Business Plan).
//
// Usage (dari folder trade-marketing-monitor, butuh .env.local):
//   node scripts/tag-claim-activities.mjs                          # pratinjau: membuat Excel usulan
//   node scripts/tag-claim-activities.mjs --check "berkas.xlsx"    # apa yang akan ditulis (hanya baca)
//   node scripts/tag-claim-activities.mjs --apply "berkas.xlsx"    # terapkan Excel yang disetujui
//   node scripts/tag-claim-activities.mjs --verify                 # harus nol sebelum Fase 6 dirilis
//
// PERHATIAN: .env.local menunjuk database production. Hanya --apply yang menulis.
//
// Pratinjau menyimpan outputs/aktivitas-klaim-usulan-<waktu>.xlsx (berkas baru
// setiap kali, tidak menimpa Excel yang sedang diperiksa):
//   - lembar "Usulan"    : kolom Keputusan sudah terisi usulan;
//   - lembar "Meragukan" : kolom Keputusan KOSONG, harus diisi pemilik produk.
// --apply memakai kolom Keputusan apa adanya, dan menolak berjalan sebelum
// "Disetujui oleh" di lembar Petunjuk diisi.
//
// Yang ditulis hanya campaigns.claim_activity_id yang masih kosong, pada SKP
// yang belum sampai Finance; klaim turunan lalu disamakan dengan induknya.
// Status, budget, dan notifikasi tidak tersentuh; updated_at ikut berubah.
// Aman dijalankan ulang. Daftar yang ditulis disimpan di
// outputs/aktivitas-klaim-diterapkan-<waktu>.json.
//
// Aturan usulan dan pencocokan: lib/claim-activity-tagging.ts (teruji unit).

import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import ExcelJS from "exceljs";
import XLSX from "xlsx";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT_DIR = path.join(REPO_ROOT, "outputs");

// Modul aturan ditulis dalam TypeScript dengan alias "@/". Node 24 membuang
// tipe sendiri; hook ini hanya menerjemahkan alias ke berkas .ts di repo.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const file = path.join(REPO_ROOT, specifier.slice(2) + ".ts");
      return nextResolve(pathToFileURL(file).href, context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  TAGGABLE_STATUSES,
  findTaggingGaps,
  planChildSync,
  planTaggingApply,
  planTaggingPreview,
  readTaggingApproval,
  readTaggingDecisions,
} = await import("@/lib/claim-activity-tagging");
const { CLAIM_ACTIVITY_OPTIONS_SELECT, CLAIM_AT_FINANCE_STATUSES, claimActivityOptionsByCategory } =
  await import("@/lib/claim-activities");
const { statusConfig } = await import("@/lib/campaign-status");
const { fetchAllRows } = await import("@/lib/fetch-all-rows");

const USAGE =
  'Usage: node scripts/tag-claim-activities.mjs [--check "<berkas.xlsx>" | --apply "<berkas.xlsx>" | --verify]';
const GUIDE_SHEET = "Petunjuk";
const CLEAR_SHEET = "Usulan";
const DOUBTFUL_SHEET = "Meragukan";

const statusLabel = (status) => statusConfig[status]?.label ?? status;

function parseArgs(argv) {
  const [mode = "--preview", file, ...rest] = argv;
  const needsFile = mode === "--check" || mode === "--apply";
  if (!["--preview", "--check", "--apply", "--verify"].includes(mode)) {
    throw new Error(`Mode tidak dikenal: ${mode}\n${USAGE}`);
  }
  if (rest.length || needsFile !== Boolean(file)) throw new Error(USAGE);
  return { mode, file };
}

function loadEnv() {
  return Object.fromEntries(
    fs
      .readFileSync(path.join(REPO_ROOT, ".env.local"), "utf8")
      .split(/\r?\n/)
      .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
      .map((l) => {
        const i = l.indexOf("=");
        return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
      })
  );
}

async function fetchTable(query, label) {
  const { data, error } = await fetchAllRows(query);
  if (error) throw new Error(`Gagal membaca ${label}: ${error.message}`);
  return data;
}

async function loadState(sb) {
  const [links, campaigns] = await Promise.all([
    fetchTable(
      sb.from("claim_activity_categories").select(CLAIM_ACTIVITY_OPTIONS_SELECT),
      "claim_activity_categories"
    ),
    fetchTable(
      sb
        .from("campaigns")
        .select(
          "id, skp_number, name, mechanism, status, is_national, parent_campaign_id, promotion_category_id, claim_activity_id, category:promotion_categories(name), distributor:distributors(name), region:regions(name)"
        ),
      "campaigns"
    ),
  ]);
  return {
    options: claimActivityOptionsByCategory(links),
    campaigns: campaigns.map((c) => ({ ...c, distributor_name: c.distributor?.name ?? null })),
  };
}

const timestamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

const describe = (c) => `${c.skp_number ?? "(tanpa nomor)"} | ${c.name} | ${statusLabel(c.status)}`;
const describeRow = (r) => `${r.sheet} baris ${r.rowNumber}: ${r.skpNumber || "(tanpa nomor)"} | ${r.name}`;

function printList(title, items, format) {
  console.log(`\n${title}: ${items.length}`);
  for (const item of items) console.log(`  ${format(item)}`);
}

function countBy(items, key) {
  const out = {};
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1;
  return out;
}

// ------------------------------------------------------------
// Pratinjau
// ------------------------------------------------------------

const HEADER_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3864" } };
const DECISION_FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF2CC" } };

function addProposalSheet(workbook, sheetName, proposals, options, { doubtful }) {
  const sheet = workbook.addWorksheet(sheetName, {
    views: [{ state: "frozen", xSplit: 2, ySplit: 1 }],
  });
  sheet.columns = [
    { header: "No. SKP", key: "number", width: 22 },
    { header: "Nama SKP", key: "name", width: 60 },
    { header: "Usulan Aktivitas", key: "suggestion", width: 27 },
    { header: "Keputusan", key: "decision", width: 27 },
    { header: "Alasan", key: "reason", width: doubtful ? 52 : 28 },
    ...(doubtful ? [{ header: "Mekanisme", key: "mechanism", width: 70 }] : []),
    { header: "Distributor", key: "distributor", width: 26 },
    { header: "Region", key: "region", width: 24 },
    { header: "Status", key: "status", width: 16 },
    { header: "Kategori", key: "category", width: 28 },
    { header: "Klaim turunan", key: "children", width: 14 },
    { header: "ID SKP (jangan diubah)", key: "id", width: 38 },
  ];
  for (const p of proposals) {
    const c = p.campaign;
    const row = sheet.addRow({
      number: c.skp_number ?? "",
      name: c.name,
      suggestion: p.activityName ?? "",
      decision: doubtful ? "" : p.activityName,
      reason: doubtful ? p.doubts.join("; ") : p.reason,
      mechanism: (c.mechanism ?? "").slice(0, 500),
      distributor: c.distributor_name ?? (c.is_national ? "(Nasional)" : ""),
      region: c.region?.name ?? "",
      status: statusLabel(c.status),
      category: (c.category?.name ?? "").trim(),
      children: p.childCount || "",
      id: c.id,
    });
    row.alignment = { vertical: "top", wrapText: doubtful };
    row.getCell("id").font = { color: { argb: "FF999999" }, size: 9 };
    const decision = row.getCell("decision");
    decision.fill = DECISION_FILL;
    decision.dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: [`"${options[c.promotion_category_id].map((o) => o.name).join(",")}"`],
      showErrorMessage: true,
      errorTitle: "Aktivitas tidak dikenal",
      error: "Pilih salah satu aktivitas dari daftar.",
    };
  }
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.eachCell((cell) => (cell.fill = HEADER_FILL));
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } };
}

function addGuideSheet(workbook, plan) {
  const sheet = workbook.addWorksheet(GUIDE_SHEET);
  sheet.columns = [{ width: 24 }, { width: 100 }];
  const rows = [
    ["Usulan Aktivitas Klaim untuk SKP lama"],
    [],
    ["Disetujui oleh", ""],
    ["Tanggal", ""],
    [],
    ["Cara memeriksa"],
    ["1. Lembar Meragukan", `${plan.doubtful.length} SKP. Isi kolom Keputusan (kuning) satu per satu. Yang dibiarkan kosong tidak ditandai.`],
    ["2. Lembar Usulan", `${plan.clear.length} SKP. Kolom Keputusan sudah terisi usulan. Ubah hanya yang salah.`],
    ["3. Persetujuan", "Isi nama di sebelah \"Disetujui oleh\" di atas. Tanpa itu, Excel ini tidak bisa diterapkan."],
    [],
    ["Pilihan aktivitas"],
    ["Rafaksi", "Potongan harga ke toko yang ditagihkan lewat klaim rafaksi. Tanpa Delivery Note; VAT Document opsional."],
    ["Add. Discount / Trade Promo", "Diskon tambahan dan trade promo selain rafaksi."],
    ["Competition", "Lomba penjualan antar toko yang dibiayai Trade Promo Fund."],
    [],
    ["Catatan"],
    ["Klaim turunan", "Tidak ada di daftar. Aktivitasnya mengikuti SKP induk Nasional."],
    ["Draft dan Ditolak", "Tidak ada di daftar. Aktivitasnya dipilih pembuat SKP saat mengajukan."],
    ["Menyortir", "Pakai tombol filter di judul kolom supaya seluruh baris ikut berpindah."],
  ];
  for (const r of rows) sheet.addRow(r).alignment = { vertical: "top", wrapText: r.length > 1 };
  sheet.getRow(1).font = { bold: true, size: 14 };
  for (const n of [3, 4]) {
    sheet.getCell(n, 1).font = { bold: true };
    sheet.getCell(n, 2).fill = DECISION_FILL;
  }
  for (const n of [6, 11, 16]) sheet.getRow(n).font = { bold: true };
}

async function preview({ campaigns, options }) {
  const plan = planTaggingPreview({ campaigns, options });
  const byProposal = (a, b) =>
    (a.activityName ?? "").localeCompare(b.activityName ?? "") ||
    a.campaign.name.localeCompare(b.campaign.name);
  plan.clear.sort(byProposal);
  plan.doubtful.sort((a, b) => a.doubts[0].localeCompare(b.doubts[0]) || byProposal(a, b));

  const workbook = new ExcelJS.Workbook();
  addGuideSheet(workbook, plan);
  addProposalSheet(workbook, DOUBTFUL_SHEET, plan.doubtful, options, { doubtful: true });
  addProposalSheet(workbook, CLEAR_SHEET, plan.clear, options, { doubtful: false });
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const file = path.join(OUTPUT_DIR, `aktivitas-klaim-usulan-${timestamp()}.xlsx`);
  fs.writeFileSync(file, Buffer.from(await workbook.xlsx.writeBuffer()), { flag: "wx" });

  console.log(`\nUsulan: ${plan.clear.length}`, countBy(plan.clear, (p) => p.activityName));
  printList("Meragukan", plan.doubtful, (p) => `${describe(p.campaign)} — ${p.doubts.join("; ")}`);
  console.log(
    `\nTidak masuk Excel: ${plan.excluded.children} klaim turunan (ikut induk), ` +
      `${plan.excluded.notRunning} Draft/Ditolak/Dibatalkan, ` +
      `${plan.excluded.atFinance} sudah di Finance, ${plan.excluded.alreadyTagged} sudah terisi.`
  );
  console.log(`Excel: ${file}`);
  console.log("Pratinjau: tidak ada yang ditulis ke database.");
}

// ------------------------------------------------------------
// Periksa dan terapkan
// ------------------------------------------------------------

function readFile(file) {
  const workbook = XLSX.read(fs.readFileSync(file));
  const matrix = (name) => {
    const sheet = workbook.Sheets[name];
    if (!sheet) throw new Error(`Lembar "${name}" tidak ada di ${file}`);
    // range 0 + blankrows: indeks baris tetap sama dengan nomor baris di Excel.
    return XLSX.utils.sheet_to_json(sheet, { header: 1, range: 0, blankrows: true, defval: "" });
  };
  return {
    approvedBy: readTaggingApproval(matrix(GUIDE_SHEET)),
    decisions: [CLEAR_SHEET, DOUBTFUL_SHEET].flatMap((name) =>
      readTaggingDecisions(name, matrix(name))
    ),
  };
}

function reportPlan(plan) {
  console.log(`\nAkan ditandai: ${plan.toApply.length}`, countBy(plan.toApply, (r) => r.activityName));
  console.log(`Dilewati: ${plan.skipped.length}`, countBy(plan.skipped, (r) => r.reason));
  for (const r of plan.skipped.filter((s) => s.reason !== "sudah terisi")) {
    console.log(`  ${describeRow(r)} — ${r.reason}`);
  }
  if (plan.undecided.length) {
    printList("KEPUTUSAN MASIH KOSONG (tidak ditandai)", plan.undecided, describeRow);
  }
  if (plan.problems.length) {
    printList("BERMASALAH (tidak ditandai)", plan.problems, (r) => `${describeRow(r)} — ${r.reason}`);
  }
  if (plan.notInFile.length) {
    printList("BELUM ADA DI EXCEL (buat pratinjau baru untuk ini)", plan.notInFile, describe);
  }
}

/** Tulis per kelompok aktivitas. `guard` menambahkan syarat yang diperiksa ulang di database. */
async function writeActivities(sb, rows, guard) {
  const byActivity = Map.groupBy(rows, (r) => r.activityId);
  const written = [];
  const failed = [];
  for (const [activityId, group] of byActivity) {
    for (let i = 0; i < group.length; i += 100) {
      const ids = group.slice(i, i + 100).map((r) => r.id);
      const { data, error } = await guard(
        sb.from("campaigns").update({ claim_activity_id: activityId }).in("id", ids)
      ).select("id");
      if (error) failed.push(`${ids.length} SKP: ${error.message}`);
      else written.push(...data.map((d) => ({ id: d.id, activityId })));
    }
  }
  return { written, failed };
}

async function checkOrApply(sb, state, file, { write }) {
  const { approvedBy, decisions } = readFile(file);
  console.log(`Excel: ${file}\nDisetujui oleh: ${approvedBy ?? "(BELUM DIISI)"}`);
  if (write && !approvedBy) {
    throw new Error(`Excel belum disetujui: isi "Disetujui oleh" di lembar ${GUIDE_SHEET}.`);
  }
  const plan = planTaggingApply({ decisions, ...state });
  reportPlan(plan);
  const parentIds = new Set(decisions.map((d) => d.id));

  if (!write) {
    const planned = new Map(plan.toApply.map((r) => [r.id, r.activityId]));
    const after = state.campaigns.map((c) =>
      planned.has(c.id) ? { ...c, claim_activity_id: planned.get(c.id) } : c
    );
    const children = planChildSync({ parentIds, campaigns: after });
    console.log(`\nKlaim turunan yang ikut disamakan: ${children.toSync.length}`);
    if (children.atFinance.length) {
      printList("Klaim turunan di Finance yang berbeda (dibiarkan)", children.atFinance, describe);
    }
    console.log("Pemeriksaan: tidak ada yang ditulis ke database.");
    return;
  }

  // Syarat diulang di database: SKP yang berubah sesudah dibaca tidak tertimpa.
  const parents = await writeActivities(sb, plan.toApply, (q) =>
    q.is("claim_activity_id", null).is("parent_campaign_id", null).in("status", TAGGABLE_STATUSES)
  );

  // Dibaca ulang: turunan mengikuti isi induk yang benar-benar tersimpan, juga
  // bila penerapan sebelumnya terhenti sebelum sampai ke turunan.
  const fresh = await loadState(sb);
  const childPlan = planChildSync({ parentIds, campaigns: fresh.campaigns });
  const children = await writeActivities(sb, childPlan.toSync, (q) =>
    q
      .not("parent_campaign_id", "is", null)
      .not("status", "in", `(${CLAIM_AT_FINANCE_STATUSES.join(",")})`)
  );

  const before = new Map([...state.campaigns, ...fresh.campaigns].map((c) => [c.id, c]));
  const written = [
    ...parents.written.map((w) => ({ ...w, before: null })),
    ...children.written.map((w) => ({ ...w, before: before.get(w.id)?.claim_activity_id ?? null })),
  ];
  if (written.length) {
    const log = path.join(OUTPUT_DIR, `aktivitas-klaim-diterapkan-${timestamp()}.json`);
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    fs.writeFileSync(log, JSON.stringify({ file, approvedBy, written }, null, 2), { flag: "wx" });
    console.log(`\nCatatan yang ditulis: ${log}`);
  }

  console.log(`SKP ditandai: ${parents.written.length} dari ${plan.toApply.length}`);
  console.log(`Klaim turunan disamakan: ${children.written.length} dari ${childPlan.toSync.length}`);
  if (childPlan.atFinance.length) {
    printList("Klaim turunan di Finance yang berbeda (dibiarkan)", childPlan.atFinance, describe);
  }
  const failed = [...parents.failed, ...children.failed];
  if (failed.length) console.log(`GAGAL:\n  ${failed.join("\n  ")}`);
  if (
    failed.length ||
    plan.problems.length ||
    parents.written.length < plan.toApply.length ||
    children.written.length < childPlan.toSync.length
  ) {
    console.log("Ada yang belum tertandai. Aman dijalankan ulang.");
    process.exitCode = 1;
  }
  console.log("Lanjutkan dengan --verify.");
}

// ------------------------------------------------------------
// Verifikasi
// ------------------------------------------------------------

function verify({ campaigns, options }) {
  const gaps = findTaggingGaps({ campaigns, options });
  const clean = !gaps.missing.length && !gaps.mismatchedChildren.length;
  if (gaps.missing.length) printList("GAGAL: SKP tanpa Aktivitas Klaim", gaps.missing, describe);
  if (gaps.mismatchedChildren.length) {
    printList("GAGAL: klaim turunan berbeda dari induknya", gaps.mismatchedChildren, describe);
  }
  if (gaps.atFinance.length) {
    printList(
      "Info: sudah di Finance tanpa aktivitas (memakai daftar lama; perlu diisi bila klaimnya kembali)",
      gaps.atFinance,
      describe
    );
  }
  console.log(`\nInfo: ${gaps.withoutActivityCategory} SKP berkategori tanpa aktivitas (memang tidak perlu diisi).`);
  console.log(
    clean
      ? "OK  semua SKP yang boleh diklaim sudah punya Aktivitas Klaim."
      : `BELUM BERSIH: ${gaps.missing.length} tanpa aktivitas, ${gaps.mismatchedChildren.length} turunan berbeda. Fase 6 belum boleh dirilis.`
  );
  if (!clean) process.exitCode = 1;
}

async function main() {
  const { mode, file } = parseArgs(process.argv.slice(2));
  const env = loadEnv();
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  console.log(`Database: ${new URL(env.NEXT_PUBLIC_SUPABASE_URL).host}`);
  const state = await loadState(sb);
  console.log(`SKP dibaca: ${state.campaigns.length}`);

  if (mode === "--preview") await preview(state);
  else if (mode === "--verify") verify(state);
  else await checkOrApply(sb, state, file, { write: mode === "--apply" });
}

main().catch((e) => {
  console.error("ERROR:", e.message ?? e);
  process.exitCode = 1;
});
