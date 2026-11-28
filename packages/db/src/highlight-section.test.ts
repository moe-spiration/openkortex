import { describe, expect, it } from "vitest";
import type { KortexClient } from "./client";
import { highlightRowsFromSection, parseHighlightSection, refreshHighlightSection, withHighlightSection } from "./highlight-section";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("highlight section", () => {
  it("renders highlights with page and note, and parses them back", () => {
    const md = withHighlightSection("# Buch\n\nText", [
      { id: A, quote_text: "Erstes  Zitat\nüber zwei Zeilen", note_text: "Wichtig", locator: { page: 12 } },
      { id: B, quote_text: "Zweites", locator: { cfi: "epubcfi(/6/2)" } },
    ]);
    expect(md).toBe(
      `# Buch\n\nText\n\n## Highlights\n\n- > Erstes Zitat über zwei Zeilen · S. 12 <!-- highlight:${A} -->\n  Wichtig\n- > Zweites <!-- highlight:${B} -->\n`,
    );
    expect(parseHighlightSection(md)).toEqual([
      { id: A, quote_text: "Erstes Zitat über zwei Zeilen", note_text: "Wichtig", page: 12 },
      { id: B, quote_text: "Zweites", note_text: null, page: null },
    ]);
  });

  it("is a fixed point, keeps foreign lines and the rest of the note", () => {
    const one = [{ id: A, quote_text: "Q" }];
    const md = withHighlightSection("Intro\n\n## Highlights\n\n- > eigene Zeile\nfreier Text\n\n## Danach\n\nEnde", one);
    expect(withHighlightSection(md, one)).toBe(md);
    expect(md).toContain("- > eigene Zeile");
    expect(md).toContain("freier Text");
    expect(md).toContain("## Danach\n\nEnde");
    // removing the last of ours keeps the user's lines, drops nothing else
    const none = withHighlightSection(md, []);
    expect(none).not.toContain("highlight:");
    expect(none).toContain("- > eigene Zeile");
  });

  it("leaves a note without highlights untouched and removes an empty section of ours", () => {
    expect(withHighlightSection("Text", [])).toBe("Text");
    const md = withHighlightSection("Text", [{ id: A, quote_text: "Q" }]);
    expect(withHighlightSection(md, [])).toBe("Text\n");
  });

  it("builds rows for a rebuild from the folder", () => {
    const md = withHighlightSection("x", [{ id: A, quote_text: "Q", locator: { page: 3 } }]) + "\n## Highlights2\n";
    const rows = highlightRowsFromSection(md, "u", "i", () => "new");
    expect(rows).toEqual([{ id: A, user_id: "u", item_id: "i", quote_text: "Q", note_text: null, locator: { page: 3 } }]);
  });
});

describe("highlight section and code fences", () => {
  it("ignores a ## Highlights heading inside a fenced code block", () => {
    const md = "Intro\n\n```md\n## Highlights\n- > not mine\n```\n\nEnde\n";
    const out = withHighlightSection(md, [{ id: "aaaaaaaa-1111-4111-8111-111111111111", quote_text: "Q" }]);
    expect(out.startsWith(md.trimEnd())).toBe(true);
    expect(out.match(/^## Highlights$/gm)?.length).toBe(2);
    expect(parseHighlightSection(md)).toBeNull();
  });
  it("does not end the section at a heading inside a fence", () => {
    const md = "## Highlights\n\n- > A <!-- highlight:aaaaaaaa-1111-4111-8111-111111111111 -->\n\n```\n## not a heading\n```\n";
    const out = withHighlightSection(md, []);
    expect(out).toContain("## not a heading");
  });
});

describe("refreshHighlightSection", () => {
  /** Minimal client: the entry changes once between read and write (an editor save). */
  function stub() {
    const item = { content_md: "Text", updated_at: "t1" };
    const writes: { content_md: string; at: string }[] = [];
    let raced = false;
    const chain = (table: string) => {
      const filters: Record<string, unknown> = {};
      let patch: { content_md: string } | null = null;
      const q = {
        select: () => (patch ? Promise.resolve(run()) : q),
        eq: (k: string, v: unknown) => ((filters[k] = v), q),
        is: (k: string, v: unknown) => ((filters[k] = v), q),
        order: () => Promise.resolve({ data: [{ id: "aaaaaaaa-1111-4111-8111-111111111111", quote_text: "Q", locator: {} }], error: null }),
        maybeSingle: () => Promise.resolve({ data: { ...item }, error: null }),
        update: (p: { content_md: string }) => ((patch = p), q),
      };
      const run = () => {
        if (!raced) {
          raced = true;
          item.content_md = "Text, im Editor geändert";
          item.updated_at = "t2";
        }
        if (filters.updated_at !== item.updated_at) return { data: [], error: null };
        item.content_md = patch!.content_md;
        item.updated_at = "t3";
        writes.push({ content_md: patch!.content_md, at: String(filters.updated_at) });
        return { data: [{ id: "x" }], error: null };
      };
      void table;
      return q;
    };
    return { client: { from: chain } as unknown as KortexClient, item, writes };
  }

  it("never overwrites an edit saved in between: it renders onto the newer version", async () => {
    const s = stub();
    expect(await refreshHighlightSection(s.client, "u", "i")).toBe(true);
    expect(s.writes).toHaveLength(1);
    expect(s.item.content_md).toContain("im Editor geändert");
    expect(s.item.content_md).toContain("## Highlights");
  });
});
