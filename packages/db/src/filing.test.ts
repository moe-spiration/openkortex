import { describe, expect, it } from "vitest";
import { withLocale } from "@kortex/i18n";
import {
  DEFAULT_FILING_TEMPLATE,
  MAX_FILE_NAME,
  duplicatesOf,
  filingDecision,
  filingFacts,
  filingOf,
  filingTemplateOf,
  isoDay,
  nextFreeStem,
  originalOf,
  keptDuplicates,
  recentFilings,
  withDuplicateDeleteRequest,
  withFilingRequest,
  renderFilingStem,
  validateFilingTemplate,
  windowsSafeStem,
  withOriginalEmbed,
  withoutOriginalEmbed,
  extensionOf,
} from "./filing";

const NOW = new Date("2026-11-28T10:00:00Z");

describe("filingFacts", () => {
  it("takes date, kind, counterparty and subject from the organizer hint", () => {
    const f = filingFacts(
      {
        type: "pdf",
        title: "Rechnung MediaMarkt",
        created_at: "2026-11-27T08:00:00Z",
        metadata: {
          filing_hint: {
            document_date: "2026-11-14",
            kind: "Rechnung",
            counterparty: "MediaMarkt",
            subject: "Fernseher LG OLED",
          },
        },
      },
      NOW,
    );
    expect(f).toEqual({
      date: "2026-11-14",
      dateSource: "document",
      kind: "Rechnung",
      counterparty: "MediaMarkt",
      subject: "Fernseher LG OLED",
    });
  });

  it("falls back to the receipt fields, the arrival date and the type", () => {
    const f = filingFacts(
      { type: "receipt", title: "Edeka 2026-11-02", created_at: "2026-11-03T12:00:00Z", metadata: { issuer: "Edeka", date: "2026-11-02" } },
      NOW,
    );
    expect(f.date).toBe("2026-11-02");
    expect(f.kind).toBe("Beleg");
    expect(f.counterparty).toBe("Edeka");
    // title repeated counterparty and date: nothing left
    expect(f.subject).toBeNull();

    const g = filingFacts({ type: "pdf", title: "Scan 0001", created_at: "2026-11-20T23:00:00Z", metadata: {} }, NOW);
    expect(g).toMatchObject({ date: "2026-11-20", dateSource: "arrival", kind: "Dokument", counterparty: null, subject: "Scan 0001" });
  });

  it("keeps at most six subject words and ignores impossible dates", () => {
    const f = filingFacts(
      {
        type: "pdf",
        title: "x",
        metadata: { filing_hint: { document_date: "2026-02-30", subject: "eins zwei drei vier fünf sechs sieben acht" } },
        created_at: "2026-11-01T00:00:00Z",
      },
      NOW,
    );
    expect(f.subject).toBe("eins zwei drei vier fünf sechs");
    expect(f.date).toBe("2026-11-01");
    expect(isoDay("Fri, 14 Nov 2026 09:00:00 +0000")).toBe("2026-11-14");
    expect(isoDay("1800-01-01")).toBeNull();
  });

  it("uses English labels in English", () => {
    withLocale("en", () => {
      expect(filingFacts({ type: "pdf", title: "a", metadata: {} }, NOW).kind).toBe("Document");
    });
  });
});

describe("renderFilingStem", () => {
  const facts = { date: "2026-11-14", dateSource: "document" as const, kind: "Rechnung", counterparty: "MediaMarkt", subject: "Fernseher LG OLED" };

  it("builds the plan's example", () => {
    expect(renderFilingStem(DEFAULT_FILING_TEMPLATE, facts, "pdf")).toBe("2026-11-14 Rechnung MediaMarkt Fernseher LG OLED");
  });

  it("drops empty placeholders and Windows-forbidden characters", () => {
    expect(renderFilingStem(DEFAULT_FILING_TEMPLATE, { ...facts, counterparty: null, subject: 'a/b: c*d? "e" <f>|g' }, "pdf")).toBe(
      "2026-11-14 Rechnung a b c d e f g",
    );
    expect(renderFilingStem("{kind} - {date}", { ...facts, subject: null }, "pdf")).toBe("Rechnung - 2026-11-14");
  });

  it("stays within 120 characters with extension and room for a suffix", () => {
    const long = { ...facts, kind: "K".repeat(60), counterparty: "C".repeat(60), subject: "S".repeat(60) };
    const stem = renderFilingStem(DEFAULT_FILING_TEMPLATE, long, "pdf");
    expect(`${stem} (99).pdf`.length).toBeLessThanOrEqual(MAX_FILE_NAME);
    expect(stem).not.toMatch(/[\s.]$/);
  });

  it("falls back to the default template for a broken one", () => {
    expect(filingTemplateOf("{nope}")).toBe(DEFAULT_FILING_TEMPLATE);
    expect(renderFilingStem("{nope}", facts, "pdf")).toBe("2026-11-14 Rechnung MediaMarkt Fernseher LG OLED");
  });

  it("is stable under the vault's own sanitising (no characters md-sync would change)", () => {
    const stem = renderFilingStem(DEFAULT_FILING_TEMPLATE, { ...facts, subject: "Vertrag .conflict-1 [[x]] #tag" }, "pdf");
    expect(stem).not.toMatch(/\.conflict-|[[\]#]/);
    expect(windowsSafeStem("CON")).toBe("CON_");
    expect(windowsSafeStem("...")).toBe("Dokument");
  });
});

describe("validateFilingTemplate", () => {
  it("accepts known placeholders and rejects the rest", () => {
    expect(validateFilingTemplate("{date} {subject}")).toEqual({ ok: true });
    expect(validateFilingTemplate("").ok).toBe(false);
    expect(validateFilingTemplate("plain").ok).toBe(false);
    expect(validateFilingTemplate("{date} {amount}")).toEqual({ ok: false, error: "Unbekannter Platzhalter: {amount}" });
    expect(validateFilingTemplate("{date}/{subject}").ok).toBe(false);
  });
});

describe("nextFreeStem", () => {
  it('appends " (2)", " (3)" on collisions and never returns a taken name', () => {
    const taken = new Set(["A", "A (2)"]);
    expect(nextFreeStem("A", (s) => taken.has(s))).toBe("A (3)");
    expect(nextFreeStem("B", (s) => taken.has(s))).toBe("B");
    expect(() => nextFreeStem("A", () => true, 5)).toThrow();
  });
  it("reads extensions", () => {
    expect(extensionOf("Scan.PDF")).toBe("pdf");
    expect(extensionOf("noext")).toBe("");
  });
});

describe("filingDecision", () => {
  it("files manual placements and sure organizers, asks below the threshold", () => {
    const base = { confidence: 0.9, review: false, isManualPlacement: false, threshold: 0.7 };
    expect(filingDecision(base)).toBe("file");
    expect(filingDecision({ ...base, confidence: 0.5 })).toBe("ask");
    expect(filingDecision({ ...base, confidence: 0.5, placeRequested: true })).toBe("file");
    expect(filingDecision({ ...base, confidence: 0.5, isManualPlacement: true })).toBe("file");
    expect(filingDecision({ ...base, threshold: 1 })).toBe("ask");
    expect(filingDecision({ ...base, confidence: null })).toBe("file");
  });
});

describe("embed", () => {
  it("puts the original on top once and follows a rename", () => {
    const a = withOriginalEmbed("# Titel\n\nText", "A.pdf");
    expect(a).toBe("![[A.pdf]]\n\n# Titel\n\nText");
    expect(withOriginalEmbed(a, "A.pdf")).toBe(a);
    expect(withOriginalEmbed(a, "B.pdf", "A.pdf")).toBe("![[B.pdf]]\n\n# Titel\n\nText");
    expect(withoutOriginalEmbed(a, "A.pdf")).toBe("# Titel\n\nText");
    expect(withoutOriginalEmbed(a, "Z.pdf")).toBe(a);
    expect(withOriginalEmbed("", "A.pdf")).toBe("![[A.pdf]]");
  });
});

describe("records", () => {
  it("reads filing, original and duplicate records defensively", () => {
    const meta = {
      filing: { state: "filed", from: "vault:00_Inbox/Dropzone/x.pdf", to: "vault:60_Documents/y.pdf", at: "2026-11-27T10:00:00Z", by: "dropzone", request: { action: "undo", at: "2026-11-28T09:00:00Z" } },
      original: { ref: "vault:60_Documents/y.pdf", hash: "file:abc", size_bytes: 12, mime_type: "application/pdf", confirmed_at: "2026-11-27T10:00:01Z" },
      duplicates: [{ ref: "vault:00_Inbox/Dropzone/Doppelt/x.pdf", at: "2026-11-28T08:00:00Z" }, { nope: 1 }],
    };
    expect(filingOf(meta)).toMatchObject({ state: "filed", request: { action: "undo" } });
    expect(originalOf(meta)?.ref).toBe("vault:60_Documents/y.pdf");
    expect(duplicatesOf(meta)).toEqual([{ ref: "vault:00_Inbox/Dropzone/Doppelt/x.pdf", name: "x.pdf", at: "2026-11-28T08:00:00Z", state: "kept" }]);
    expect(filingOf({ filing: { state: "weird", at: "x" } })).toBeNull();
    expect(originalOf(null)).toBeNull();
  });

  it("lists recent filings newest first", () => {
    const items = [
      { id: "a", metadata: { filing: { state: "filed", at: "2026-11-27T10:00:00Z", by: "dropzone" } } },
      { id: "b", metadata: { filing: { state: "filed", at: "2026-11-10T10:00:00Z", by: "dropzone" } } },
      { id: "c", metadata: { filing: { state: "ask", at: "2026-11-28T09:00:00Z", by: "dropzone" } } },
      { id: "d", metadata: {} },
    ];
    expect(recentFilings(items, NOW).map((i) => i.id)).toEqual(["c", "a"]);
  });
});

describe("requests from the app", () => {
  const filed = { filing: { state: "filed", from: "vault:00_Inbox/Dropzone/a.pdf", to: "vault:60_Documents/x.pdf", at: "2026-11-27T10:00:00Z", by: "dropzone" } };
  it("asks md-sync to undo a dropzone filing, and only that", () => {
    const m = withFilingRequest(filed, "undo", NOW);
    expect(filingOf(m)?.request).toEqual({ action: "undo", at: NOW.toISOString() });
    expect(withFilingRequest({ filing: { ...filed.filing, from: null, by: "sync" } }, "undo", NOW)).toBeNull();
    expect(withFilingRequest({}, "undo", NOW)).toBeNull();
    expect(withFilingRequest(filed, "place", NOW)).toBeNull();
    expect(filingOf(withFilingRequest({ filing: { ...filed.filing, state: "ask", to: null } }, "place", NOW))?.request?.action).toBe("place");
  });
  it("marks one kept copy for deletion and lists kept copies newest first", () => {
    const meta = {
      duplicates: [
        { ref: "vault:00_Inbox/Dropzone/Doppelt/a.pdf", name: "a.pdf", at: "2026-11-27T10:00:00Z", state: "kept" },
        { ref: "vault:00_Inbox/Dropzone/Doppelt/b.pdf", name: "b.pdf", at: "2026-11-28T09:00:00Z", state: "kept" },
      ],
    };
    const next = withDuplicateDeleteRequest(meta, "vault:00_Inbox/Dropzone/Doppelt/a.pdf");
    expect(duplicatesOf(next).map((d) => d.state)).toEqual(["delete_requested", "kept"]);
    expect(withDuplicateDeleteRequest(next, "vault:00_Inbox/Dropzone/Doppelt/a.pdf")).toBeNull();
    expect(keptDuplicates([{ id: "x", metadata: meta }]).map((i) => i.copy.name)).toEqual(["b.pdf", "a.pdf"]);
  });
});
