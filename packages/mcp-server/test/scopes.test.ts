import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { callerScopes } from "../src/http";
import { InMemoryBrainRepository } from "../src/memory-repository";
import { createBearerAuthenticator } from "../src/oauth/auth";
import { createPersonalTokenLookup } from "../src/oauth/personal";
import { scopesFromToken, type McpScope } from "../src/scopes";
import { createMcpServer } from "../src/server";
import { FIXED_NOW, callTool } from "./helpers";

async function connectWith(scopes: McpScope[] | undefined, repo = new InMemoryBrainRepository(() => FIXED_NOW)) {
  const server = createMcpServer({ repo, now: () => FIXED_NOW, ...(scopes ? { scopes: new Set(scopes) } : {}) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "scopes-test", version: "1.0.0" });
  await Promise.all([server.connect(b), client.connect(a)]);
  return { repo, call: (name: string, args: Record<string, unknown>) => callTool(client, name, args), close: () => client.close() };
}

describe("scopes from tokens", () => {
  it("maps old and new scope strings", () => {
    expect([...scopesFromToken(["kortex", "offline_access"])].sort()).toEqual(["read", "receipts", "sections", "write"]);
    expect([...scopesFromToken(["mcp:receipts", "ingest"])]).toEqual(["receipts"]);
    expect([...scopesFromToken(["read", "twin", "nope"])].sort()).toEqual(["read", "twin"]);
    expect(scopesFromToken([]).size).toBe(0);
  });

  it("keeps full access (minus twin) for the static token and Supabase tokens", () => {
    expect(callerScopes({ kind: "static", userId: "u", scopes: [] })).toBeUndefined();
    expect(callerScopes({ kind: "supabase", userId: "u", scopes: [] })).toBeUndefined();
    expect([...callerScopes({ kind: "oauth", userId: "u", scopes: ["kortex"] })!]).not.toContain("twin");
  });

  it("gives an OAuth grant without a content scope the legacy set, never the twin", () => {
    for (const scopes of [[], ["offline_access"], ["openid", "offline_access"]]) {
      expect([...callerScopes({ kind: "oauth", userId: "u", scopes })!].sort()).toEqual(["read", "receipts", "sections", "write"]);
    }
    expect([...callerScopes({ kind: "oauth", userId: "u", scopes: ["receipts", "offline_access"] })!]).toEqual(["receipts"]);
    // A personal token without MCP scopes stays without.
    expect(callerScopes({ kind: "personal", userId: "u", scopes: ["ingest"] })!.size).toBe(0);
  });
});

describe("agents guide per scope", () => {
  async function guideWith(scopes: McpScope[] | undefined) {
    const repo = new InMemoryBrainRepository(() => FIXED_NOW);
    await repo.createItem({ type: "note", title: "Alpha", slug: "alpha", content_md: "a", folder_path: "10_Notes/Projects", tags: [] });
    await repo.createItem({ type: "note", title: "Profile", slug: "profile", content_md: "who", folder_path: "40_AI_Memories/Twin", tags: [] });
    const s = await connectWith(scopes, repo);
    const viaTool = (await s.call("brain_get_item", { id: "agents.md" })).json.item.content_md as string;
    await s.close();
    return viaTool;
  }

  it("shows the live folder index only with read, and twin folders only with twin", async () => {
    const receipts = await guideWith(["receipts"]);
    expect(receipts).not.toContain("Folder index (live)");
    expect(receipts).not.toContain("`Projects/` 1");
    const read = await guideWith(["read"]);
    expect(read).toContain("Folder index (live)");
    expect(read).toContain("`Projects/` 1");
    expect(read).not.toContain("`Twin/`");
    const twin = await guideWith(["read", "twin"]);
    expect(twin).toContain("`Twin/` 1");
  });

  it("serves the resource with the same filter", async () => {
    const repo = new InMemoryBrainRepository(() => FIXED_NOW);
    await repo.createItem({ type: "note", title: "Alpha", slug: "alpha", content_md: "a", folder_path: "10_Notes/Projects", tags: [] });
    const server = createMcpServer({ repo, now: () => FIXED_NOW, scopes: new Set<McpScope>(["receipts"]) });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "scopes-test", version: "1.0.0" });
    await Promise.all([server.connect(b), client.connect(a)]);
    const res = await client.readResource({ uri: "kortex://agents.md" });
    const text = (res.contents[0] as { text: string }).text;
    expect(text).not.toContain("Folder index (live)");
    expect(text).toContain("brain_save_item");
    await client.close();
  });
});

describe("dedup under scopes", () => {
  it("does not merge into a duplicate the token may not see, and names none of its fields", async () => {
    const repo = new InMemoryBrainRepository(() => FIXED_NOW);
    const note = await repo.createItem({ type: "note", title: "Private diary", slug: "diary", content_md: "secret", source_url: "https://example.com/bill", folder_path: "10_Notes", tags: ["private"] });
    const s = await connectWith(["receipts"], repo);
    const r = await s.call("brain_save_item", { type: "receipt", title: "Bill", content_md: "12 EUR", source_url: "https://example.com/bill", tags: ["leak"] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("already exists");
    expect(r.text).not.toContain(note.id);
    expect(r.text).not.toContain("Private diary");
    expect((await repo.getItem(note.id))!.tags).toEqual(["private"]);
    await s.close();
  });

  it("still merges a duplicate the token may write", async () => {
    const repo = new InMemoryBrainRepository(() => FIXED_NOW);
    await repo.createItem({ type: "receipt", title: "Bill", slug: "bill", content_md: "12 EUR", source_url: "https://example.com/bill", folder_path: "60_Documents/Receipts", tags: [] });
    const s = await connectWith(["receipts"], repo);
    const r = await s.call("brain_save_item", { type: "receipt", title: "Bill", content_md: "12 EUR", source_url: "https://example.com/bill" });
    expect(r.isError).toBe(false);
    expect(r.json.duplicate.reason).toBeTruthy();
    await s.close();
  });
});

describe("enforcement per tool", () => {
  it("still has six tools for every token", async () => {
    const s = await connectWith(["receipts"]);
    // tools/list is not scoped: the six tools are always there, a call without the scope fails.
    const r = await s.call("brain_manage_tasks", { action: "list" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('"read"');
    await s.close();
  });

  it("read only: search works, every write is refused", async () => {
    const s = await connectWith(["read"]);
    await s.repo.createItem({ type: "note", title: "Alpha", slug: "alpha", content_md: "alpha text", folder_path: "10_Notes", tags: [] });
    expect((await s.call("brain_search", { query: "alpha" })).json.count).toBe(1);
    expect((await s.call("brain_manage_tasks", { action: "list" })).isError).toBe(false);
    for (const [tool, args] of [
      ["brain_save_item", { title: "x", content_md: "y" }],
      ["brain_organize", { action: "create_folder", folder_path: "10_Notes/X" }],
      ["brain_log_agent_memory", { agent_name: "a", topic: "b", summary_md: "c" }],
      ["brain_manage_tasks", { action: "create", title: "t" }],
      ["brain_save_item", { section: "Brief", date: "2026-10-23", content_md: "hi" }],
    ] as const) {
      const r = await s.call(tool, args as Record<string, unknown>);
      expect(r.isError, tool).toBe(true);
    }
    await s.close();
  });

  it("sections: a managed section, nothing else", async () => {
    const s = await connectWith(["read", "sections"]);
    const r = await s.call("brain_save_item", { section: "Noema Brief", date: "2026-10-23", content_md: "Good morning" });
    expect(r.isError).toBe(false);
    expect((await s.call("brain_save_item", { title: "x", content_md: "y" })).isError).toBe(true);
    // The user's own sections stay theirs, in either language.
    for (const own of ["My notes", "Eigene Notizen", "Review"]) {
      const refused = await s.call("brain_save_item", { section: own, date: "2026-10-23", content_md: "overwritten" });
      expect(refused.isError, own).toBe(true);
    }
    await s.close();
  });

  it("write may still write any section", async () => {
    const s = await connectWith(["read", "write"]);
    expect((await s.call("brain_save_item", { section: "My notes", date: "2026-10-23", content_md: "mine" })).isError).toBe(false);
    await s.close();
  });

  it("receipts: only receipts and cases, to search and to save", async () => {
    const s = await connectWith(["receipts"]);
    await s.repo.createItem({ type: "note", title: "Diary rent", slug: "d", content_md: "rent", folder_path: "10_Notes", tags: [] });
    await s.repo.createItem({ type: "receipt", title: "Rent receipt", slug: "r", content_md: "rent", folder_path: "60_Documents/Receipts", tags: [] });
    const hits = (await s.call("brain_search", { query: "rent" })).json;
    expect(hits.results.map((h: { type: string }) => h.type)).toEqual(["receipt"]);
    expect((await s.call("brain_search", { query: "rent", type: "note" })).isError).toBe(true);
    const made = await s.call("brain_save_item", { type: "case", title: "Tax return 2026", content_md: "Open", metadata: { status: "open", deadline: "2027-07-31" } });
    expect(made.isError).toBe(false);
    expect(made.json.folder_path).toBe("60_Documents/Cases");
    expect((await s.call("brain_save_item", { type: "note", title: "x", content_md: "y" })).isError).toBe(true);
    const note = (await s.repo.search({ query: "Diary", embedding: null, limit: 5 }))[0]!;
    expect((await s.call("brain_get_item", { id: note.item_id })).isError).toBe(true);
    await s.close();
  });

  it("twin pages need twin", async () => {
    const repo = new InMemoryBrainRepository(() => FIXED_NOW);
    const twin = await repo.createItem({ type: "note", title: "Profile", slug: "profile", content_md: "who I am", folder_path: "40_AI_Memories/Twin", tags: [] });
    const without = await connectWith(undefined, repo);
    expect((await without.call("brain_get_item", { id: twin.id })).isError).toBe(true);
    expect((await without.call("brain_search", { query: "who" })).json.count).toBe(0);
    expect((await without.call("brain_save_item", { title: "x", content_md: "y", folder_path: "40_AI_Memories/Twin" })).isError).toBe(true);
    await without.close();
    const withTwin = await connectWith(["read", "twin"], repo);
    expect((await withTwin.call("brain_get_item", { id: twin.id })).isError).toBe(false);
    await withTwin.close();
  });
});

describe("personal tokens at the MCP server", () => {
  const raw = "kx_" + "a".repeat(43);
  const owner = "11111111-1111-4111-8111-111111111111";

  it("resolves a kx_ token with MCP scopes and caches the answer", async () => {
    let calls = 0;
    const lookup = createPersonalTokenLookup({}, {
      rpc: async () => {
        calls++;
        return [{ token_id: "t1", user_id: owner, scopes: ["mcp:receipts"] }];
      },
    })!;
    const auth = createBearerAuthenticator({ personalToken: lookup, allowedUserIds: [owner] });
    const who = await auth(`Bearer ${raw}`);
    expect(who).toEqual({ kind: "personal", userId: owner, clientId: "t1", scopes: ["mcp:receipts"] });
    await auth(`Bearer ${raw}`);
    expect(calls).toBe(1);
    expect([...callerScopes(who!)!]).toEqual(["receipts"]);
  });

  it("remembers an unknown token for a few seconds only", async () => {
    let calls = 0;
    let known = false;
    let t = 0;
    const lookup = createPersonalTokenLookup({}, {
      now: () => t,
      rpc: async () => {
        calls++;
        return known ? [{ token_id: "t1", user_id: owner, scopes: ["mcp:read"] }] : [];
      },
    })!;
    expect(await lookup(raw)).toBeNull();
    expect(await lookup(raw)).toBeNull();
    expect(calls).toBe(1);
    known = true; // the token was created just now
    t = 5_000;
    expect(await lookup(raw)).toMatchObject({ userId: owner });
    expect(calls).toBe(2);
  });

  it("refuses unknown tokens, other owners and a database without the function", async () => {
    const none = createPersonalTokenLookup({}, { rpc: async () => [] })!;
    expect(await createBearerAuthenticator({ personalToken: none })(`Bearer ${raw}`)).toBeNull();
    const other = createPersonalTokenLookup({}, { rpc: async () => [{ token_id: "t", user_id: owner, scopes: ["mcp:read"] }] })!;
    expect(await createBearerAuthenticator({ personalToken: other, allowedUserIds: ["22222222-2222-4222-8222-222222222222"] })(`Bearer ${raw}`)).toBeNull();
    const broken = createPersonalTokenLookup({}, { rpc: async () => { throw new Error("function kortex.mcp_token_auth does not exist"); } })!;
    expect(await createBearerAuthenticator({ personalToken: broken })(`Bearer ${raw}`)).toBeNull();
  });
});
