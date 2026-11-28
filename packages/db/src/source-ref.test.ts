import { describe, expect, it } from "vitest";
import path from "node:path";
import {
  formatSourceRef,
  parseSourceRef,
  parseSourceRoots,
  resolveSourceRef,
  sourceRefName,
  vaultPathOf,
  vaultRef,
} from "./source-ref";
import { sourcePathKey } from "./dedup";

describe("source references", () => {
  it("formats and parses vault and source refs", () => {
    expect(vaultRef("60_Documents/2026-11-14 Rechnung.pdf")).toBe("vault:60_Documents/2026-11-14 Rechnung.pdf");
    expect(formatSourceRef("OneDrive", "Dokumente\\Versicherungen\\Police.pdf")).toBe("onedrive:Dokumente/Versicherungen/Police.pdf");
    expect(parseSourceRef("vault:60_Documents/a.pdf")).toEqual({ source: "vault", path: "60_Documents/a.pdf" });
    expect(vaultPathOf("vault:60_Documents/a.pdf")).toBe("60_Documents/a.pdf");
    expect(vaultPathOf("onedrive:a.pdf")).toBeNull();
    expect(sourceRefName({ source: "vault", path: "a/b c.pdf" })).toBe("b c.pdf");
  });

  it("never accepts absolute Windows paths, URLs or escapes", () => {
    for (const bad of [
      "C:\\Users\\me\\OneDrive\\a.pdf",
      "c:/Users/me/a.pdf",
      "\\\\server\\share\\a.pdf",
      "https://example.com/a.pdf",
      "file:///tmp/a.pdf",
      "vault:../secret.pdf",
      "vault:a/../../b.pdf",
      "vault:/abs.pdf",
      "vault:",
      "vault:a\u0000b",
      "no-colon",
    ]) {
      expect(parseSourceRef(bad), bad).toBeNull();
    }
    expect(formatSourceRef("c", "x.pdf")).toBeNull();
    expect(formatSourceRef("vault", "../x")).toBeNull();
    // a stored ref must already be in its normal form
    expect(parseSourceRef("vault:a//b.pdf")).toBeNull();
  });

  it("resolves against this PC's folders only", () => {
    const roots = { vault: "/home/me/KortexVault", onedrive: "/mnt/c/OneDrive" };
    expect(resolveSourceRef("vault:60_Documents/a.pdf", roots, path.join)).toBe(path.join("/home/me/KortexVault", "60_Documents", "a.pdf"));
    expect(resolveSourceRef("gdrive:a.pdf", roots, path.join)).toBeNull();
    expect(resolveSourceRef("C:\\x.pdf", roots, path.join)).toBeNull();
  });

  it("parses the md-sync mapping KORTEX_SOURCES", () => {
    expect(parseSourceRoots("onedrive=C:\\Users\\me\\OneDrive; nas=/mnt/nas\nvault=/x;bad;=y")).toEqual({
      roots: { onedrive: "C:\\Users\\me\\OneDrive", nas: "/mnt/nas" },
      invalid: ["vault=/x", "bad", "=y"],
    });
  });

  it("gives a dedup key that folds case only for a case-insensitive source", () => {
    expect(sourcePathKey("vault:60_Documents/A.pdf")).not.toBe(sourcePathKey("vault:60_documents/a.pdf"));
    expect(sourcePathKey("vault:60_Documents/A.pdf", true)).toBe(sourcePathKey("vault:60_documents/a.pdf", true));
    expect(sourcePathKey("C:\\a.pdf")).toBeNull();
  });
});
