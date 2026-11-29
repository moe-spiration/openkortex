import { describe, expect, it } from "vitest";
import { resetMissingColumns, type KortexClient } from "@kortex/db";
import { createSupabaseEnrichGate } from "../src/ai";

/* The Supabase enrich gate: sensitive folders and tags get no organizer run (fail closed). */

type Res = { data: unknown; error: { code?: string; message: string } | null };

function client(tables: Record<string, Res>): KortexClient {
  const chain = (res: Res) => {
    const c: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) c[m] = () => c;
    c.limit = () => Promise.resolve(res);
    c.maybeSingle = () => Promise.resolve(res);
    return c;
  };
  return { from: (t: string) => chain(tables[t] ?? { data: [], error: null }) } as unknown as KortexClient;
}

const item = (folder_path: string, tags: string[] = []) =>
  ({ id: "i1", type: "note", folder_path, tags, title: "x", content_md: "x" }) as never;
const settings: Res = { data: { enabled_connectors: null, auto_place_threshold: 0.5 }, error: null };

describe("MCP enrich gate", () => {
  it("skips an entry in a sensitive folder or with a sensitive tag", async () => {
    resetMissingColumns();
    const gate = createSupabaseEnrichGate({
      client: client({
        user_settings: settings,
        folders: { data: [{ folder_path: "10_Notes/Health" }], error: null },
        tags: { data: [{ name: "finance" }], error: null },
      }),
      userId: "u",
    });
    expect(await gate.prepare(item("10_Notes/Health/2026"))).toMatchObject({ skip: expect.stringMatching(/sensib/) });
    expect(await gate.prepare(item("10_Notes", ["finance/tax"]))).toMatchObject({ skip: expect.any(String) });
    expect(await gate.prepare(item("10_Notes"))).toEqual({ threshold: 0.5 });
  });

  it("fails closed: a lookup error throws instead of enriching", async () => {
    resetMissingColumns();
    const gate = createSupabaseEnrichGate({
      client: client({ user_settings: settings, folders: { data: null, error: { code: "57014", message: "timeout" } } }),
      userId: "u",
    });
    await expect(gate.prepare(item("10_Notes"))).rejects.toThrow(/timeout/);
  });

  it("a database without the columns has nothing sensitive", async () => {
    resetMissingColumns();
    const missing: Res = { data: null, error: { code: "42703", message: "column does not exist" } };
    const gate = createSupabaseEnrichGate({ client: client({ user_settings: settings, folders: missing, tags: missing }), userId: "u" });
    expect(await gate.prepare(item("10_Notes"))).toEqual({ threshold: 0.5 });
    resetMissingColumns();
  });
});
