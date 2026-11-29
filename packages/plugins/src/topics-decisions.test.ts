import { validateTypeMetadata } from "@kortex/db/type-registry";
import { describe, expect, it } from "vitest";
import {
  TOPIC_MIN_SIMILARITY,
  addMonths,
  decisionDefaults,
  decisionMarkdown,
  excludeFromTopic,
  foldPending,
  matchTopics,
  nextReview,
  readTopic,
  reminderAfterDone,
  removeTopicLinks,
  resolveAll,
  reviewInstant,
  topicState,
  topicThreshold,
  updateDue,
  withPending,
  withTopicState,
  writeTopic,
} from "./index";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const T1 = "33333333-3333-4333-8333-333333333333";
const T2 = "44444444-4444-4444-8444-444444444444";
const ids = (n: number) => Array.from({ length: n }, (_, i) => `55555555-5555-4555-8555-${String(i).padStart(12, "0")}`);

describe("topic pages", () => {
  it("are on by default, the decision journal too", () => {
    const on = resolveAll({}).filter((r) => r.enabled).map((r) => r.plugin.id);
    expect(on).toEqual(expect.arrayContaining(["topics", "decisions"]));
  });

  it("reads and writes the topic state in the concept's metadata (valid against the registry)", () => {
    expect(topicState(undefined)).toEqual({ items: [], pending: [], excluded: [] });
    const meta = withTopicState({ category: "AI" }, { items: [A], pending: [B], excluded: [], updated_on: "2026-11-28" });
    expect(meta).toEqual({ category: "AI", topic: { items: [A], pending: [B], updated_on: "2026-11-28" } });
    expect(validateTypeMetadata("concept", meta).ok).toBe(true);
    expect(topicState({ topic: { items: [A, A, "nope"], updated_on: "28.11." } })).toEqual({ items: [A], pending: [], excluded: [] });
    expect(withTopicState({ topic: { items: [A] } }, { items: [], pending: [], excluded: [] })).toEqual({});
  });

  it("assigns by embedding proximity or by tags, never a topic to itself", () => {
    const topics = [
      { id: T1, title: "Agents", tags: ["ai"], metadata: {} },
      { id: T2, title: "Running", tags: [], metadata: {} },
    ];
    const item = { id: A, title: "MCP servers", tags: ["ai/mcp"], type: "article" };
    expect(matchTopics(item, topics).map((m) => [m.id, m.reason])).toEqual([[T1, "tag"]]);
    expect(matchTopics(item, topics, new Map([[T2, 0.9]])).map((m) => [m.id, m.reason])).toEqual([
      [T2, "embedding"],
      [T1, "tag"],
    ]);
    // A tag segment equal to the topic's title also counts.
    expect(matchTopics({ ...item, tags: ["sport/running"] }, topics).map((m) => m.id)).toEqual([T2]);
    expect(matchTopics({ ...item, id: T1, type: "concept" }, topics)).toEqual([]);
    expect(matchTopics({ ...item, tags: [] }, topics, new Map([[T1, TOPIC_MIN_SIMILARITY - 0.01]]))).toEqual([]);
  });

  it("never assigns an excluded entry again, and exclusions make a topic stricter", () => {
    const s = excludeFromTopic({ items: [A], pending: [], excluded: [] }, A);
    expect(s).toEqual({ items: [], pending: [], excluded: [A] });
    const topic = { id: T1, title: "Agents", tags: ["ai"], metadata: withTopicState({}, s) };
    expect(matchTopics({ id: A, title: "x", tags: ["ai"], type: "note" }, [topic], new Map([[T1, 0.99]]))).toEqual([]);
    const strict = { items: [], pending: [], excluded: ids(3) };
    expect(topicThreshold(strict)).toBeGreaterThan(TOPIC_MIN_SIMILARITY);
    expect(topicThreshold({ ...strict, excluded: ids(50) })).toBeCloseTo(TOPIC_MIN_SIMILARITY + 0.08);
    const sharp = { id: T1, title: "Agents", tags: ["ai"], metadata: withTopicState({}, strict) };
    // After three exclusions a tag alone is not enough.
    expect(matchTopics({ id: B, title: "x", tags: ["ai"], type: "note" }, [sharp])).toEqual([]);
    expect(matchTopics({ id: B, title: "x", tags: ["ai"], type: "note" }, [sharp], new Map([[T1, 0.7]]))).toHaveLength(1);
  });

  it("updates at most once per day and folds what was waiting", () => {
    let s = withPending({ items: [], pending: [], excluded: [] }, A);
    expect(withPending(s, A)).toBe(s);
    expect(updateDue(s, "2026-11-28")).toBe(true);
    expect(updateDue({ ...s, queued_on: "2026-11-28" }, "2026-11-28")).toBe(false);
    s = foldPending(s, "2026-11-28");
    expect(s).toEqual({ items: [A], pending: [], excluded: [], updated_on: "2026-11-28" });
    expect(updateDue(withPending(s, B), "2026-11-28")).toBe(false);
    expect(updateDue(withPending(s, B), "2026-11-29")).toBe(true);
    expect(updateDue(s, "2026-11-29")).toBe(false); // nothing waiting
  });

  it("writes the agent's sections and keeps the user's notes", () => {
    const md = "# Agents\n\nMy own idea.\n";
    const next = writeTopic(md, { state: "Moving fast.", new_points: ["[[MCP servers]]: a new protocol"], contradictions: [], questions: ["Which runtime?"] }, "de");
    expect(next).toContain("## Stand\n\nMoving fast.");
    expect(next).toContain("## Neu seit letztem Mal\n\n- [[MCP servers]]: a new protocol");
    expect(next).toContain("## Eigene Notizen\n\nMy own idea.");
    const read = readTopic(next);
    expect(read.body.questions).toBe("- Which runtime?");
    expect(read.body.own).toBe("My own idea.");
    // "Doesn't belong" takes the lines that link to the entry off the agent's sections only.
    const own = next.replace("My own idea.", "My own idea about [[MCP servers]].");
    const cleaned = removeTopicLinks(own, "mcp servers");
    expect(cleaned).not.toContain("- [[MCP servers]]: a new protocol");
    expect(cleaned).toContain("My own idea about [[MCP servers]].");
    expect(removeTopicLinks(md, "nothing")).toBe(md);
  });
});

describe("decision journal", () => {
  it("adds calendar months and keeps the end of a month", () => {
    expect(addMonths("2026-11-28", 3)).toBe("2027-02-28");
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonths("2026-08-31", 6)).toBe("2027-02-28");
    expect(addMonths("2026-01-15", 6)).toBe("2026-07-15");
  });

  it("sets the follow-ups after 3 and 6 months with the first one as reminder", () => {
    const d = decisionDefaults({ options: ["A", "B"], confidence: 70 }, "2026-11-28");
    expect(d.metadata).toEqual({ options: ["A", "B"], confidence: 70, decided_at: "2026-11-28", review_dates: ["2027-02-28", "2027-05-28"] });
    expect(d.remind_at).toBe(reviewInstant("2027-02-28"));
    expect(validateTypeMetadata("decision", d.metadata).ok).toBe(true);
    // An older decision entered later: only reviews still ahead count.
    const old = decisionDefaults({ decided_at: "2026-07-01" }, "2026-11-28");
    expect(old.metadata.review_dates).toEqual(["2026-10-01", "2027-01-01"]);
    expect(old.remind_at).toBe(reviewInstant("2027-01-01"));
    expect(decisionDefaults({ decided_at: "2025-01-01" }, "2026-11-28").remind_at).toBeNull();
  });

  it("moves the reminder to the next review when one is marked done", () => {
    const meta = { review_dates: ["2027-02-28", "2027-05-28"] };
    expect(nextReview(meta, "2027-02-28")).toBe("2027-05-28");
    expect(reminderAfterDone("decision", meta, "2027-03-01")).toBe(reviewInstant("2027-05-28"));
    expect(reminderAfterDone("decision", meta, "2027-06-01")).toBeNull();
    expect(reminderAfterDone("note", meta, "2027-03-01")).toBeNull();
  });

  it("starts the body with the review section and its question", () => {
    expect(decisionMarkdown("de", "Why now")).toBe("Why now\n\n## Rückblick\n\n> Wie ist es gekommen?\n");
    expect(decisionMarkdown("en")).toBe("## Review\n\n> How did it turn out?\n");
  });

  it("validates the decision's metadata against the registry", () => {
    expect(validateTypeMetadata("decision", { confidence: 101 }).ok).toBe(false);
    expect(validateTypeMetadata("decision", { decided_at: "28.11.2026" }).ok).toBe(false);
    expect(validateTypeMetadata("decision", { expectation: "Faster releases", assumptions: ["Team stays"] }).ok).toBe(true);
  });
});
