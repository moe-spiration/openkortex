import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resetMissingColumns } from "@kortex/db";
import { isRiskClass, parseDeclarativeManifest, withDeclared, withDeclaredEnabled, type DeclarativeManifest, type DeclarativeStore } from "@kortex/plugins";
import { AgentActionSchema, actionRisk, agentPrompt, alwaysProposed, skillInstructions } from "../chat/agent";
import { createAgentTools, TOOL_RISK } from "../chat/agent-tools";
import { AgentSkillSchema } from "../chat/skills";
import type { ConnectionRow, ConnectionStore, McpPort } from "../connections/remote-mcp";
import { declaredServerUrl } from "../connections/service";
import { installDeclarative, loadDeclarative, removeDeclarative, setDeclarativeEnabled } from "../plugins/declarative";
import { callDeclaredTool, offeredDeclaredTools, resultText } from "../plugins/declarative-tools";
import { FakeSupabase } from "./fake-supabase";
import { USER_ID } from "./helpers";

/* Declarative plugins on the server: tolerant storage, upload rules, skills and connector tools (no network). */

afterEach(() => resetMissingColumns());

const EXAMPLE = readFileSync(join(__dirname, "..", "..", "..", "..", "..", "packages", "plugins", "examples", "meal-planner.json"), "utf8");
const manifest = (): DeclarativeManifest => {
  const r = parseDeclarativeManifest(EXAMPLE);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
};
const NOW = new Date("2026-11-28T10:00:00Z");
const PROVIDER = "meal-planner--pantry";

function connectionIo(connected = true) {
  const rows = new Map<string, ConnectionRow>();
  if (connected)
    rows.set(USER_ID, { server_url: "https://pantry.example.com/mcp", status: "connected", access: "write", secrets: { tokens: { access_token: "at", token_type: "Bearer" } }, connected_at: NOW.toISOString() });
  const store: ConnectionStore = {
    read: async (id) => (rows.has(id) ? structuredClone(rows.get(id)!) : null),
    save: async (id, row) => void rows.set(id, structuredClone(row)),
    remove: async (id) => void rows.delete(id),
  };
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const mcp: McpPort = {
    auth: async () => "AUTHORIZED",
    tools: async () => ["list_items", "add_to_shopping_list", "delete_everything"],
    async call(_url, _p, name, args) {
      calls.push({ name, args });
      return { content: [{ type: "text", text: `${name} ok` }] };
    },
  };
  return { io: { store, mcp, now: () => NOW }, calls, rows };
}

describe("declarative plugin storage", () => {
  it("reads nothing (and remembers it) on a database without the column; writing says so", async () => {
    const db = new FakeSupabase({ user_settings: [{ user_id: USER_ID }] });
    db.missingColumns.add("declarative_plugins");
    expect(await loadDeclarative(db.client, USER_ID)).toEqual({});
    expect(await loadDeclarative(db.client, USER_ID)).toEqual({});
    expect(db.log.filter((q) => q.table === "user_settings")).toHaveLength(1);
    resetMissingColumns();
    await expect(installDeclarative({ client: db.client, userId: USER_ID }, EXAMPLE, NOW)).rejects.toThrow(/Datenbank aktualisiert/);
  });

  it("installs an upload, switches it and removes it with its sign-ins, never touching entries", async () => {
    const db = new FakeSupabase({ user_settings: [{ user_id: USER_ID, declarative_plugins: {} }], knowledge_items: [{ id: "n1", user_id: USER_ID, title: "Rezept" }] });
    const ctx = { client: db.client, userId: USER_ID };
    let store = await installDeclarative(ctx, EXAMPLE, NOW);
    expect(store["meal-planner"]).toMatchObject({ source: "upload", enabled: true });
    expect((db.tables.user_settings![0] as { declarative_plugins: Record<string, unknown> }).declarative_plugins).toHaveProperty("meal-planner");
    store = await setDeclarativeEnabled(ctx, "meal-planner", false);
    expect(store["meal-planner"]!.enabled).toBe(false);
    const dropped: string[] = [];
    store = await removeDeclarative(ctx, "meal-planner", async (p) => void dropped.push(p));
    expect(store).toEqual({});
    expect(dropped).toEqual([PROVIDER]);
    expect(db.tables.knowledge_items).toHaveLength(1);
  });

  it("refuses an invalid file, a built-in id and changing a plugin that comes from the folder", async () => {
    const vault = withDeclared({}, manifest(), "vault", NOW, "meal-planner.json");
    const db = new FakeSupabase({ user_settings: [{ user_id: USER_ID, declarative_plugins: vault }] });
    const ctx = { client: db.client, userId: USER_ID };
    await expect(installDeclarative(ctx, "{}", NOW)).rejects.toThrow();
    await expect(installDeclarative(ctx, JSON.stringify({ ...JSON.parse(EXAMPLE), id: "topics" }), NOW)).rejects.toThrow(/eingebauten Plugin/);
    await expect(installDeclarative(ctx, EXAMPLE.replace("## Steps", "<script>x()</script>"), NOW)).rejects.toThrow(/Ausführbarer Inhalt/);
    await expect(installDeclarative(ctx, EXAMPLE, NOW)).rejects.toThrow(/aus Deinem Ordner/);
    await expect(removeDeclarative(ctx, "meal-planner", async () => undefined)).rejects.toThrow(/Lösche die Datei/);
    // switching a folder plugin off is fine
    expect((await setDeclarativeEnabled(ctx, "meal-planner", false))["meal-planner"]!.enabled).toBe(false);
  });

  it("a declarative connector signs in at the address of its manifest only", async () => {
    const db = new FakeSupabase({ user_settings: [{ user_id: USER_ID, declarative_plugins: withDeclared({}, manifest(), "upload", NOW) }] });
    expect(await declaredServerUrl(db.client, USER_ID, PROVIDER)).toBe("https://pantry.example.com/mcp");
    expect(await declaredServerUrl(db.client, USER_ID, "griply")).toBeNull();
  });
});

describe("declarative skills and connector tools for the agent", () => {
  const on: DeclarativeStore = withDeclared({}, manifest(), "upload", NOW);
  const off = withDeclaredEnabled(on, "meal-planner", false);

  it("skills are accepted in requests and give their instructions only while the plugin is on", () => {
    expect(AgentSkillSchema.safeParse("meal-planner_plan-week").success).toBe(true);
    expect(AgentSkillSchema.safeParse("dossier").success).toBe(true);
    expect(AgentSkillSchema.safeParse("Meal_x y").success).toBe(false);
    expect(skillInstructions("meal-planner_plan-week", () => true, on)?.de).toContain("Essensplaner");
    expect(skillInstructions("meal-planner_plan-week", () => true, off)).toBeNull();
    expect(agentPrompt("ask", "meal-planner_plan-week", false, { declared: on })).toContain("Essensplaner");
  });

  it("read tools run, external tools are only ever proposed, undeclared tools never run", async () => {
    const { io, calls } = connectionIo();
    const ctx = { client: new FakeSupabase().client, userId: USER_ID };
    expect(await callDeclaredTool(ctx, PROVIDER, "list_items", {}, "read", io, on)).toBe("list_items ok");
    // not offered: read only connector (the default) does not offer its external tool
    await expect(callDeclaredTool(ctx, PROVIDER, "add_to_shopping_list", {}, "confirmed", io, on)).rejects.toThrow(/nicht angeboten/);
    // a tool the server has but the manifest does not name
    await expect(callDeclaredTool(ctx, PROVIDER, "delete_everything", {}, "confirmed", io, on)).rejects.toThrow(/nicht angeboten/);
    // the plugin switched off
    await expect(callDeclaredTool(ctx, PROVIDER, "list_items", {}, "read", io, off)).rejects.toThrow(/nicht angeboten/);
    const writable = withDeclared({}, { ...manifest(), contributes: { ...manifest().contributes, connectors: [{ ...manifest().contributes.connectors![0]!, readOnly: false }] } }, "upload", NOW);
    await expect(callDeclaredTool(ctx, PROVIDER, "add_to_shopping_list", {}, "read", io, writable)).rejects.toThrow(/Bestätigung/);
    expect(await callDeclaredTool(ctx, PROVIDER, "add_to_shopping_list", { item: "Milch" }, "confirmed", io, writable)).toBe("add_to_shopping_list ok");
    expect(calls.map((c) => c.name)).toEqual(["list_items", "add_to_shopping_list"]);
    expect(offeredDeclaredTools(writable).map((x) => `${x.tool.name}:${x.tool.risk}`)).toEqual(["list_items:read", "add_to_shopping_list:external"]);
  });

  it("an outside call is a proposal at every autonomy, with risk class external", () => {
    const action = AgentActionSchema.parse({ kind: "connector_call", provider: PROVIDER, tool: "add_to_shopping_list", arguments: { item: "Milch" }, connector: "Pantry" });
    expect(actionRisk(action)).toBe("external");
    expect(alwaysProposed(action)).toBe(true);
  });

  it("offers connector_read at every autonomy and connector_propose only where changes may be proposed", () => {
    const writable = withDeclared({}, { ...manifest(), contributes: { ...manifest().contributes, connectors: [{ ...manifest().contributes.connectors![0]!, readOnly: false }] } }, "upload", NOW);
    const noop = new Proxy({}, { get: () => () => undefined });
    const env = (autonomy: string, declared: DeclarativeStore) => ({ registry: noop, events: noop, deps: noop, models: noop, base: {}, noteId: null, auth: { userId: USER_ID, mode: "session", client: new FakeSupabase().client }, autonomy, declared });
    expect(Object.keys(createAgentTools(env("read", writable) as never))).toContain("connector_read");
    expect(Object.keys(createAgentTools(env("read", writable) as never))).not.toContain("connector_propose");
    const self = Object.keys(createAgentTools(env("self", writable) as never));
    expect(self).toEqual(expect.arrayContaining(["connector_read", "connector_propose"]));
    for (const name of self) expect(isRiskClass(TOOL_RISK[name]), name).toBe(true);
    // read only (the default): no proposal tool; switched off: nothing
    expect(Object.keys(createAgentTools(env("self", on) as never))).not.toContain("connector_propose");
    expect(Object.keys(createAgentTools(env("self", off) as never))).not.toContain("connector_read");
  });

  it("reads tool results as text, cut to a size", () => {
    expect(resultText({ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] })).toBe("a\nb");
    expect(resultText({ structuredContent: { n: 1 } })).toBe('{"n":1}');
    expect(resultText({ content: [{ type: "text", text: "x".repeat(10) }] }, 4)).toBe("xxxx …");
  });
});
