import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryBrainRepository } from "../src/memory-repository";
import type { McpScope } from "../src/scopes";
import { createMcpServer } from "../src/server";
import { FIXED_NOW, callTool, connect } from "./helpers";

async function connectWith(scopes: McpScope[]) {
  const repo = new InMemoryBrainRepository(() => FIXED_NOW);
  const server = createMcpServer({ repo, now: () => FIXED_NOW, scopes: new Set(scopes) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "file-scopes", version: "1.0.0" });
  await Promise.all([server.connect(b), client.connect(a)]);
  return { repo, call: (name: string, args: Record<string, unknown>) => callTool(client, name, args), close: () => client.close() };
}

/* brain_search over the file memory: the same tool, files next to the entries, never sensitive ones. */

describe("brain_search with the file memory", () => {
  let t: Awaited<ReturnType<typeof connect>>;
  afterEach(async () => t?.close());

  const seed = (repo: InMemoryBrainRepository = t.repo) => {
    repo.files.push(
      {
        file_id: "f1",
        source: "onedrive",
        ref: "onedrive:Dokumente/Versicherungen/Police HUK.pdf",
        name: "Police HUK.pdf",
        ext: "pdf",
        kind: "policy",
        description: "Hausratversicherung HUK",
        size_bytes: 1000,
        mtime: "2024-03-01T10:00:00Z",
        tier: 3,
        online_only: false,
        entry_id: null,
        snippet: "Versicherungsschein Hausrat",
        text: "Versicherungsschein Hausrat",
      },
      {
        file_id: "f2",
        source: "nas",
        ref: "nas:Fotos/2023/IMG_1.jpg",
        name: "IMG_1.jpg",
        ext: "jpg",
        kind: null,
        description: null,
        size_bytes: 5000,
        mtime: "2023-07-01T10:00:00Z",
        tier: 1,
        online_only: false,
        entry_id: null,
        snippet: "",
      },
      {
        file_id: "f3",
        source: "onedrive",
        ref: "onedrive:Gesundheit/Hausrat-Befund.pdf",
        name: "Hausrat-Befund.pdf",
        ext: "pdf",
        kind: null,
        description: null,
        size_bytes: 100,
        mtime: "2024-01-01T10:00:00Z",
        tier: 1,
        online_only: false,
        entry_id: null,
        snippet: "",
        sensitive: true,
      },
    );
  };

  it("lists matching files with their source ref while the plugin is on", async () => {
    t = await connect();
    seed();
    expect((await t.call("brain_search", { query: "hausrat" })).json.files).toBeUndefined();
    t.repo.plugins = { "local-folders": { enabled: true }, "file-memory": { enabled: true } };
    const res = (await t.call("brain_search", { query: "hausrat" })).json;
    expect(res.files.map((f: { ref: string }) => f.ref)).toEqual(["onedrive:Dokumente/Versicherungen/Police HUK.pdf"]);
  });

  it("filters files by source, year and tier without a query", async () => {
    t = await connect();
    seed();
    t.repo.plugins = { "local-folders": { enabled: true }, "file-memory": { enabled: true } };
    const bySource = (await t.call("brain_search", { source: "nas" })).json;
    expect(bySource.results).toEqual([]);
    expect(bySource.files.map((f: { file_id: string }) => f.file_id)).toEqual(["f2"]);
    expect((await t.call("brain_search", { year: 2024 })).json.files.map((f: { file_id: string }) => f.file_id)).toEqual(["f1"]);
    expect((await t.call("brain_search", { tier: 2 })).json.files.map((f: { file_id: string }) => f.file_id)).toEqual(["f1"]);
  });

  it("follows the MCP scopes: read sees files, a receipts-only token only receipt-like ones", async () => {
    const r = await connectWith(["receipts"]);
    seed(r.repo);
    r.repo.files.push({ ...r.repo.files[0]!, file_id: "f4", ref: "onedrive:Belege/Hausrat-Rechnung.pdf", name: "Hausrat-Rechnung.pdf", kind: "receipt" });
    r.repo.files.push({ ...r.repo.files[0]!, file_id: "f5", ref: "onedrive:Belege/Hausrat-Invoice.pdf", name: "Hausrat-Invoice.pdf", kind: "invoice" });
    r.repo.plugins = { "local-folders": { enabled: true }, "file-memory": { enabled: true } };
    const res = (await r.call("brain_search", { query: "hausrat" })).json;
    expect(res.files.map((f: { file_id: string }) => f.file_id)).toEqual(["f4", "f5"]);
    await r.close();
    const w = await connectWith(["write"]);
    expect((await w.call("brain_search", { query: "hausrat" })).isError).toBe(true);
    await w.close();
  });
});
