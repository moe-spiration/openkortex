import { beforeEach, describe, expect, it } from "vitest";
import { parseReferences } from "@kortex/plugins";
import type { ConnectionRow, ConnectionStore, McpPort } from "../connections/remote-mcp";
import { clearReferenceCache, finishConnection, resolveReferences, searchReferences, specFor, startConnection, type ConnectionPlugin } from "../connections/service";

/* The generic remote-MCP connector flow with a synthetic connector (no network, no real tool). */

const USER = "user-1";
const plugin: ConnectionPlugin = {
  id: "acme",
  kind: "connector",
  label: () => "Acme",
  help: () => "",
  icon: "wallet",
  version: "1.0.0",
  edition: "private",
  platforms: { web: true },
  contributes: {},
  connection: {
    provider: "acme",
    serverHint: () => "",
    writeTools: ["change_contract"],
    search: [
      { tool: "search_contracts", args: (query) => ({ query }) },
      { tool: "search_missing", args: (query) => ({ query }) },
    ],
    parse: (result, provider) => parseReferences(result, provider),
  },
};

function setup() {
  const rows = new Map<string, ConnectionRow>();
  const store: ConnectionStore = {
    read: async (id) => (rows.has(id) ? structuredClone(rows.get(id)!) : null),
    save: async (id, row) => void rows.set(id, structuredClone(row)),
    remove: async (id) => void rows.delete(id),
  };
  const calls: string[] = [];
  const mcp: McpPort = {
    async auth(provider, options) {
      if (!options.authorizationCode) {
        await provider.saveCodeVerifier("v");
        await provider.redirectToAuthorization(new URL(`https://acme.example.com/authorize?state=${await provider.state?.()}`));
        return "REDIRECT";
      }
      await provider.saveTokens({ access_token: "at", token_type: "Bearer" });
      return "AUTHORIZED";
    },
    tools: async () => ["search_contracts", "list_accounts"],
    async call(_url, _provider, name, args) {
      calls.push(name);
      const q = String(args.query);
      // The listing (empty query) shows c1 only; a search by id finds c2..c9, never "gone".
      if (/^c[2-9]$/.test(q)) return { structuredContent: { contracts: [{ id: q, name: `Contract ${q}`, amount: 1, currency: "EUR" }] } };
      return { structuredContent: { contracts: [{ id: "c1", name: `Insurance ${q}`.trim(), amount: 9.5, currency: "EUR" }] } };
    },
  };
  let now = new Date("2026-11-28T10:00:00Z");
  return { io: { store, mcp, now: () => now }, rows, calls, tick: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

describe("remote-MCP connectors", () => {
  beforeEach(() => clearReferenceCache());

  it("signs in with the connector's own callback and reads access from its write tools", async () => {
    const { io, rows } = setup();
    expect(specFor(plugin).callbackPath).toBe("/api/connections/acme/callback");
    const started = await startConnection(io, plugin, USER, "https://mcp.acme.example.com/mcp", "https://kortex.example.com");
    expect(rows.get(USER)?.secrets.redirect).toBe("https://kortex.example.com/api/connections/acme/callback");
    const status = await finishConnection(io, plugin, USER, "code", new URL(started.url!).searchParams.get("state")!);
    expect(status).toMatchObject({ state: "connected", access: "read" });
    await expect(startConnection(io, plugin, USER, "http://insecure.example.com", "https://k")).rejects.toThrow();
  });

  it("calls only the search tools the server offers and resolves stored references from the cache", async () => {
    const { io, calls, tick } = setup();
    const started = await startConnection(io, plugin, USER, "https://mcp.acme.example.com/mcp", "https://kortex.example.com");
    await finishConnection(io, plugin, USER, "code", new URL(started.url!).searchParams.get("state")!);
    const hits = await searchReferences(io, plugin, USER, "home");
    expect(hits).toEqual([{ ref: "acme:contract:c1", kind: "contract", title: "Insurance home", amount: 9.5, currency: "EUR" }]);
    expect(calls).toEqual(["search_contracts"]);
    expect(await resolveReferences(io, plugin, USER, ["acme:contract:c1", "other:contract:x"])).toEqual({ "acme:contract:c1": hits[0] });
    expect(calls).toHaveLength(1);
    tick(5 * 60_000);
    expect(Object.keys(await resolveReferences(io, plugin, USER, ["acme:contract:c1"]))).toEqual(["acme:contract:c1"]);
    expect(calls).toHaveLength(2);
  });

  it("refuses server addresses on IPs, local names and dotless hosts (same guard as Griply)", async () => {
    const { io } = setup();
    for (const bad of ["https://127.0.0.1/mcp", "https://[::1]/mcp", "https://localhost/mcp", "https://intranet/mcp", "https://nas.local/mcp", "https://db.internal/mcp"]) {
      await expect(startConnection(io, plugin, USER, bad, "https://kortex.example.com")).rejects.toThrow();
    }
  });

  it("searches references beyond the first listing by id and does not ask again for a missing one", async () => {
    const { io, calls, tick } = setup();
    const started = await startConnection(io, plugin, USER, "https://mcp.acme.example.com/mcp", "https://kortex.example.com");
    await finishConnection(io, plugin, USER, "code", new URL(started.url!).searchParams.get("state")!);
    const got = await resolveReferences(io, plugin, USER, ["acme:contract:c1", "acme:contract:c7", "acme:contract:gone"]);
    expect(Object.keys(got).sort()).toEqual(["acme:contract:c1", "acme:contract:c7"]);
    expect(got["acme:contract:c7"]?.title).toBe("Contract c7");
    // One listing plus one search each for c7 and gone.
    expect(calls).toHaveLength(3);
    // Viewing the page again: c1 and c7 come from the cache, "gone" is not searched again.
    tick(60_000);
    await resolveReferences(io, plugin, USER, ["acme:contract:c1", "acme:contract:c7", "acme:contract:gone"]);
    expect(calls).toHaveLength(3);
  });
});
