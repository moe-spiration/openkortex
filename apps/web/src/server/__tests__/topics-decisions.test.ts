import { reviewInstant, topicState } from "@kortex/plugins";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";
import type { AuthContext } from "../auth";
import { executeAction, undoAction } from "../chat/agent";
import { afterItemProcessed } from "../plugins/hooks";
import { createDecisionFor, reminderToStore } from "../plugins/decisions";
import { excludeFromTopicFor } from "../plugins/topics";
import { clearSensitiveCache } from "../sensitive";
import { FakeSupabase } from "./fake-supabase";
import { mockRouter, setup, USER_ID } from "./helpers";

/* Topic pages and the decision journal on the server: fake Supabase, a model that only answers. */

const TOPIC = "aaaa1111-1111-4111-8111-111111111111";
const ARTICLE = "bbbb2222-2222-4222-8222-222222222222";
const OTHER = "cccc3333-3333-4333-8333-333333333333";
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const quiet = () =>
  new MockLanguageModelV4({
    modelId: "mock-chat",
    doStream: async () => ({
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: "Ok." },
        { type: "text-end", id: "t" },
        { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
      ] as never[]),
    }),
  });

function make(extra: { plugins?: Record<string, unknown>; topicMeta?: Record<string, unknown> } = {}) {
  clearSensitiveCache();
  const db = new FakeSupabase({
    knowledge_items: [
      { id: TOPIC, user_id: USER_ID, title: "Agents", type: "concept", status: "processed", tags: ["ai"], content_md: "# Agents\n\nMy idea.\n", metadata: extra.topicMeta ?? {}, folder_path: "70_Objects/Concepts", updated_at: "2026-10-20" },
      { id: ARTICLE, user_id: USER_ID, title: "MCP servers", type: "article", status: "processed", tags: ["ai/mcp"], content_md: "x", metadata: {}, folder_path: "30_Clippings", updated_at: "2026-10-22" },
      { id: OTHER, user_id: USER_ID, title: "Sourdough", type: "recipe", status: "processed", tags: ["baking"], content_md: "y", metadata: {}, folder_path: "50_Recipes", updated_at: "2026-10-22" },
    ],
    item_chunks: [],
    action_items: [],
    folders: [],
    tags: [],
    user_settings: [{ user_id: USER_ID, locale: "de", plugins: extra.plugins ?? {} }],
    agent_jobs: [],
    agent_standing_orders: [],
  });
  db.authUser = { id: USER_ID };
  const s = setup({ db, models: mockRouter({ chat: quiet() }) });
  const auth: AuthContext = { userId: USER_ID, mode: "session", client: db.client };
  return { ...s, auth, ctx: { client: db.client, userId: USER_ID } };
}

const row = (db: FakeSupabase, id: string) => db.rows("knowledge_items").find((r) => r.id === id)! as Record<string, unknown>;
const jobs = (db: FakeSupabase) => db.rows("agent_jobs") as Array<{ skill: string | null; origin: string; plugin_id?: string; autonomy: string }>;

describe("topic pages: item hook", () => {
  it("assigns a new entry by tag and queues one update per day as an agent job", async () => {
    const { deps, db, auth } = make();
    const ran = await afterItemProcessed(deps, auth, ARTICLE);
    expect(ran.hooks).toEqual(["topics"]);
    const state = topicState(row(db, TOPIC).metadata);
    expect(state.pending).toEqual([ARTICLE]);
    expect(state.queued_on).toBe("2026-10-23");
    expect(jobs(db)).toHaveLength(1);
    expect(jobs(db)[0]).toMatchObject({ skill: "topic", origin: "plugin", plugin_id: "topics", autonomy: "self" });
    // The recipe does not fit; a second fitting entry the same day waits without a second job.
    await afterItemProcessed(deps, auth, OTHER);
    expect(topicState(row(db, TOPIC).metadata).pending).toEqual([ARTICLE]);
    db.rows("knowledge_items").push({ id: "dddd4444-4444-4444-8444-444444444444", user_id: USER_ID, title: "Agent loops", type: "note", status: "processed", tags: ["ai"], content_md: "z", metadata: {}, folder_path: "10_Notes" });
    await afterItemProcessed(deps, auth, "dddd4444-4444-4444-8444-444444444444");
    expect(topicState(row(db, TOPIC).metadata).pending).toHaveLength(2);
    expect(jobs(db)).toHaveLength(1);
  });

  it("uses embedding proximity when the database has it", async () => {
    const { deps, db, auth } = make();
    db.rpcHandlers.topic_similarity = () => [{ topic_id: TOPIC, similarity: 0.91 }];
    await afterItemProcessed(deps, auth, OTHER);
    expect(topicState(row(db, TOPIC).metadata).pending).toEqual([OTHER]);
  });

  it("does nothing while the plugin is off, and never feeds a topic with a sensitive entry", async () => {
    const off = make({ plugins: { topics: { enabled: false } } });
    expect((await afterItemProcessed(off.deps, off.auth, ARTICLE)).hooks).toEqual([]);
    expect(row(off.db, TOPIC).metadata).toEqual({});

    const s = make();
    s.db.rows("tags").push({ user_id: USER_ID, name: "ai/mcp", is_sensitive: true });
    expect((await afterItemProcessed(s.deps, s.auth, ARTICLE)).hooks).toEqual([]);
    expect(row(s.db, TOPIC).metadata).toEqual({});
  });

  it("never assigns an excluded entry again", async () => {
    const { deps, db, auth } = make({ topicMeta: { topic: { excluded: [ARTICLE] } } });
    await afterItemProcessed(deps, auth, ARTICLE);
    expect(topicState(row(db, TOPIC).metadata).pending).toEqual([]);
    expect(jobs(db)).toHaveLength(0);
  });
});

describe("topic pages: update and exclusion", () => {
  it("topic_update writes the agent's sections, links what was waiting, and undo restores both", async () => {
    const { db, ctx } = make({ topicMeta: { category: "AI", topic: { pending: [ARTICLE] } } });
    const res = await executeAction(ctx, { kind: "topic_update", item_id: TOPIC, state: "Moving fast.", new_points: ["[[MCP servers]]: a protocol"], questions: ["Which runtime?"] });
    expect(res.ok).toBe(true);
    const md = String(row(db, TOPIC).content_md);
    expect(md).toContain("## Stand\n\nMoving fast.");
    expect(md).toContain("## Neu seit letztem Mal\n\n- [[MCP servers]]: a protocol");
    expect(md).toContain("## Eigene Notizen\n\nMy idea.");
    expect(topicState(row(db, TOPIC).metadata)).toMatchObject({ items: [ARTICLE], pending: [] });
    expect((row(db, TOPIC).metadata as Record<string, unknown>).category).toBe("AI");
    await undoAction(ctx, res.undo!);
    expect(row(db, TOPIC).content_md).toBe("# Agents\n\nMy idea.\n");
    expect(topicState(row(db, TOPIC).metadata).pending).toEqual([ARTICLE]);

    const wrong = await executeAction(ctx, { kind: "topic_update", item_id: ARTICLE, state: "x" });
    expect(wrong.ok).toBe(false);
  });

  it("“Doesn't belong” takes the entry off the topic and its lines off the agent's sections", async () => {
    const { db, ctx } = make({ topicMeta: { topic: { items: [ARTICLE] } } });
    row(db, TOPIC).content_md = "# Agents\n\n## Neu seit letztem Mal\n\n- [[MCP servers]]: a protocol\n- [[Other]]: stays\n\n## Eigene Notizen\n\nAbout [[MCP servers]].\n";
    const { contentMd } = await excludeFromTopicFor(ctx, TOPIC, ARTICLE);
    expect(contentMd).not.toContain("- [[MCP servers]]");
    expect(contentMd).toContain("- [[Other]]: stays");
    expect(contentMd).toContain("About [[MCP servers]].");
    expect(topicState(row(db, TOPIC).metadata)).toMatchObject({ items: [], excluded: [ARTICLE] });
    await expect(excludeFromTopicFor(ctx, ARTICLE, TOPIC)).rejects.toThrow();
  });
});

describe("decision journal", () => {
  it("creates a decision in 10_Notes/Decisions with follow-ups after 3 and 6 months", async () => {
    const { db, ctx } = make();
    const now = new Date("2026-11-28T10:00:00Z");
    const made = await createDecisionFor(ctx, { title: "Move to Postgres 16", options: ["stay", "move"], confidence: 70 }, now);
    expect(made.path).toMatch(/^10_Notes\/Decisions\//);
    const r = row(db, made.id);
    expect(r).toMatchObject({ type: "decision", folder_path: "10_Notes/Decisions", remind_at: reviewInstant("2027-02-28") });
    expect(r.metadata).toEqual({ options: ["stay", "move"], confidence: 70, decided_at: "2026-11-28", review_dates: ["2027-02-28", "2027-05-28"] });
    expect(r.content_md).toBe("## Rückblick\n\n> Wie ist es gekommen?\n");
    // Marking the first review done moves the reminder to the second; after that it is cleared.
    expect(await reminderToStore(ctx, made.id, null, new Date("2027-02-28T09:00:00Z"))).toBe(reviewInstant("2027-05-28"));
    r.remind_at = reviewInstant("2027-05-28");
    expect(await reminderToStore(ctx, made.id, null, new Date("2027-05-28T09:00:00Z"))).toBeNull();
    expect(await reminderToStore(ctx, ARTICLE, null, now)).toBeNull();
    expect(await reminderToStore(ctx, made.id, "2027-01-01T08:00:00.000Z", now)).toBe("2027-01-01T08:00:00.000Z");
  });

  it("rejects an invalid frame", async () => {
    const { ctx } = make();
    await expect(createDecisionFor(ctx, { title: "x", confidence: 150 })).rejects.toThrow();
  });
});
