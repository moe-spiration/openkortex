import { pageStatements, readSections, TWIN_FOLDER, TWIN_SECTIONS, twinPageState } from "@kortex/plugins";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import { describe, expect, it } from "vitest";
import type { AuthContext } from "../auth";
import { executeAction, undoAction } from "../chat/agent";
import { createAgentTools } from "../chat/agent-tools";
import { runTwinUpdates } from "../plugins/twin-cron";
import { loadTwinPages, rateTwinHint, twinContext, twinHintsFor, twinWeek } from "../plugins/twin";
import { clearSensitiveCache } from "../sensitive";
import { pluginBudgetExceeded } from "../limits/usage";
import { loadLifeSource } from "../life/source";
import { FakeSupabase } from "./fake-supabase";
import { mockRouter, NOW, setup, USER_ID } from "./helpers";

/* Digital twin on the server: fake Supabase, no network. */

const NOTE = "aaaa1111-1111-4111-8111-111111111111";
const SECRET = "bbbb2222-2222-4222-8222-222222222222";
const DIARY = "cccc3333-3333-4333-8333-333333333333";
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function agentModel(calls: Array<{ tool: string; input: unknown }>) {
  let step = 0;
  return new MockLanguageModelV4({
    modelId: "mock-chat",
    doStream: async () => {
      const call = calls[step++];
      const parts: unknown[] = call
        ? [
            { type: "stream-start", warnings: [] },
            { type: "tool-call", toolCallId: `c${step}`, toolName: call.tool, input: JSON.stringify(call.input) },
            { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_use" }, usage },
          ]
        : [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: "Twin aktualisiert." },
            { type: "text-end", id: "t" },
            { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
          ];
      return { stream: convertArrayToReadableStream(parts as never[]) };
    },
  });
}

function make(opts: { plugins?: Record<string, unknown>; chat?: MockLanguageModelV4 } = {}) {
  clearSensitiveCache();
  const db = new FakeSupabase({
    knowledge_items: [
      { id: NOTE, user_id: USER_ID, title: "MCP servers", type: "article", status: "processed", tags: ["ai/mcp"], content_md: "x", summary: "About MCP", metadata: {}, folder_path: "30_Clippings", created_at: "2026-10-20T10:00:00Z", updated_at: "2026-10-20T10:00:00Z" },
      { id: SECRET, user_id: USER_ID, title: "Befund", type: "note", status: "processed", tags: ["health"], content_md: "y", summary: null, metadata: {}, folder_path: "10_Notes/Arzt", created_at: "2026-10-21T10:00:00Z", updated_at: "2026-10-21T10:00:00Z" },
      { id: DIARY, user_id: USER_ID, title: "Tagebuch", type: "note", status: "processed", tags: [], content_md: "z", summary: null, metadata: {}, folder_path: "10_Notes", created_at: "2026-10-21T10:00:00Z", updated_at: "2026-10-21T10:00:00Z" },
    ],
    item_chunks: [],
    action_items: [],
    folders: [{ id: "f1", user_id: USER_ID, folder_path: "10_Notes/Arzt", name: "Arzt", is_sensitive: true }],
    tags: [],
    user_settings: [{ user_id: USER_ID, locale: "de", plugins: opts.plugins ?? { twin: { enabled: true } }, weekly_digest_day: 5 }],
    user_insights: [],
    agent_jobs: [],
    agent_standing_orders: [],
    cron_runs: [],
  });
  db.authUser = { id: USER_ID };
  const s = setup({ db, models: mockRouter({ chat: opts.chat ?? agentModel([]) }) });
  const auth: AuthContext = { userId: USER_ID, mode: "session", client: db.client };
  return { ...s, auth, ctx: { client: db.client, userId: USER_ID } };
}

const page = async (ctx: { client: FakeSupabase["client"]; userId: string }, key: string) => (await loadTwinPages(ctx)).find((p) => p.key === key)!;

describe("digital twin: pages", () => {
  it("creates the five pages, writes statements with sources and never cites a sensitive entry", async () => {
    const { ctx, db } = make();
    const res = await executeAction(ctx, {
      kind: "twin_update",
      pages: { profile: [{ text: "Baut gern eigene Werkzeuge.", sources: [NOTE, SECRET], confidence: "medium" }, { text: "Ist krank.", sources: [SECRET], confidence: "high" }] },
      hints: [{ kind: "connection", text: "MCP und Agenten hängen zusammen.", sources: [NOTE] }],
    });
    expect(res.ok).toBe(true);
    const pages = await loadTwinPages(ctx);
    expect(pages.map((p) => p.key).sort()).toEqual(["evolution", "exclusions", "profile", "thinking", "topics"]);
    expect(db.rows("knowledge_items").filter((r) => r.folder_path === TWIN_FOLDER).every((r) => r.is_manual_placement === true && r.type === "note")).toBe(true);
    const profile = await page(ctx, "profile");
    expect(profile.title).toBe("Profil");
    // The sensitive source is dropped; a statement left without a source is not written.
    expect(pageStatements(profile.content_md)).toEqual(["Baut gern eigene Werkzeuge. (Quellen: [[MCP servers]] · Sicherheit: mittel)"]);
    expect(readSections(TWIN_SECTIONS, profile.content_md).body.hints).toContain("**Querverbindung:** MCP und Agenten hängen zusammen.");
    expect(twinPageState(profile.metadata)?.written).toHaveLength(1);

    // Undo puts the pages back as they were before the update (the hints of the week stay).
    expect((await undoAction(ctx, res.undo!)).ok).toBe(true);
    expect(pageStatements((await page(ctx, "profile")).content_md)).toEqual([]);
  });

  it("the user wins: edited and deleted lines and the exclusions hold on the next update", async () => {
    const { ctx, db } = make();
    await executeAction(ctx, { kind: "twin_update", pages: { thinking: [{ text: "Entscheidet schnell.", sources: [NOTE], confidence: "low" }, { text: "Schreibt abends.", sources: [DIARY], confidence: "low" }] } });
    const p = await page(ctx, "thinking");
    const row = db.rows("knowledge_items").find((r) => r.id === p.id)!;
    row.content_md = String(row.content_md).replace(/- Entscheidet schnell\..*\n/, "").replace(/- Schreibt abends\..*\n/, "- Schreibt abends, wenn es ruhig ist.\n");
    const ex = await page(ctx, "exclusions");
    const exRow = db.rows("knowledge_items").find((r) => r.id === ex.id)!;
    exRow.content_md = `${String(exRow.content_md)}- [[Tagebuch]]\n`;
    await executeAction(ctx, {
      kind: "twin_update",
      pages: { thinking: [{ text: "Entscheidet schnell.", sources: [NOTE], confidence: "high" }, { text: "Führt Tagebuch.", sources: [DIARY], confidence: "high" }, { text: "Liest Fachartikel.", sources: [NOTE], confidence: "medium" }] },
    });
    expect(pageStatements((await page(ctx, "thinking")).content_md)).toEqual(["Schreibt abends, wenn es ruhig ist.", "Liest Fachartikel. (Quellen: [[MCP servers]] · Sicherheit: mittel)"]);
  });
});

describe("digital twin: hints (decision 7)", () => {
  it("at most three a week, no goal gaps without goals, votes are stored", async () => {
    const { ctx } = make();
    // executeAction runs on the real clock (like in the app).
    const week = twinWeek(new Date());
    await executeAction(ctx, {
      kind: "twin_update",
      hints: [
        { kind: "blind_spot", text: "Kaum Notizen zu Finanzen.", sources: [NOTE] },
        { kind: "goal_gap", text: "Ziel ohne Tun.", sources: [NOTE] },
        { kind: "connection", text: "Zwei Themen hängen zusammen.", sources: [NOTE] },
        { kind: "decision_lesson", text: "Schnell war gut.", sources: [DIARY] },
        { kind: "connection", text: "Noch eine Verbindung.", sources: [NOTE] },
      ],
    });
    const shown = await twinHintsFor(ctx);
    expect(shown.on).toBe(true);
    // No goals connector in this edition/test: no "goals vs. activity".
    expect(shown.hints.map((h) => h.kind)).toEqual(["blind_spot", "connection", "decision_lesson"]);
    const after = await rateTwinHint(ctx, week, shown.hints[0]!.id, "not_helpful");
    expect(after[0]!.feedback).toBe("not_helpful");
    const context = await twinContext(ctx);
    expect((context.hints as { room_left: number }).room_left).toBe(0);
    // The context never carries a sensitive entry.
    expect(JSON.stringify(context)).not.toContain("Befund");
  });

  it("nothing while the plugin is off", async () => {
    const { ctx } = make({ plugins: {} });
    expect(await twinHintsFor(ctx, NOW)).toMatchObject({ on: false, hints: [] });
  });
});

describe("digital twin: agent and weekly cron", () => {
  it("offers twin_context only while the plugin is on", () => {
    const noop = new Proxy({}, { get: () => () => undefined });
    const env = (on: boolean) => ({ registry: noop, events: noop, deps: noop, models: noop, base: {}, noteId: null, auth: { userId: USER_ID, mode: "session", client: new FakeSupabase().client }, autonomy: "self", pluginOn: (id: string) => id !== "twin" || on });
    expect(Object.keys(createAgentTools(env(true) as never))).toEqual(expect.arrayContaining(["twin_context", "twin_update"]));
    const off = Object.keys(createAgentTools(env(false) as never));
    expect(off).not.toContain("twin_context");
    expect(off).not.toContain("twin_update");
  });

  it("runs once a week on the digest day as an agent job of the plugin and writes the pages", async () => {
    const chat = agentModel([
      { tool: "twin_context", input: {} },
      { tool: "twin_update", input: { pages: { topics: [{ text: "Arbeitet viel an MCP.", sources: [NOTE], confidence: "medium" }] } } },
    ]);
    const { deps, db, ctx } = make({ chat });
    const runs = await runTwinUpdates(deps);
    expect(runs).toMatchObject([{ user_id: USER_ID, status: "started" }]);
    expect(db.rows("agent_jobs")[0]).toMatchObject({ skill: "twin", origin: "plugin", plugin_id: "twin", autonomy: "self", status: "done" });
    expect(pageStatements((await page(ctx, "topics")).content_md)).toEqual(["Arbeitet viel an MCP. (Quellen: [[MCP servers]] · Sicherheit: mittel)"]);
    expect(db.rows("cron_runs")[0]).toMatchObject({ job: "twin_update", period: "2026-W43", status: "done" });
    // The same week is not run again.
    expect(await runTwinUpdates(deps)).toEqual([]);
  });

  it("skips users with the twin off (the default)", async () => {
    const { deps, db } = make({ plugins: {} });
    expect(await runTwinUpdates(deps)).toEqual([]);
    expect(db.rows("cron_runs")).toEqual([]);
  });
});

describe("digital twin: guards (review)", () => {
  it("twin_update and its undo refuse while the plugin is off", async () => {
    const { ctx, db } = make({ plugins: {} });
    const res = await executeAction(ctx, { kind: "twin_update", pages: { profile: [{ text: "Baut gern Werkzeuge.", sources: [NOTE], confidence: "low" }] } });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("ausgeschaltet");
    expect(db.rows("knowledge_items").some((r) => r.folder_path === TWIN_FOLDER)).toBe(false);
    expect((await undoAction(ctx, { kind: "twin_update", pages: [] })).ok).toBe(false);
  });

  it("a concurrent edit of a page is re-read and merged, never overwritten; body and metadata in one update", async () => {
    const { ctx, db } = make();
    await executeAction(ctx, { kind: "twin_update", pages: { profile: [{ text: "Baut gern Werkzeuge.", sources: [NOTE], confidence: "low" }] } });
    const profile = await page(ctx, "profile");
    let raced = false;
    db.onQuery = (q) => {
      if (raced || q.table !== "knowledge_items" || q.op !== "update" || !q.filters.some((f) => f.col === "updated_at")) return;
      raced = true;
      const row = db.rows("knowledge_items").find((r) => r.id === profile.id)!;
      row.content_md = String(row.content_md).replace("## Eigene Notizen", "## Eigene Notizen\n\nMeine eigene Zeile.");
      row.updated_at = "2026-10-23T09:00:00.000Z";
    };
    const before = db.log.length;
    const res = await executeAction(ctx, {
      kind: "twin_update",
      pages: { profile: [{ text: "Baut gern Werkzeuge.", sources: [NOTE], confidence: "low" }, { text: "Liest viel über MCP.", sources: [NOTE], confidence: "medium" }] },
    });
    expect(res.ok).toBe(true);
    expect(raced).toBe(true);
    const after = await page(ctx, "profile");
    expect(after.content_md).toContain("Meine eigene Zeile.");
    expect(after.content_md).toContain("Liest viel über MCP.");
    const writes = db.log.slice(before).filter((q) => q.table === "knowledge_items" && q.op === "update");
    expect(writes.length).toBeGreaterThan(1);
    expect(writes.every((q) => "content_md" in (q.payload as object) && "metadata" in (q.payload as object))).toBe(true);
  });

  it("twin pages never feed the Life sources (and so the impulses)", async () => {
    const { ctx } = make();
    await executeAction(ctx, { kind: "twin_update", pages: { profile: [{ text: "Baut gern Werkzeuge.", sources: [NOTE], confidence: "low" }] } });
    const src = await loadLifeSource(ctx.client, USER_ID, { now: new Date(), timeZone: "Europe/Berlin" });
    expect(src.items.some((i) => i.folder === TWIN_FOLDER)).toBe(false);
    expect(src.items.some((i) => i.id === NOTE)).toBe(true);
  });

  it("the twin's budget check fails closed on a database error; other plugins stay open", async () => {
    const { deps, db } = make();
    db.failNext("ai_usage", "select", "db down");
    expect(await pluginBudgetExceeded(deps, USER_ID, "twin", 0.5, { failClosed: true })).toBe(true);
    db.failNext("ai_usage", "select", "db down");
    expect(await pluginBudgetExceeded(deps, USER_ID, "radar", 0.5)).toBe(false);
  });

  it("a missing insights table gives a message the user can act on", async () => {
    const { ctx, db } = make();
    await executeAction(ctx, { kind: "twin_update", hints: [{ kind: "connection", text: "Zwei Themen hängen zusammen.", sources: [NOTE] }] });
    const hints = (await twinHintsFor(ctx)).hints;
    db.failNext("user_insights", "upsert", 'relation "kortex.user_insights" does not exist');
    await expect(rateTwinHint(ctx, twinWeek(new Date()), hints[0]!.id, "helpful")).rejects.toThrow(/Datenbank/);
  });
});
