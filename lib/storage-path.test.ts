import { describe, expect, it } from "vitest";
import { storagePathFromFileUrl } from "./storage-path";

const B = "campaign-documents";

describe("storagePathFromFileUrl", () => {
  it("membiarkan path biasa", () => {
    expect(storagePathFromFileUrl("u1/c1/123-a.pdf", B)).toBe("u1/c1/123-a.pdf");
  });

  it("mengubah URL publik menjadi path", () => {
    expect(
      storagePathFromFileUrl(
        "https://x.supabase.co/storage/v1/object/public/campaign-documents/skp-q1-2026/177_RAF-KAM_VI_2026.pdf",
        B
      )
    ).toBe("skp-q1-2026/177_RAF-KAM_VI_2026.pdf");
  });

  it("mengubah URL bertanda tangan dan membuang query", () => {
    expect(
      storagePathFromFileUrl(
        "https://x.supabase.co/storage/v1/object/sign/campaign-documents/a/b%20c.pdf?token=abc",
        B
      )
    ).toBe("a/b c.pdf");
  });

  it("membiarkan URL bucket lain", () => {
    const url = "https://x.supabase.co/storage/v1/object/public/other/a.pdf";
    expect(storagePathFromFileUrl(url, B)).toBe(url);
  });
});
