// Ubah campaign_files.file_url yang berisi URL publik Supabase lengkap
// (warisan skrip impor SKP Q1/Q2 2026) menjadi path di bucket
// campaign-documents, agar lampiran bisa dibuka (signed URL) dan ikut
// tergabung di PDF SKP.
//
//   node scripts/fix-campaign-file-urls.mjs            # pratinjau
//   node scripts/fix-campaign-file-urls.mjs --apply    # jalankan (+ cadangan JSON)
import { createClient } from "@supabase/supabase-js";
import fs from "fs";

const BUCKET = "campaign-documents";
const APPLY = process.argv.includes("--apply");

const env = Object.fromEntries(
  fs.readFileSync(".env.local", "utf8").split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")]; })
);
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

function toPath(url) {
  const marker = `/${BUCKET}/`;
  const idx = url.indexOf(marker);
  if (idx === -1) return null;
  return decodeURIComponent(url.slice(idx + marker.length).split(/[?#]/)[0]);
}

const rows = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await sb.from("campaign_files").select("id,file_url").order("id").range(from, from + 999);
  if (error) throw error;
  rows.push(...data);
  if (data.length < 1000) break;
}
const targets = rows.filter((r) => /^https?:\/\//i.test(r.file_url)).map((r) => ({ ...r, path: toPath(r.file_url) }));
const unparsable = targets.filter((t) => !t.path);
console.log(`total ${rows.length}, URL penuh ${targets.length}, tak terurai ${unparsable.length}`);
if (unparsable.length) console.log(unparsable.slice(0, 5));

// Pastikan objek benar-benar ada di bucket (cek per folder).
const byDir = new Map();
for (const t of targets.filter((t) => t.path)) {
  const dir = t.path.includes("/") ? t.path.slice(0, t.path.lastIndexOf("/")) : "";
  if (!byDir.has(dir)) byDir.set(dir, []);
  byDir.get(dir).push(t);
}
const missing = [];
for (const [dir, list] of byDir) {
  const names = new Set();
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await sb.storage.from(BUCKET).list(dir, { limit: 1000, offset });
    if (error) throw error;
    data.forEach((o) => names.add(o.name));
    if (data.length < 1000) break;
  }
  for (const t of list) if (!names.has(t.path.slice(dir.length ? dir.length + 1 : 0))) missing.push(t);
}
console.log(`objek tidak ada di bucket: ${missing.length}`);
if (missing.length) console.log(missing.slice(0, 10).map((m) => m.path));

const ok = targets.filter((t) => t.path && !missing.includes(t));
console.log(`akan diperbarui: ${ok.length}; contoh:`, ok.slice(0, 2).map((t) => t.path));
if (!APPLY) { console.log("Pratinjau saja. Tambah --apply untuk menjalankan."); process.exit(0); }

const backup = `outputs/campaign-file-urls-backup-${Date.now()}.json`;
fs.mkdirSync("outputs", { recursive: true });
fs.writeFileSync(backup, JSON.stringify(ok.map(({ id, file_url }) => ({ id, file_url })), null, 1));
console.log("cadangan:", backup);

let done = 0;
for (const t of ok) {
  const { error } = await sb.from("campaign_files").update({ file_url: t.path }).eq("id", t.id).eq("file_url", t.file_url);
  if (error) { console.error(t.id, error.message); continue; }
  done++;
}
console.log(`diperbarui ${done}/${ok.length}`);
