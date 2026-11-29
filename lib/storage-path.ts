// campaign_files.file_url seharusnya berisi path di dalam bucket
// (mis. "<user>/<campaign>/123-file.pdf"). Skrip impor SKP Q1/Q2 2026 sempat
// menyimpan URL publik lengkap Supabase, sehingga createSignedUrl gagal dan
// lampiran tidak bisa dibuka. Fungsi ini mengubah kedua bentuk menjadi path.
export function storagePathFromFileUrl(fileUrl: string, bucket: string): string {
  if (!/^https?:\/\//i.test(fileUrl)) return fileUrl;
  const marker = `/${bucket}/`;
  const idx = fileUrl.indexOf(marker);
  if (idx === -1) return fileUrl;
  const path = fileUrl.slice(idx + marker.length).split(/[?#]/)[0];
  return decodeURIComponent(path);
}
