import { describe, expect, it } from "vitest";
import type { KortexClient } from "./client";
import {
  effectiveTier,
  extOf,
  isProjectMarker,
  isSecretFileName,
  fileHitLine,
  folderCardLocation,
  inNightWindow,
  isIgnoredDirName,
  isIgnoredFileName,
  isMissingFileMemory,
  isSensitiveSourceFolder,
  matchSourceFiles,
  promotionType,
  ruleFor,
} from "./file-memory";

describe("file memory tiers", () => {
  it("ignores development, system and Kortex folders", () => {
    for (const d of ["node_modules", ".git", "build", "Temp", "$RECYCLE.BIN", ".kortex", ".obsidian"]) expect(isIgnoredDirName(d)).toBe(true);
    expect(isIgnoredDirName("Dokumente")).toBe(false);
    for (const f of ["Thumbs.db", "desktop.ini", ".DS_Store", "~$Brief.docx", "a.crdownload", "Link.lnk"]) expect(isIgnoredFileName(f)).toBe(true);
    expect(isIgnoredFileName("Police.pdf")).toBe(false);
  });

  it("gives documents tier 2 and everything else tier 1 by default", () => {
    const t = (ext: string) => effectiveTier({ ext, rule: null, sensitive: false, onlineOnly: false });
    expect(t("pdf")).toBe(2);
    expect(t("docx")).toBe(2);
    expect(t("txt")).toBe(2);
    expect(t("jpg")).toBe(1);
    expect(t("zip")).toBe(1);
    expect(t("ts")).toBe(1);
  });

  it("applies folder rules, but tier 2 only with text and tier 3 only where it helps", () => {
    const t = (ext: string, rule: 0 | 1 | 2 | 3) => effectiveTier({ ext, rule, sensitive: false, onlineOnly: false });
    expect(t("pdf", 3)).toBe(3);
    expect(t("jpg", 3)).toBe(3); // OCR
    expect(t("jpg", 2)).toBe(1); // no text without OCR
    expect(t("zip", 3)).toBe(1);
    expect(t("pdf", 1)).toBe(1);
    expect(t("pdf", 0)).toBe(0);
  });

  it("keeps sensitive and online-only files at tier 1", () => {
    expect(effectiveTier({ ext: "pdf", rule: 3, sensitive: true, onlineOnly: false })).toBe(1);
    expect(effectiveTier({ ext: "pdf", rule: null, sensitive: false, onlineOnly: true })).toBe(1);
    expect(effectiveTier({ ext: "pdf", rule: null, sensitive: true, onlineOnly: false, requested: true })).toBe(1);
    expect(effectiveTier({ ext: "pdf", rule: null, sensitive: false, onlineOnly: false, requested: true })).toBe(3);
  });

  it("reads data formats, secrets and software projects only by name unless a rule says more", () => {
    const t = (ext: string, extra: Partial<Parameters<typeof effectiveTier>[0]> = {}) => effectiveTier({ ext, rule: null, sensitive: false, onlineOnly: false, ...extra });
    for (const ext of ["json", "xml", "html", "log", "eml", "csv"]) expect(t(ext)).toBe(1);
    expect(t("json", { rule: 2 })).toBe(2);
    expect(t("txt", { secret: true, rule: 3 })).toBe(1);
    expect(t("pdf", { project: true })).toBe(1);
    expect(t("pdf", { project: true, rule: 2 })).toBe(2);
    // A request never lifts a file above an explicit lower rule.
    expect(t("pdf", { rule: 1, requested: true })).toBe(1);
    for (const n of ["credentials.json", "client_secret.txt", ".env", ".env.local", "id_rsa", "server.pem", "Passwords.kdbx", "service-account.json", "api token.txt"])
      expect(isSecretFileName(n), n).toBe(true);
    expect(isSecretFileName("Police HUK.pdf")).toBe(false);
    expect(isProjectMarker("package.json")).toBe(true);
    expect(isProjectMarker("Kortex.sln")).toBe(true);
    expect(isProjectMarker("Brief.docx")).toBe(false);
  });

  it("takes only plain extensions", () => {
    expect(extOf("a.PDF")).toBe("pdf");
    expect(extOf("archive.tar.gz")).toBe("gz");
    expect(extOf("weird.p df")).toBe("");
    expect(extOf(`x.${"a".repeat(17)}`)).toBe("");
    expect(extOf(".bashrc")).toBe("");
  });

  it("treats only real missing-relation errors as a database without the file memory", () => {
    expect(isMissingFileMemory({ code: "42P01", message: "x" })).toBe(true);
    expect(isMissingFileMemory({ code: "PGRST205", message: "x" })).toBe(true);
    expect(isMissingFileMemory({ code: "23505", message: "duplicate key value violates unique constraint source_files_pkey" })).toBe(false);
    expect(isMissingFileMemory({ message: 'relation "kortex.source_files" does not exist' })).toBe(true);
  });

  it("picks the deepest rule and matches folders case-insensitively", () => {
    const rules = [
      { source: "onedrive", folder: "", tier: 1 as const },
      { source: "onedrive", folder: "Dokumente", tier: 2 as const },
      { source: "onedrive", folder: "Dokumente/Versicherungen", tier: 3 as const },
    ];
    expect(ruleFor(rules, "onedrive", "dokumente/versicherungen/2024")?.tier).toBe(3);
    expect(ruleFor(rules, "onedrive", "Dokumente/Steuer")?.tier).toBe(2);
    expect(ruleFor(rules, "onedrive", "Bilder")?.tier).toBe(1);
    expect(ruleFor(rules, "nas", "Bilder")).toBeNull();
    expect(ruleFor(rules, "onedrive", "Dokumenten")?.tier).toBe(1);
    expect(isSensitiveSourceFolder([{ source: "onedrive", folder: "Gesundheit" }], "onedrive", "Gesundheit/Befunde")).toBe(true);
    expect(isSensitiveSourceFolder([{ source: "onedrive", folder: "Gesundheit" }], "onedrive", "Dokumente")).toBe(false);
  });
});

describe("folder cards and promotion", () => {
  it("puts the card of a folder at 60_Documents/Files/<source>/<path>.md", () => {
    expect(folderCardLocation("onedrive", "Dokumente/Versicherungen")).toEqual({ folder_path: "60_Documents/Files/onedrive/Dokumente", title: "Versicherungen" });
    expect(folderCardLocation("onedrive", "Dokumente")).toEqual({ folder_path: "60_Documents/Files/onedrive", title: "Dokumente" });
    expect(folderCardLocation("onedrive", "")).toEqual({ folder_path: "60_Documents/Files", title: "onedrive" });
  });

  it("maps a touched file to a normal type", () => {
    expect(promotionType("pdf", null)).toBe("pdf");
    expect(promotionType("pdf", "receipt")).toBe("receipt");
    expect(promotionType("jpg", null)).toBe("image");
    expect(promotionType("docx", null)).toBe("note");
  });

  it("knows the night window across midnight", () => {
    expect(inNightWindow(23, 22, 6)).toBe(true);
    expect(inNightWindow(3, 22, 6)).toBe(true);
    expect(inNightWindow(12, 22, 6)).toBe(false);
    expect(inNightWindow(2, 1, 5)).toBe(true);
    expect(inNightWindow(5, 1, 5)).toBe(false);
  });

  it("writes one line per hit with the source-relative ref", () => {
    expect(fileHitLine({ ref: "onedrive:Dokumente/a.pdf", ext: "pdf", size_bytes: 12 * 1024, mtime: "2024-03-01T10:00:00Z", kind: null })).toBe(
      "onedrive:Dokumente/a.pdf · PDF · 12 KB · 2024-03-01",
    );
  });
});

describe("matchSourceFiles", () => {
  const client = (result: { data: unknown; error: unknown }) => ({ rpc: async () => result }) as unknown as KortexClient;

  it("answers no hits on a database without the file memory", async () => {
    expect(isMissingFileMemory({ code: "PGRST202", message: "Could not find the function kortex.match_source_files" })).toBe(true);
    await expect(matchSourceFiles(client({ data: null, error: { code: "PGRST202", message: "x" } }), "u", { queryText: "a" })).resolves.toEqual([]);
    await expect(
      matchSourceFiles(client({ data: null, error: { code: "42P01", message: 'relation "kortex.source_files" does not exist' } }), "u", {}),
    ).resolves.toEqual([]);
  });

  it("throws on other errors and maps rows with refs", async () => {
    await expect(matchSourceFiles(client({ data: null, error: { code: "57014", message: "timeout" } }), "u", {})).rejects.toThrow(/timeout/);
    const hits = await matchSourceFiles(
      client({
        data: [{ file_id: "f1", source: "onedrive", path: "Dokumente/a.pdf", name: "a.pdf", ext: "pdf", tier: 2, size_bytes: 5, mtime: null, combined_score: 0.5 }],
        error: null,
      }),
      "u",
      { queryText: "a" },
    );
    expect(hits[0]).toMatchObject({ file_id: "f1", ref: "onedrive:Dokumente/a.pdf", tier: 2, score: 0.5, promoted_item_id: null });
  });
});
