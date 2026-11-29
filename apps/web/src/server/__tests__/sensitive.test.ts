import { describe, expect, it } from "vitest";
import { loadSensitiveSets } from "@kortex/db";
import { processItem } from "../ingest/process";
import { clearSensitiveCache, sensitiveIds, sensitiveSets, setFolderSensitive, setTagSensitive, withoutSensitive } from "../sensitive";
import { FakeSupabase } from "./fake-supabase";
import { mockModel, mockRouter, seedFolders, setup, USER_ID } from "./helpers";

/* Sensitive folders and tags: marking, what it drops, and the ingest that makes no model call. */

const row = (id: string, folder_path: string, tags: string[] = []) => ({ id, user_id: USER_ID, title: id, type: "note", status: "processed", folder_path, tags, content_md: "x" });

function make() {
  clearSensitiveCache();
  const db = new FakeSupabase({
    knowledge_items: [row("a", "10_Notes/Gesundheit"), row("b", "10_Notes/Gesundheit/Arzt"), row("c", "10_Notes"), row("d", "10_Notes", ["finanzen/konto"]), row("e", "10_Notes", ["finanzenx"])],
    item_chunks: ["a", "b", "c", "d", "e"].map((id) => ({ id: `ch-${id}`, user_id: USER_ID, item_id: id, chunk_text: id })),
    tags: [],
  });
  seedFolders(db);
  const ctx = { client: db.client, userId: USER_ID };
  return { db, ctx };
}

const chunkItems = (db: FakeSupabase) => db.rows("item_chunks").map((r) => r.item_id).sort();

describe("sensitive folders and tags", () => {
  it("a folder mark covers its subfolders, drops their search vectors and is undone by unmarking", async () => {
    const { db, ctx } = make();
    const out = await setFolderSensitive(ctx, "10_Notes/Gesundheit", true);
    expect(out).toEqual({ path: "10_Notes/Gesundheit", affected: 2 });
    expect(chunkItems(db)).toEqual(["c", "d", "e"]);
    expect((await loadSensitiveSets(db.client, USER_ID)).folders).toEqual(["10_Notes/Gesundheit"]);
    // The entries themselves are untouched.
    expect(db.rows("knowledge_items")).toHaveLength(5);
    expect((await withoutSensitive(ctx, db.rows("knowledge_items") as never[])).map((r) => (r as { id: string }).id)).toEqual(["c", "d", "e"]);

    await setFolderSensitive(ctx, "10_Notes/Gesundheit", false);
    expect((await loadSensitiveSets(db.client, USER_ID)).folders).toEqual([]);
  });

  it("a tag mark covers its subtags, not tags that only start with the same letters", async () => {
    const { db, ctx } = make();
    expect(await setTagSensitive(ctx, "#finanzen", true)).toEqual({ name: "finanzen", affected: 1 });
    expect(chunkItems(db)).toEqual(["a", "b", "c", "e"]);
    expect(db.rows("tags")).toMatchObject([{ name: "finanzen", is_sensitive: true }]);
  });

  it("says so on a database without the column, and changes nothing", async () => {
    const { db, ctx } = make();
    db.missingColumns.add("is_sensitive");
    await expect(setTagSensitive(ctx, "finanzen", true)).rejects.toThrow(/Datenbank/);
    expect(chunkItems(db)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("fails closed: a lookup error throws and is not cached, only a missing column means none", async () => {
    const { db, ctx } = make();
    db.rows("folders").push({ id: "f-x", user_id: USER_ID, folder_path: "10_Notes/Gesundheit", name: "Gesundheit", slug: "gesundheit", is_sensitive: true });
    db.failNext("folders", "select", "statement timeout");
    await expect(sensitiveSets(ctx)).rejects.toThrow(/timeout/);
    // The failure was not cached: the next call reads the marks.
    expect((await sensitiveSets(ctx)).folders).toEqual(["10_Notes/Gesundheit"]);
    // The id lookup fails closed too (the copilot then answers without vault sources).
    db.failNext("knowledge_items", "select", "statement timeout");
    await expect(sensitiveIds(ctx, ["a"])).rejects.toThrow(/timeout/);
    clearSensitiveCache();
    db.missingColumns.add("is_sensitive");
    expect(await sensitiveSets(ctx)).toEqual({ folders: [], tags: [] });
    clearSensitiveCache();
  });

  it("ingest retries when the marks cannot be read, and the last attempt marks the entry failed", async () => {
    clearSensitiveCache();
    const db = new FakeSupabase({
      knowledge_items: [{ id: "item-2", user_id: USER_ID, title: "Befund", type: "note", status: "pending", folder_path: "10_Notes/Gesundheit", tags: [], content_md: "Blutwerte ok", metadata: {} }],
      folders: [],
      tags: [],
    });
    seedFolders(db);
    const s = setup({ db, models: mockRouter({ fast: mockModel(["nie"]) }), env: { ANTHROPIC_API_KEY: "sk-test" } });
    const ctx = { userId: USER_ID, mode: "api_token" as const, client: s.deps.clients.service() };
    db.failNext("folders", "select", "statement timeout");
    await expect(processItem(s.deps, ctx, "item-2", { rawText: "Blutwerte ok" }, {}, { final: false })).rejects.toThrow(/timeout/);
    expect(db.rows("knowledge_items")[0]).toMatchObject({ status: "processing", metadata: { ingest: { state: "retrying" } } });
    db.failNext("folders", "select", "statement timeout");
    await expect(processItem(s.deps, ctx, "item-2", { rawText: "Blutwerte ok" }, {}, { final: true })).rejects.toThrow(/timeout/);
    expect(db.rows("knowledge_items")[0]!.status).toBe("error");
    expect(s.modelRequests).toHaveLength(0);
    clearSensitiveCache();
  });

  it("ingest makes no model call for a capture in a sensitive folder and keeps it as saved", async () => {
    clearSensitiveCache();
    const db = new FakeSupabase({
      knowledge_items: [{ id: "item-1", user_id: USER_ID, title: "Befund", type: "note", status: "pending", folder_path: "10_Notes/Gesundheit", tags: [], content_md: "Blutwerte ok", metadata: {} }],
      folders: [],
      tags: [],
    });
    seedFolders(db);
    db.rows("folders").push({ id: "f-ges", user_id: USER_ID, folder_path: "10_Notes/Gesundheit", name: "Gesundheit", slug: "gesundheit", is_sensitive: true });
    const s = setup({ db, models: mockRouter({ fast: mockModel(["nie"]) }), env: { ANTHROPIC_API_KEY: "sk-test" } });
    const ctx = { userId: USER_ID, mode: "api_token" as const, client: s.deps.clients.service() };
    await processItem(s.deps, ctx, "item-1", { rawText: "Blutwerte ok" });
    const item = db.rows("knowledge_items")[0] as { status: string; content_md: string; summary?: string; metadata: { ingest: Record<string, unknown> } };
    expect(item.status).toBe("processed");
    expect(item.content_md).toBe("Blutwerte ok");
    expect(item.summary ?? null).toBeNull();
    expect(item.metadata.ingest).toMatchObject({ state: "skipped", reason: "sensitive" });
    expect(s.modelRequests).toHaveLength(0);
    expect(db.rows("item_chunks")).toHaveLength(0);
    clearSensitiveCache();
  });
});
