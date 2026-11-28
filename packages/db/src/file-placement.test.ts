import { describe, expect, it } from "vitest";
import { placementQuery, placementRef, proposeSourceFolder } from "./file-memory";
import { filingOf, withFilingRequest } from "./filing";

/* Dropzone filing next to related files: the proposal of a source folder (pure). */

const hit = (source: string, path: string, score: number, extra: { kind?: string | null; sensitive?: boolean } = {}) => ({
  source,
  path,
  score,
  kind: extra.kind ?? null,
  sensitive: extra.sensitive ?? false,
});

describe("source folder proposal", () => {
  it("proposes the folder that holds most of the related files, surer with a matching kind", () => {
    const hits = [
      hit("onedrive", "Dokumente/Versicherungen/Police HUK.pdf", 0.03, { kind: "policy" }),
      hit("onedrive", "Dokumente/Versicherungen/Beitrag 2024.pdf", 0.02, { kind: "policy" }),
      hit("onedrive", "Dokumente/Versicherungen/Kündigung.pdf", 0.02),
      hit("onedrive", "Dokumente/Versicherungen/Schaden.pdf", 0.01),
      hit("nas", "Scans/scan1.pdf", 0.005),
    ];
    const sure = proposeSourceFolder(hits, { kind: "Policy" });
    expect(sure).toMatchObject({ source: "onedrive", folder: "Dokumente/Versicherungen", neighbours: 4 });
    expect(sure!.confidence).toBeGreaterThanOrEqual(0.9);
    const unsure = proposeSourceFolder(hits);
    expect(unsure!.confidence).toBeLessThan(sure!.confidence);
    expect(placementRef(sure!)).toBe("onedrive:Dokumente/Versicherungen");
  });

  it("needs two related files, never proposes a sensitive folder, the vault or an unreachable source", () => {
    expect(proposeSourceFolder([hit("onedrive", "A/x.pdf", 1)])).toBeNull();
    expect(proposeSourceFolder([hit("onedrive", "Gesundheit/a.pdf", 1), hit("onedrive", "Gesundheit/b.pdf", 1, { sensitive: true })])).toBeNull();
    expect(proposeSourceFolder([hit("vault", "60_Documents/a.pdf", 1), hit("vault", "60_Documents/b.pdf", 1)])).toBeNull();
    expect(proposeSourceFolder([hit("nas", "A/a.pdf", 1), hit("nas", "A/b.pdf", 1)], { sources: ["onedrive"] })).toBeNull();
    // Folders compare case-insensitively (Windows), the proposal keeps the spelling of the first hit.
    expect(proposeSourceFolder([hit("onedrive", "Steuer/a.pdf", 0.5), hit("onedrive", "steuer/b.pdf", 0.5)])).toMatchObject({ folder: "Steuer", neighbours: 2 });
  });

  it("builds a full-text query from the title and the recognised facts", () => {
    expect(placementQuery({ title: "Police Hausrat", metadata: { filing_hint: { counterparty: "HUK-Coburg", kind: "Police" } } })).toBe("huk or coburg or police or hausrat");
  });
});

describe("Wohin? with a proposed source folder", () => {
  const asked = { filing: { state: "ask", from: "vault:00_Inbox/Dropzone/scan.pdf", to: null, at: "2026-11-28T10:00:00Z", by: "dropzone", proposal: { source: "onedrive", folder: "Dokumente/Versicherungen", confidence: 0.6 } } };
  const now = new Date("2026-11-28T11:00:00Z");

  it("keeps the proposal and asks md-sync to file next to the related files", () => {
    expect(filingOf(asked)?.proposal).toEqual({ source: "onedrive", folder: "Dokumente/Versicherungen", confidence: 0.6 });
    const meta = withFilingRequest(asked, "place", now, "source");
    expect(filingOf(meta)?.request).toEqual({ action: "place", at: now.toISOString(), target: "source" });
    // "File here" (vault) still works as before.
    expect(filingOf(withFilingRequest(asked, "place", now))?.request).toEqual({ action: "place", at: now.toISOString() });
  });

  it("refuses a source filing without a proposal", () => {
    const plain = { filing: { ...asked.filing, proposal: undefined } };
    expect(withFilingRequest(plain, "place", now, "source")).toBeNull();
  });
});
