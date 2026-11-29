import { describe, expect, it } from "vitest";
import {
  fileMemorySettings,
  joinLines,
  localFoldersSettings,
  parseFolderLine,
  pluginById,
  sensitiveSettingBroken,
  settingsSchema,
  parseSourceLines,
  parseTierLines,
  readSections,
  FOLDER_CARD_SECTIONS,
  renderFolderCard,
  resolveOne,
  settingsFields,
  splitLines,
} from "./index";

describe("local folders settings", () => {
  it("reads sources without ever keeping a path", () => {
    expect(parseSourceLines(["onedrive = OneDrive", "nas", "vault = Vault", "C = x", "gdrive = C:\\Users\\me", "onedrive = again"])).toEqual([
      { id: "onedrive", label: "OneDrive" },
      { id: "nas", label: "nas" },
      { id: "gdrive", label: "gdrive" },
    ]);
  });

  it("reads folders of a source", () => {
    expect(parseFolderLine("onedrive:Gesundheit/Befunde")).toEqual({ source: "onedrive", folder: "Gesundheit/Befunde" });
    expect(parseFolderLine("nas")).toEqual({ source: "nas", folder: "" });
    expect(parseFolderLine("onedrive:../x")).toBeNull();
    expect(parseFolderLine("vault:10_Notes")).toBeNull();
    expect(localFoldersSettings({ sources: ["onedrive"], sensitive: ["onedrive:Gesundheit", 3] })).toEqual({
      sources: [{ id: "onedrive", label: "onedrive" }],
      sensitive: [{ source: "onedrive", folder: "Gesundheit" }],
    });
  });

  it("never lets a sensitive folder line fail open", () => {
    // "onedrive/Gesundheit" means "onedrive:Gesundheit".
    expect(parseFolderLine("onedrive/Gesundheit")).toEqual({ source: "onedrive", folder: "Gesundheit" });
    expect(parseFolderLine("onedrive\\Gesundheit\\Befunde")).toEqual({ source: "onedrive", folder: "Gesundheit/Befunde" });
    // Saving refuses a line that protects nothing, with a message that says which.
    const schema = settingsSchema(pluginById("local-folders")!).partial().strict();
    const bad = schema.safeParse({ sensitive: ["C:\\Users\\me\\Gesundheit"] });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.message).toContain("C:");
    expect(schema.safeParse({ sensitive: ["onedrive:Gesundheit", "nas/Privat"] }).success).toBe(true);
    // A stored broken line (older data) makes the scanner treat everything as sensitive.
    expect(sensitiveSettingBroken({ sensitive: ["onedrive:Gesundheit"] })).toBe(false);
    expect(sensitiveSettingBroken({ sensitive: ["C:\\Users\\Gesundheit"] })).toBe(true);
    expect(sensitiveSettingBroken({ sensitive: "onedrive:Gesundheit" })).toBe(true);
    expect(sensitiveSettingBroken({})).toBe(false);
  });

  it("reads tier rules and the night window", () => {
    expect(parseTierLines(["onedrive:Dokumente/Versicherungen = 3", "onedrive:Projekte=0", "onedrive:x = 7", "nope"])).toEqual([
      { source: "onedrive", folder: "Dokumente/Versicherungen", tier: 3 },
      { source: "onedrive", folder: "Projekte", tier: 0 },
    ]);
    expect(fileMemorySettings({ tiers: [], night_start: 22, night_end: 5 })).toEqual({ tiers: [], nightStart: 22, nightEnd: 5 });
    expect(fileMemorySettings({})).toEqual({ tiers: [], nightStart: 1, nightEnd: 6 });
  });

  it("shows list settings as one editable line", () => {
    const fields = settingsFields(resolveOne("local-folders", {})!.plugin);
    expect(fields.map((f) => [f.key, f.kind])).toEqual([
      ["sources", "lines"],
      ["sensitive", "lines"],
    ]);
    expect(joinLines(["a = A", "b"])).toBe("a = A; b");
    expect(splitLines(" a = A ;b;; ")).toEqual(["a = A", "b"]);
  });
});

describe("folder cards", () => {
  const files = [
    { name: "Police HUK Hausrat.pdf", ext: "pdf", size_bytes: 240 * 1024, mtime: "2024-03-01T09:00:00Z", kind: "Police", description: "Hausratversicherung" },
    { name: "Kündigung.docx", ext: "docx", size_bytes: 12 * 1024, mtime: "2019-05-02T09:00:00Z" },
  ];

  it("writes a new card with the files and an empty section for the user's notes", () => {
    const md = renderFolderCard(null, "Versicherungen", "onedrive:Dokumente/Versicherungen", files, "de");
    expect(md).toContain("# Versicherungen");
    expect(md).toContain("## Dateien");
    expect(md).toContain("`onedrive:Dokumente/Versicherungen` · 2 Dateien (1 PDF, 1 Word) · 2019–2024");
    expect(md).toContain("- **Police HUK Hausrat.pdf** · PDF · 240 KB · 2024-03-01 · Police: Hausratversicherung");
    expect(md.indexOf("Police HUK")).toBeLessThan(md.indexOf("Kündigung"));
    expect(md).toContain("## Eigene Notizen");
  });

  it("replaces only the files section and keeps the user's notes", () => {
    const first = renderFolderCard(null, "Versicherungen", "onedrive:Dokumente/Versicherungen", files, "de");
    const edited = first.replace("## Eigene Notizen\n", "## Eigene Notizen\n\nKündigung läuft bis Juni.\n");
    const next = renderFolderCard(edited, "Versicherungen", "onedrive:Dokumente/Versicherungen", files.slice(0, 1), "de");
    const { body } = readSections(FOLDER_CARD_SECTIONS, next);
    expect(body.own).toBe("Kündigung läuft bis Juni.");
    expect(body.files).not.toContain("Kündigung.docx");
    expect(body.files).toContain("1 Datei");
  });
});
