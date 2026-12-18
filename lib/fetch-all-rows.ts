// Supabase (PostgREST) mengembalikan paling banyak 1.000 baris per query
// (max-rows proyek). Tanpa paginasi, daftar/rekap/agregat diam-diam terpotong:
// keluhan East Java 2026-12-18 — prod sudah 2.009 SKP, Excel Rekap hanya
// berisi 1.000 SKP terbaru sehingga pivot East Java Rp1,8 M sedangkan
// Dashboard Rp3,7 M.
//
// fetchAllRows mengambil semua halaman dari satu query builder. Builder
// postgrest-js boleh dieksekusi berulang: range() menimpa offset/limit dan
// setiap await membuat request baru. Urutan "id" ditambahkan sebagai penentu
// terakhir agar halaman stabil walau kolom urutan utama sama nilainya.

export const PAGE_SIZE = 1000;

interface PageableQuery<T> extends PromiseLike<{ data: T[] | null; error: { message: string } | null }> {
  range(from: number, to: number): PageableQuery<T>;
  order(column: string, options?: { ascending?: boolean }): PageableQuery<T>;
}

export async function fetchAllRows<T>(
  query: PageableQuery<T>,
  { pageSize = PAGE_SIZE, tieBreaker = "id" as string | null } = {}
): Promise<{ data: T[]; error: { message: string } | null }> {
  if (tieBreaker) query = query.order(tieBreaker, { ascending: true });
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await query.range(from, from + pageSize - 1);
    if (error) return { data: rows, error };
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) return { data: rows, error: null };
  }
}
