// Alur Klaim via Pusat — Fase 10 (plans/plan-alur-klaim-via-pusat.md):
// mencabut penunjukan sebuah akun sebagai pengunggah khusus dokumen klaim
// (mis. akun Demo Pusat) sebelum rilis, supaya petugas Pusat yang tersisa
// hanya akun yang memang bertugas.
//
// Akun dicari lewat potongan nama — tidak ada nama orang atau ID yang ditanam.
// Aturan "petugas Pusat efektif" dipakai ulang dari lib/claim-flow-route.ts.
//
// Usage:
//   node scripts/revoke-pusat-officer.mjs "Demo Pusat"            # pratinjau (hanya baca)
//   node scripts/revoke-pusat-officer.mjs "Demo Pusat" --apply    # cabut penunjukan yang
//                                                                 # ada di pratinjau
//   node scripts/revoke-pusat-officer.mjs "Demo Pusat" --verify   # cek sesudahnya
//
// Pratinjau menampilkan: semua penunjukan saat ini, penunjukan yang akan
// dicabut, perusahaan yang jalurnya berubah (masih punya petugas Pusat atau
// jadi jalur langsung ke Finance), dan klaim yang sedang berjalan di perusahaan
// itu. Daftarnya disimpan di outputs/revoke-pusat-officer-preview.json.
// --apply HANYA menghapus baris penunjukan yang ada di berkas itu.
//
// Tidak mengubah SKP, klaim, file, atau akun — hanya baris penunjukan di
// claim_document_type_uploaders. Aman dijalankan ulang.

import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PREVIEW_PATH = path.join(REPO_ROOT, "outputs", "revoke-pusat-officer-preview.json");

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

const { isPusatDocumentTypeName, pusatOfficerIds } = await import("@/lib/claim-flow-route");
const { isActiveSpecialUploader } = await import("@/lib/claim-document-uploaders");

const STATUS_LABELS = {
  pusat_review: "Menunggu Pusat",
  claim_submitted: "Klaim Diajukan (lewat Pusat)",
};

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

async function fetchAll(query) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query().range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

async function loadAppointments(sb) {
  const { data, error } = await sb
    .from("claim_document_type_uploaders")
    .select(
      "id, document_type_id, document_type:claim_document_types(name), user:users!claim_document_type_uploaders_user_id_fkey(id, full_name, role, is_active, distributor_id, distributor_scope, distributor:distributors(name))"
    );
  if (error) throw error;
  return data.filter((a) => a.user);
}

function printAppointments(title, appointments) {
  console.log(title);
  if (appointments.length === 0) {
    console.log("  (tidak ada)");
    return;
  }
  console.table(
    appointments.map((a) => ({
      dokumen: a.document_type?.name,
      akun: a.user.full_name,
      perusahaan: a.user.distributor?.name ?? "-",
      cakupan: a.user.distributor_scope ?? "-",
      dihitung: isActiveSpecialUploader(a.user) ? "ya" : "TIDAK (nonaktif)",
    }))
  );
}

/** Akun yang ditunjuk untuk Surat Pengantar Klaim = calon petugas Pusat. */
function pusatAppointed(appointments) {
  const seen = new Set();
  const result = [];
  for (const a of appointments) {
    if (!isPusatDocumentTypeName(a.document_type?.name) || seen.has(a.user.id)) continue;
    seen.add(a.user.id);
    result.push({
      id: a.user.id,
      role: a.user.role,
      is_active: a.user.is_active,
      distributor_id: a.user.distributor_id ?? null,
    });
  }
  return result;
}

/**
 * Akibat pencabutan per perusahaan: perusahaan yang SEKARANG punya petugas
 * Pusat efektif dan daftarnya berubah, beserta klaim yang sedang berjalan di
 * jalur Pusat di sana.
 */
async function computeImpact(sb, appointments, targetUserId) {
  const before = pusatAppointed(appointments);
  const after = before.filter((a) => a.id !== targetUserId);
  const names = new Map(appointments.map((a) => [a.user.id, a.user.full_name]));

  const { data: distributors, error } = await sb
    .from("distributors")
    .select("id, name, parent_distributor_id")
    .order("name");
  if (error) throw error;

  const companies = [];
  for (const d of distributors) {
    const campaign = { distributor_id: d.id, distributor_parent_id: d.parent_distributor_id };
    const officersBefore = pusatOfficerIds(campaign, before);
    if (!officersBefore.includes(targetUserId)) continue;
    const officersAfter = pusatOfficerIds(campaign, after);
    companies.push({
      id: d.id,
      perusahaan: d.name,
      petugasSekarang: officersBefore.map((id) => names.get(id)).join(", "),
      petugasSesudah: officersAfter.map((id) => names.get(id)).join(", ") || "(tidak ada)",
      jalurSesudah: officersAfter.length > 0 ? "tetap lewat Pusat" : "LANGSUNG ke Finance",
    });
  }

  const companyIds = companies.map((c) => c.id);
  const companyById = new Map(companies.map((c) => [c.id, c]));
  const claims = companyIds.length
    ? await fetchAll(() =>
        sb
          .from("campaigns")
          .select("id, skp_number, name, status, pre_pusat_status, distributor_id, region:regions(name)")
          .in("distributor_id", companyIds)
          .in("status", ["pusat_review", "claim_submitted"])
          .order("id")
      )
    : [];
  const inFlight = claims
    .filter((c) => c.status === "pusat_review" || c.pre_pusat_status)
    .map((c) => ({
      skp: c.skp_number,
      perusahaan: companyById.get(c.distributor_id).perusahaan,
      region: c.region?.name ?? "-",
      status: STATUS_LABELS[c.status],
      tanpaPetugasSesudah: companyById.get(c.distributor_id).jalurSesudah.startsWith("LANGSUNG")
        ? "YA"
        : "",
    }));

  return { companies, inFlight };
}

function printImpact({ companies, inFlight }) {
  if (companies.length === 0) {
    console.log(
      "\nAkun ini bukan petugas Pusat efektif di perusahaan mana pun — alur klaim tidak berubah."
    );
  } else {
    console.log("\nPerusahaan yang daftar petugas Pusatnya berubah:");
    console.table(
      companies.map(({ perusahaan, petugasSekarang, petugasSesudah, jalurSesudah }) => ({
        perusahaan,
        petugasSekarang,
        petugasSesudah,
        jalurSesudah,
      }))
    );
  }
  if (inFlight.length === 0) {
    console.log("Klaim yang sedang berjalan lewat Pusat di perusahaan itu: tidak ada.");
    return;
  }
  console.log(`Klaim yang sedang berjalan lewat Pusat di perusahaan itu: ${inFlight.length}`);
  console.table(inFlight);
  const stranded = inFlight.filter((c) => c.tanpaPetugasSesudah);
  if (stranded.length) {
    console.log(
      `PERHATIAN: ${stranded.length} klaim akan kehilangan petugas Pusatnya. Klaim Menunggu Pusat ` +
        "tetap bisa ditarik kembali oleh cabang pengirimnya atau diteruskan/dikembalikan admin; " +
        "klaim yang sudah di Finance tetap diverifikasi seperti biasa (revisi invoice ke pemegang klaim)."
    );
  }
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.find((a) => a.startsWith("--")) ?? "--preview";
  const namePart = (args.find((a) => !a.startsWith("--")) ?? "").trim();
  if (!["--preview", "--apply", "--verify"].includes(mode)) {
    throw new Error(`Mode tidak dikenal: ${mode}`);
  }
  if (!namePart) {
    throw new Error('Sebutkan potongan nama akun, mis.: node scripts/revoke-pusat-officer.mjs "Demo Pusat"');
  }

  const env = loadEnv();
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  console.log(`Database: ${new URL(env.NEXT_PUBLIC_SUPABASE_URL).host}`);

  const appointments = await loadAppointments(sb);
  printAppointments("Pengunggah khusus yang ditunjuk saat ini:", appointments);

  const needle = namePart.toLowerCase();
  const matches = appointments.filter((a) => (a.user.full_name ?? "").toLowerCase().includes(needle));
  const matchedUsers = new Map(matches.map((a) => [a.user.id, a.user]));

  if (mode === "--verify") {
    if (matches.length) {
      console.log(`\nGAGAL: "${namePart}" masih ditunjuk (${matches.length} penunjukan).`);
      process.exitCode = 1;
    } else {
      console.log(`\nOK  tidak ada akun ditunjuk yang namanya memuat "${namePart}".`);
    }
    const officers = pusatAppointed(appointments).filter(isActiveSpecialUploader);
    const names = new Map(appointments.map((a) => [a.user.id, a.user]));
    console.log("Petugas Pusat (Surat Pengantar Klaim) yang dihitung sekarang:");
    console.table(
      officers.map((o) => ({
        akun: names.get(o.id).full_name,
        perusahaan: names.get(o.id).distributor?.name ?? "-",
      }))
    );
    return;
  }

  if (matchedUsers.size === 0) {
    console.log(`\nTidak ada akun ditunjuk yang namanya memuat "${namePart}" — tidak ada yang dicabut.`);
    return;
  }
  if (matchedUsers.size > 1) {
    throw new Error(
      `"${namePart}" cocok dengan lebih dari satu akun ditunjuk: ${[...matchedUsers.values()]
        .map((u) => u.full_name)
        .join(", ")} — pakai potongan nama yang lebih spesifik.`
    );
  }
  const target = [...matchedUsers.values()][0];
  const rows = matches.map((a) => ({
    appointmentId: a.id,
    userId: a.user.id,
    akun: a.user.full_name,
    perusahaan: a.user.distributor?.name ?? "-",
    dokumen: a.document_type?.name,
  }));

  if (mode === "--preview") {
    printAppointments(`\nPenunjukan yang AKAN dicabut (${target.full_name}):`, matches);
    printImpact(await computeImpact(sb, appointments, target.id));
    fs.mkdirSync(path.dirname(PREVIEW_PATH), { recursive: true });
    fs.writeFileSync(
      PREVIEW_PATH,
      JSON.stringify({ generatedAt: new Date().toISOString(), namePart, rows }, null, 2)
    );
    console.log(`\nDaftar disimpan: ${PREVIEW_PATH}`);
    console.log("Pratinjau: tidak ada yang ditulis. Setelah disetujui, jalankan dengan --apply.");
    return;
  }

  // --apply
  if (!fs.existsSync(PREVIEW_PATH)) {
    throw new Error("Belum ada pratinjau yang disetujui — jalankan tanpa --apply lebih dulu.");
  }
  const preview = JSON.parse(fs.readFileSync(PREVIEW_PATH, "utf8"));
  const approved = new Set(preview.rows.map((r) => r.appointmentId));
  const toApply = rows.filter((r) => approved.has(r.appointmentId));
  const unapproved = rows.filter((r) => !approved.has(r.appointmentId));
  console.log(
    `\nPratinjau ${preview.generatedAt}: ${preview.rows.length} disetujui, ${toApply.length} masih perlu dicabut.`
  );

  let done = 0;
  for (const r of toApply) {
    const { data, error } = await sb
      .from("claim_document_type_uploaders")
      .delete()
      .eq("id", r.appointmentId)
      .eq("user_id", r.userId)
      .select("id");
    if (error) throw new Error(`${r.akun} — ${r.dokumen}: ${error.message}`);
    if (data.length) done++;
    console.log(`${data.length ? "OK " : "-- "} ${r.akun} (${r.perusahaan}) — ${r.dokumen}`);
  }
  console.log(`Penunjukan dicabut: ${done}`);
  if (unapproved.length) {
    console.log(
      `DILEWATI — ${unapproved.length} penunjukan baru muncul sesudah pratinjau (jalankan pratinjau lagi):`
    );
    console.table(unapproved.map(({ akun, perusahaan, dokumen }) => ({ akun, perusahaan, dokumen })));
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error("ERROR:", e.message ?? e);
  process.exitCode = 1;
});
