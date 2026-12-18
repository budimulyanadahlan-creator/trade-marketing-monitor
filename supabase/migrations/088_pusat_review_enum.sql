-- 088 — Alur Klaim via Pusat, Fase 2: status baru "Menunggu Pusat".
-- (plans/plan-alur-klaim-via-pusat.md)
--
-- approved / ongoing / paid → pusat_review → claim_submitted → …
--
-- HANYA enum di file ini. Fungsi, trigger, dan policy yang memakai nilai baru
-- ada di migrasi 089 — Postgres menolak penggunaan nilai enum baru di dalam
-- transaksi yang sama dengan ADD VALUE ("unsafe use of new value of enum
-- type"), jadi kedua file HARUS dijalankan sebagai dua eksekusi terpisah:
-- jalankan 088 dulu, baru 089.
--
-- Aman dijalankan sebelum push aplikasi Fase 2: belum ada yang memakai nilai ini.

do $$ begin
  alter type public.campaign_status add value if not exists 'pusat_review' after 'ongoing';
exception when others then null;
end $$;

-- Verifikasi (jalankan terpisah):
--   select enum_range(null::public.campaign_status);
--   -- harus memuat pusat_review di antara ongoing dan claim_submitted.
