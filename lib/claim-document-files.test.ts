import { describe, expect, it } from "vitest";
import { RECAP_DOCUMENT_TYPE_NAME, claimFileVersionTag } from "./claim-document-files";

describe("claimFileVersionTag", () => {
  it("tidak memberi tanda bila hanya ada satu file", () => {
    expect(claimFileVersionTag("Delivery Note / Surat Jalan", 1, true)).toBeNull();
    expect(claimFileVersionTag(RECAP_DOCUMENT_TYPE_NAME, 1, true)).toBeNull();
  });

  it("dokumen biasa: file lama usang, file terakhir terbaru", () => {
    expect(claimFileVersionTag("Delivery Note / Surat Jalan", 2, false)).toBe("usang");
    expect(claimFileVersionTag("Delivery Note / Surat Jalan", 2, true)).toBe("terbaru");
  });

  it("Recap: file lama tidak dicap usang karena beberapa recap bisa berlaku bersamaan", () => {
    expect(claimFileVersionTag("Recap Sell In/Sell Out", 2, false)).toBeNull();
    expect(claimFileVersionTag("Recap Sell In/Sell Out", 2, true)).toBe("terbaru");
  });
});
