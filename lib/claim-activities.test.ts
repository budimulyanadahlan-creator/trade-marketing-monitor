import { describe, expect, it } from "vitest";
import {
  claimActivityError,
  claimActivityOptionsByCategory,
  resolveClaimActivity,
} from "./claim-activities";

const TPF = "cat-tpf";
const FOC = "cat-foc";
const POSM = "cat-posm";

const rows = [
  { promotion_category_id: TPF, activity: { id: "rafaksi", name: "Rafaksi", sort_order: 2, is_active: true } },
  { promotion_category_id: TPF, activity: { id: "add", name: "Add. Discount / Trade Promo", sort_order: 1, is_active: true } },
  { promotion_category_id: TPF, activity: { id: "mati", name: "Nonaktif", sort_order: 3, is_active: false } },
  { promotion_category_id: FOC, activity: { id: "foc", name: "Sample/FOC", sort_order: 8, is_active: true } },
  { promotion_category_id: FOC, activity: null },
];

describe("claimActivityOptionsByCategory", () => {
  it("mengelompokkan aktivitas aktif per kategori, urut sort_order", () => {
    expect(claimActivityOptionsByCategory(rows)).toEqual({
      [TPF]: [
        { id: "add", name: "Add. Discount / Trade Promo" },
        { id: "rafaksi", name: "Rafaksi" },
      ],
      [FOC]: [{ id: "foc", name: "Sample/FOC" }],
    });
  });
});

describe("resolveClaimActivity", () => {
  const options = claimActivityOptionsByCategory(rows);

  it("mempertahankan pilihan yang masih cocok dengan kategorinya", () => {
    expect(resolveClaimActivity(options, TPF, "rafaksi")).toBe("rafaksi");
  });

  it("mengosongkan pilihan yang tidak cocok bila kategori punya beberapa aktivitas", () => {
    expect(resolveClaimActivity(options, TPF, "foc")).toBe("");
    expect(resolveClaimActivity(options, TPF, "")).toBe("");
  });

  it("mengisi otomatis bila kategori hanya punya satu aktivitas", () => {
    expect(resolveClaimActivity(options, FOC, "")).toBe("foc");
    expect(resolveClaimActivity(options, FOC, "rafaksi")).toBe("foc");
  });

  it("kosong untuk kategori tanpa aktivitas atau tanpa kategori", () => {
    expect(resolveClaimActivity(options, POSM, "rafaksi")).toBe("");
    expect(resolveClaimActivity(options, "", "rafaksi")).toBe("");
  });
});

describe("claimActivityError", () => {
  const options = claimActivityOptionsByCategory(rows);

  it("menolak pengajuan tanpa aktivitas bila kategori punya beberapa pilihan", () => {
    expect(claimActivityError(options[TPF], null, { submitting: true })).toBe(
      "Aktivitas Klaim harus dipilih"
    );
  });

  it("draft boleh tanpa aktivitas", () => {
    expect(claimActivityError(options[TPF], null, { submitting: false })).toBeNull();
  });

  it("menerima pilihan yang cocok", () => {
    expect(claimActivityError(options[TPF], "rafaksi", { submitting: true })).toBeNull();
  });

  it("menolak aktivitas yang bukan pilihan kategorinya", () => {
    expect(claimActivityError(options[TPF], "foc", { submitting: false })).toBe(
      "Aktivitas Klaim tidak termasuk pilihan kategori promosi SKP ini"
    );
    expect(claimActivityError(undefined, "foc", { submitting: true })).toBe(
      "Aktivitas Klaim tidak termasuk pilihan kategori promosi SKP ini"
    );
  });

  it("kategori dengan satu atau tanpa aktivitas tidak mewajibkan pilihan", () => {
    expect(claimActivityError(options[FOC], null, { submitting: true })).toBeNull();
    expect(claimActivityError(undefined, null, { submitting: true })).toBeNull();
  });
});
