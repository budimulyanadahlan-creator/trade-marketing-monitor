/**
 * Item gabungan ketiga jenis recap (migrasi 103). Cabang boleh mengunggah
 * beberapa recap yang sama-sama berlaku, misalnya sell in dan sell out.
 * Dikenali lewat nama di claim_document_types; bila namanya diganti di Master
 * Data, tanda filenya kembali ke aturan dokumen biasa.
 */
export const RECAP_DOCUMENT_TYPE_NAME = "Recap Sell In/Sell Out";

/**
 * Tanda di samping file dokumen klaim. Upload ulang tidak menghapus file lama,
 * jadi pada item berisi lebih dari satu file yang terakhir "terbaru" dan
 * sisanya "usang" — kecuali Recap, yang file lamanya bisa tetap berlaku.
 */
export function claimFileVersionTag(
  documentName: string,
  fileCount: number,
  isLatest: boolean
): "terbaru" | "usang" | null {
  if (fileCount <= 1) return null;
  if (isLatest) return "terbaru";
  return documentName.trim() === RECAP_DOCUMENT_TYPE_NAME ? null : "usang";
}
