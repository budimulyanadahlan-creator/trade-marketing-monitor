// Isian Depo pada SKP — Fase 3 (plans/plan-depo-skp.md):
// mengisi Master Data depo dari berkas daftar depo milik pemilik produk.
//
// Berkas: .xlsx atau .csv, sheet pertama, dengan judul kolom
//   Distributor | Region | Nama Depo
// Urutan kolom bebas; kolom lain diabaikan.
//
// Usage (dari folder trade-marketing-monitor, butuh .env.local):
//   node scripts/import-distributor-depots.mjs "daftar-depo.xlsx"            # pratinjau (hanya baca)
//   node scripts/import-distributor-depots.mjs "daftar-depo.xlsx" --apply    # tulis depo yang
//                                                                            # berstatus "akan dibuat"
//
// PERHATIAN: .env.local menunjuk database production. Jalankan pratinjau dulu
// dan periksa hasilnya sebelum --apply.
//
// Nama distributor dan region harus persis sama dengan Master Data (huruf
// besar/kecil dan spasi tepi diabaikan). Baris yang tidak cocok dilewati dan
// dilaporkan dengan nomor barisnya; tidak ada penebakan. Region National dan
// region nonaktif tidak bisa dipakai untuk depo.
//
// Aman dijalankan ulang: depo yang sudah ada dilewati, termasuk yang nonaktif
// (tidak diaktifkan kembali). Tidak mengubah atau menghapus depo yang ada.
//
// Aturan pencocokan: lib/distributor-depot-import.ts (teruji unit).

import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import XLSX from "xlsx";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Modul aturan ditulis dalam TypeScript tanpa akhiran berkas. Node 24 membuang
// tipe sendiri; hook ini hanya menerjemahkan "@/x" dan "./x" ke berkas .ts di repo.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const file = path.join(REPO_ROOT, specifier.slice(2) + ".ts");
      return nextResolve(pathToFileURL(file).href, context);
    }
    if (
      specifier.startsWith("./") &&
      !path.extname(specifier) &&
      context.parentURL?.startsWith(pathToFileURL(path.join(REPO_ROOT, "lib")).href + "/")
    ) {
      return nextResolve(specifier + ".ts", context);
    }
    return nextResolve(specifier, context);
  },
});

const { planDepotImport, readDepotRows } = await import("@/lib/distributor-depot-import");
const { fetchAllRows } = await import("@/lib/fetch-all-rows");

const USAGE = 'Usage: node scripts/import-distributor-depots.mjs "<berkas .xlsx/.csv>" [--apply]';

function parseArgs(argv) {
  const flags = argv.filter((a) => a.startsWith("--"));
  const files = argv.filter((a) => !a.startsWith("--"));
  const unknown = flags.filter((f) => f !== "--apply");
  if (unknown.length) throw new Error(`Tanda tidak dikenal: ${unknown.join(", ")}\n${USAGE}`);
  if (files.length !== 1) throw new Error(USAGE);
  return { file: files[0], apply: flags.includes("--apply") };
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

function readFileRows(file) {
  // raw: teks CSV seperti "1-2" jangan diubah jadi tanggal; codepage 65001 = UTF-8.
  const workbook = XLSX.read(fs.readFileSync(file), { raw: true, codepage: 65001 });
  const [sheetName, ...otherSheets] = workbook.SheetNames;
  console.log(`Berkas: ${file} (sheet "${sheetName}")`);
  if (otherSheets.length) console.log(`Sheet lain diabaikan: ${otherSheets.join(", ")}`);
  // range 0 + blankrows: indeks baris tetap sama dengan nomor baris di Excel.
  return readDepotRows(
    XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
      header: 1,
      range: 0,
      blankrows: true,
      defval: "",
    })
  );
}

async function fetchTable(sb, table, columns) {
  const { data, error } = await fetchAllRows(sb.from(table).select(columns));
  if (error) throw new Error(`Gagal membaca ${table}: ${error.message}`);
  return data;
}

function printGroup(title, rows, note) {
  console.log(`\n${title}: ${rows.length}`);
  for (const r of rows) {
    const extra = note?.(r);
    console.log(
      `  baris ${r.rowNumber}: ${r.distributor || "(kosong)"} | ${r.region || "(kosong)"} | ` +
        `${r.name || "(kosong)"}${extra ? ` — ${extra}` : ""}`
    );
  }
}

async function main() {
  const { file, apply } = parseArgs(process.argv.slice(2));
  const rows = readFileRows(file);

  const env = loadEnv();
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  console.log(`Database: ${new URL(env.NEXT_PUBLIC_SUPABASE_URL).host}`);

  const [distributors, regions, existing] = await Promise.all([
    fetchTable(sb, "distributors", "id, name"),
    fetchTable(sb, "regions", "id, name, is_active"),
    fetchTable(sb, "distributor_depots", "id, distributor_id, region_id, name, is_active"),
  ]);
  const plan = planDepotImport({ rows, distributors, regions, existing });

  console.log(`Baris berisi data: ${rows.length}`);
  printGroup("AKAN DIBUAT", plan.toCreate);
  printGroup("SUDAH ADA (dilewati)", plan.existing, (r) =>
    r.duplicateOfRow !== null
      ? `sama dengan baris ${r.duplicateOfRow}`
      : r.inactive
        ? "ada di Master Data, berstatus nonaktif"
        : "ada di Master Data"
  );
  printGroup("TIDAK COCOK (dilewati)", plan.unmatched, (r) => r.reasons.join("; "));
  if (plan.unmatched.length) {
    console.log(`\nDistributor di Master Data: ${distributors.map((d) => d.name).join(", ")}`);
    console.log(`Region di Master Data: ${regions.map((r) => r.name).join(", ")}`);
  }

  if (!apply) {
    console.log("\nPratinjau: tidak ada yang ditulis. Setelah diperiksa, jalankan lagi dengan --apply.");
    return;
  }

  console.log("");
  let created = 0;
  let skipped = 0;
  const failed = [];
  for (const r of plan.toCreate) {
    const { error } = await sb.from("distributor_depots").insert({
      distributor_id: r.distributor_id,
      region_id: r.region_id,
      name: r.name,
    });
    if (!error) created++;
    else if (error.code === "23505") skipped++; // ditambahkan orang lain sesudah data dibaca
    else failed.push(`baris ${r.rowNumber} (${r.name}): ${error.message}`);
  }
  console.log(`Depo dibuat: ${created}`);
  if (skipped) console.log(`Dilewati karena baru saja ditambahkan pihak lain: ${skipped}`);
  if (failed.length) {
    console.log(`GAGAL: ${failed.length}\n  ${failed.join("\n  ")}`);
    console.log("Aman dijalankan ulang: depo yang sudah dibuat akan dilewati.");
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error("ERROR:", e.message ?? e);
  process.exitCode = 1;
});
