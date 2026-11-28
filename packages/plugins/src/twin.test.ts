import { describe, expect, it } from "vitest";
import {
  TWIN_HINTS_PER_WEEK,
  isExcluded,
  isoWeekKey,
  isPluginEnabled,
  mergeHints,
  mergeStatements,
  pageStatements,
  parseStatement,
  pluginOfJob,
  pluginOfTool,
  readExclusions,
  renderStatement,
  renderTodayMd,
  renderTopicsMd,
  renderTwinMd,
  suppressedKinds,
  twinPageMarkdown,
  twinPageState,
  voteHint,
  withTwinPageState,
  writeHintsSection,
  type TwinHintsWeek,
  type TwinPageState,
} from "./index";

const A = { id: "a", title: "MCP servers" };
const B = { id: "b", title: "Agent loops" };
const C = { id: "c", title: "Tagebuch" };
const none = { phrases: [], titles: [] };

describe("twin: manifest", () => {
  it("is opt-in and owns its job and tools", () => {
    expect(isPluginEnabled("twin", {})).toBe(false);
    expect(isPluginEnabled("twin", { twin: { enabled: true } })).toBe(true);
    expect(pluginOfJob("twin_update")).toBe("twin");
    expect(pluginOfTool("twin_update")).toBe("twin");
    expect(pluginOfTool("twin_context")).toBe("twin");
  });
});

describe("twin: statements", () => {
  it("renders a statement with sources and confidence and reads it back in both languages", () => {
    const de = renderStatement({ text: "Baut gern eigene Werkzeuge.", sources: [A, B], confidence: "high" }, "de");
    expect(de).toBe("Baut gern eigene Werkzeuge. (Quellen: [[MCP servers]], [[Agent loops]] · Sicherheit: hoch)");
    expect(parseStatement(de)).toEqual({ text: "Baut gern eigene Werkzeuge.", sources: ["MCP servers", "Agent loops"], confidence: "high" });
    expect(parseStatement(renderStatement({ text: "x", sources: [A], confidence: "low" }, "en"))?.confidence).toBe("low");
    expect(parseStatement("Mein eigener Satz")).toBeNull();
  });

  it("writes statements into a new page and keeps My notes", () => {
    const md = twinPageMarkdown("profile", "de").replace("## Eigene Notizen\n", "## Eigene Notizen\n\nIch bin Frühaufsteher.\n");
    const state: TwinPageState = { page: "profile", written: [], rejected: [] };
    const out = mergeStatements(md, state, [{ text: "Denkt in Systemen.", sources: [A], confidence: "medium" }], none, "de", "2026-11-28");
    expect(pageStatements(out.md)).toEqual(["Denkt in Systemen. (Quellen: [[MCP servers]] · Sicherheit: mittel)"]);
    expect(out.md).toContain("Ich bin Frühaufsteher.");
    expect(out.state.written).toHaveLength(1);
    expect(out.state.updated_on).toBe("2026-11-28");
  });

  it("the user wins: changed lines stay, deleted ones never come back, lines without sources are dropped", () => {
    const first = mergeStatements(
      twinPageMarkdown("thinking", "de"),
      { page: "thinking", written: [], rejected: [] },
      [
        { text: "Entscheidet schnell.", sources: [A], confidence: "low" },
        { text: "Liest viel über Agenten.", sources: [A, B], confidence: "high" },
      ],
      none,
      "de",
      "2026-11-21",
    );
    // The user deletes the first line and rewrites the second one.
    const edited = first.md
      .split("\n")
      .filter((l) => !l.includes("Entscheidet schnell"))
      .map((l) => (l.includes("Liest viel") ? "- Liest viel über Agenten, aber nur am Wochenende." : l))
      .join("\n");
    const next = mergeStatements(
      edited,
      first.state,
      [
        { text: "Entscheidet schnell.", sources: [A], confidence: "medium" },
        { text: "Liest viel über Agenten.", sources: [A], confidence: "high" },
        { text: "Plant gern.", sources: [], confidence: "low" },
        { text: "Mag Rezepte.", sources: [C], confidence: "low" },
      ],
      none,
      "de",
      "2026-11-28",
    );
    expect(pageStatements(next.md)).toEqual(["Liest viel über Agenten, aber nur am Wochenende.", "Mag Rezepte. (Quellen: [[Tagebuch]] · Sicherheit: niedrig)"]);
    expect(next.kept).toBe(1);
  });

  it("respects the exclusions page: phrases and entries", () => {
    const ex = readExclusions(`${twinPageMarkdown("exclusions", "de")}- Gesundheit\n- [[Tagebuch]]\n`);
    expect(ex).toEqual({ phrases: ["gesundheit"], titles: ["tagebuch"] });
    expect(isExcluded("Achtet auf seine Gesundheit.", [A], ex)).toBe(true);
    expect(isExcluded("Schreibt abends.", [C], ex)).toBe(true);
    expect(isExcluded("Schreibt abends.", [A], ex)).toBe(false);
    const out = mergeStatements(twinPageMarkdown("profile", "de"), { page: "profile", written: [], rejected: [] }, [{ text: "Achtet auf seine Gesundheit.", sources: [A], confidence: "high" }], ex, "de", "2026-11-28");
    expect(pageStatements(out.md)).toEqual([]);
  });

  it("reads and writes the page state in metadata, keeping other keys", () => {
    const meta = withTwinPageState({ kind: "x" }, { page: "topics", written: ["a"], rejected: ["b"] });
    expect(meta.kind).toBe("x");
    expect(twinPageState(meta)).toEqual({ page: "topics", written: ["a"], rejected: ["b"] });
    expect(twinPageState({})).toBeNull();
  });
});

describe("twin: hints (decision 7)", () => {
  it("keys a week by its ISO week", () => {
    expect(isoWeekKey("2026-11-28")).toBe("2026-W48");
    expect(isoWeekKey("2026-10-23")).toBe("2026-W43");
    expect(isoWeekKey("2027-01-01")).toBe("2026-W53");
  });

  const week: TwinHintsWeek = { week: "2026-W48", hints: [], generated_at: "" };
  const rules = { goals: false, suppressed: [], exclusions: none };

  it("keeps at most three a week, never goal gaps without goals, never without a source", () => {
    const out = mergeHints(
      week,
      [
        { kind: "goal_gap", text: "Ziel Marathon, aber keine Läufe notiert.", sources: [A] },
        { kind: "connection", text: "MCP und Agenten hängen zusammen.", sources: [A, B] },
        { kind: "blind_spot", text: "Nichts über Finanzen.", sources: [] },
        { kind: "blind_spot", text: "Kaum Notizen zu Meetings.", sources: [B] },
        { kind: "decision_lesson", text: "Schnelle Entscheidungen gingen gut aus.", sources: [C] },
        { kind: "connection", text: "Vierter Hinweis.", sources: [A] },
      ],
      rules,
      "2026-11-28T08:00:00Z",
    );
    expect(out.hints.map((h) => h.kind)).toEqual(["connection", "blind_spot", "decision_lesson"]);
    expect(out.hints).toHaveLength(TWIN_HINTS_PER_WEEK);
    expect(out.hints[0]!.id).toBe("2026-W48-1");
    // A second update in the same week adds nothing.
    expect(mergeHints(out, [{ kind: "connection", text: "Noch einer.", sources: [A] }], rules, "x").hints).toHaveLength(3);
    expect(mergeHints(week, [{ kind: "goal_gap", text: "Ziel ohne Tun.", sources: [A] }], { ...rules, goals: true }, "x").hints).toHaveLength(1);
  });

  it("stores votes and suppresses a kind the user keeps marking not helpful", () => {
    let w = mergeHints(week, [{ kind: "blind_spot", text: "Kaum Sport.", sources: [A] }], rules, "x");
    let fb = { kinds: {} };
    const v1 = voteHint(w, fb, w.hints[0]!.id, "not_helpful")!;
    expect(v1.week.hints[0]!.feedback).toBe("not_helpful");
    // Changing the vote moves the count.
    const v2 = voteHint(v1.week, v1.feedback, w.hints[0]!.id, "helpful")!;
    expect(v2.feedback.kinds.blind_spot).toEqual({ helpful: 1, not_helpful: 0 });
    w = { week: "2026-W49", hints: [{ id: "h", kind: "blind_spot", text: "y", sources: [A] }], generated_at: "" };
    fb = { kinds: { blind_spot: { helpful: 0, not_helpful: 1 } } };
    const v3 = voteHint(w, fb, "h", "not_helpful")!;
    expect(suppressedKinds(v3.feedback)).toEqual(["blind_spot"]);
    expect(mergeHints({ week: "2026-W50", hints: [], generated_at: "" }, [{ kind: "blind_spot", text: "z", sources: [A] }], { ...rules, suppressed: suppressedKinds(v3.feedback) }, "x").hints).toEqual([]);
    expect(voteHint(w, fb, "missing", "helpful")).toBeNull();
  });

  it("writes the week's hints into the profile page", () => {
    const w = mergeHints(week, [{ kind: "connection", text: "MCP und Agenten.", sources: [A] }], rules, "x");
    const md = writeHintsSection(twinPageMarkdown("profile", "de"), w, "de");
    expect(md).toContain("## Hinweise dieser Woche\n\n- **Querverbindung:** MCP und Agenten. ([[MCP servers]])");
    expect(md.indexOf("Hinweise dieser Woche")).toBeLessThan(md.indexOf("Eigene Notizen"));
  });
});

describe("views for outside agents", () => {
  it("today.md lists the stack, what was filed and the hints", () => {
    const md = renderTodayMd({
      date: "2026-11-28",
      tasks: [
        { id: "t1", title: "Steuer", due: "2026-11-27" },
        { id: "t2", title: "Später", due: "2026-12-10" },
      ],
      reminders: [{ id: "r1", title: "Garantie", remind_at: "2026-11-28T07:00:00Z" }],
      inbox: [{ id: "i1", title: "Neuer Link" }],
      filed: [{ id: "f1", title: "Rechnung", folder_path: "60_Documents" }],
      hints: [{ id: "h", kind: "connection", text: "Zwei Dinge hängen zusammen.", sources: [A] }],
    });
    expect(md).toContain("- Task: Steuer (overdue since 2026-11-27; task id t1)");
    expect(md).not.toContain("Später");
    expect(md).toContain("- Reminder: [[Garantie]] (id r1)");
    expect(md).toContain("- [[Rechnung]] in `60_Documents` (id f1)");
    expect(md).toContain("**Connection:** Zwei Dinge hängen zusammen.");
  });

  it("topics.md gives each topic its state line", () => {
    const md = renderTopicsMd([
      { id: "x", title: "Agents", content_md: "# Agents\n\n## Stand\n\nSchnell in Bewegung. Viel Neues.\n", metadata: { topic: { pending: ["aaaa1111-1111-4111-8111-111111111111"], updated_on: "2026-11-27" } }, updated_at: "" },
      { id: "y", title: "Brot", content_md: "# Brot\n", metadata: {}, updated_at: "" },
    ]);
    expect(md).toContain("- [[Agents]] (id x), 1 new waiting, updated 2026-11-27: Schnell in Bewegung.");
    expect(md).toContain("- [[Brot]] (id y): no state yet");
  });

  it("twin.md sums up the pages, the user's notes and the hints", () => {
    const profile = mergeStatements(twinPageMarkdown("profile", "de").replace("## Eigene Notizen\n", "## Eigene Notizen\n\nStimmt nur halb.\n"), { page: "profile", written: [], rejected: [] }, [{ text: "Denkt in Systemen.", sources: [A], confidence: "medium" }], none, "de", "d").md;
    const md = renderTwinMd(
      [
        { id: "p", key: "profile", content_md: profile },
        { id: "e", key: "exclusions", content_md: `${twinPageMarkdown("exclusions", "de")}- Gesundheit\n` },
      ],
      [{ id: "h", kind: "blind_spot", text: "Kaum Sport.", sources: [A], feedback: "helpful" }],
    );
    expect(md).toContain("## Profile (id p)\n\n- Denkt in Systemen. (Quellen: [[MCP servers]] · Sicherheit: mittel)");
    expect(md).toContain("Stimmt nur halb.");
    expect(md).toContain("## Topics\n\nNo statements yet.");
    expect(md).toContain("**Blind spot:** Kaum Sport. (user: helpful)");
    expect(md).toContain("Exclusions set by the user: 1.");
  });
});
