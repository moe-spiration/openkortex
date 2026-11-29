import { describe, expect, it } from "vitest";
import { filingLine, filingViewOf } from "./filing-view";

const base = { state: "filed", by: "dropzone", fromName: "scan_0042.pdf", toFolder: "60_Documents/Steuern", requested: null } as const;

describe("filingLine", () => {
  it("says where a dropped file went, in German", () => {
    expect(filingLine(base)).toBe("abgelegt von scan_0042.pdf nach 60_Documents/Steuern");
    expect(filingLine({ ...base, by: "sync" })).toBe("in 60_Documents/Steuern geholt");
    expect(filingLine({ ...base, state: "ask" })).toBe("Wohin? scan_0042.pdf wartet in der Dropzone");
    expect(filingLine({ ...base, requested: "undo" })).toBe("Rückgängig angefragt");
  });
});

describe("filingViewOf", () => {
  it("reads the filing and the original, null without either", () => {
    expect(filingViewOf({})).toBeNull();
    expect(
      filingViewOf({
        filing: { state: "filed", from: "vault:00_Inbox/Dropzone/scan.pdf", to: "vault:60_Documents/a b.pdf", at: "2026-11-28T09:00:00Z", by: "dropzone" },
        original: { ref: "vault:60_Documents/a b.pdf", confirmed_at: "2026-11-28T09:00:01Z" },
      }),
    ).toEqual({ state: "filed", by: "dropzone", fromName: "scan.pdf", toName: "a b.pdf", toFolder: "60_Documents", requested: null, originalName: "a b.pdf", confirmed: true, proposal: null });
  });

  it("shows a source folder next to related files (file memory) and offers it while Kortex asks", () => {
    const asked = filingViewOf({
      filing: { state: "ask", from: "vault:00_Inbox/Dropzone/scan.pdf", to: null, at: "2026-11-28T09:00:00Z", by: "dropzone", proposal: { source: "onedrive", folder: "Dokumente/Versicherungen", confidence: 0.6 } },
    })!;
    expect(asked.proposal).toBe("onedrive:Dokumente/Versicherungen");
    expect(filingLine(asked)).toBe("Wohin? scan.pdf wartet in der Dropzone; ähnliche Dateien liegen in onedrive:Dokumente/Versicherungen");
    const filed = filingViewOf({
      filing: { state: "filed", from: "vault:00_Inbox/Dropzone/scan.pdf", to: "onedrive:Dokumente/Versicherungen/2026-11-14 Police.pdf", at: "2026-11-28T09:00:00Z", by: "dropzone" },
      original: { ref: "onedrive:Dokumente/Versicherungen/2026-11-14 Police.pdf" },
    })!;
    expect(filed.toFolder).toBe("onedrive:Dokumente/Versicherungen");
    expect(filingLine(filed)).toBe("abgelegt von scan.pdf nach onedrive:Dokumente/Versicherungen");
  });
});
