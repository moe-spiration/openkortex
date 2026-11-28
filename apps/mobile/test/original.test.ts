import { describe, expect, it } from "vitest";
import { originalNameOf } from "../src/lib/original";

describe("originalNameOf", () => {
  it("names the original in the folder, else the arrival name, else none", () => {
    expect(originalNameOf({ original: { ref: "vault:60_Documents/2026-11-14 Rechnung MediaMarkt.pdf" }, original_file_name: "scan.pdf" })).toBe("2026-11-14 Rechnung MediaMarkt.pdf");
    expect(originalNameOf({ original_file_name: " scan.pdf " })).toBe("scan.pdf");
    expect(originalNameOf({ original: { ref: "C:\\Users\\x\\a.pdf" } })).toBeNull();
    expect(originalNameOf(null)).toBeNull();
  });
});
