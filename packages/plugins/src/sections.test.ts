import { describe, expect, it } from "vitest";
import { listPoints, readSections, removeListPoint, toBullets, writeSection, type SectionDef } from "./sections";

const DEFS: SectionDef[] = [
  { key: "state", headings: { en: "Status", de: "Stand" }, owner: "plugin" },
  { key: "open", headings: { en: "Open questions", de: "Offene Fragen" }, owner: "plugin" },
  { key: "own", headings: { en: "My notes", de: "Eigene Notizen" }, owner: "user" },
];

describe("managed sections", () => {
  it("inserts sections in order and keeps free text as the user's section", () => {
    const md = "# Topic\n\nSome thoughts of mine.\n";
    const a = writeSection(DEFS, md, "open", toBullets(["Why?", "  When  "]), "de");
    expect(a).toBe("# Topic\n\n## Offene Fragen\n\n- Why?\n- When\n\n## Eigene Notizen\n\nSome thoughts of mine.\n");
    const b = writeSection(DEFS, a, "state", "All good.", "en");
    expect(b.indexOf("## Status")).toBeLessThan(b.indexOf("## Offene Fragen"));
    expect(readSections(DEFS, b).body).toEqual({ state: "All good.", open: "- Why?\n- When", own: "Some thoughts of mine." });
    expect(listPoints(readSections(DEFS, b).body.open!)).toEqual(["Why?", "When"]);
  });

  it("replaces an existing section, reads both languages, never writes the user's section from code", () => {
    const md = "## Stand\n\nold\n\n## My notes\n\nmine\n";
    const next = writeSection(DEFS, md, "state", "new", "en");
    expect(next).toBe("## Stand\n\nnew\n\n## My notes\n\nmine\n");
    expect(() => writeSection(DEFS, md, "own", "x", "en")).toThrow(/belongs to the user/);
    expect(writeSection(DEFS, md, "own", "x", "en", { asUser: true })).toContain("## My notes\n\nx\n");
  });

  it("removes one point and leaves the rest", () => {
    const md = "## Open questions\n\n- a\n- [x] done\n- b\n";
    expect(removeListPoint(DEFS, md, "open", "a")).toBe("## Open questions\n\n- [x] done\n- b\n");
    expect(removeListPoint(DEFS, md, "open", "zzz")).toBe(md);
    expect(listPoints("- a\n- [x] done\n- b")).toEqual(["a", "b"]);
  });
});
