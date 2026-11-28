import { describe, expect, it } from "vitest";
import type { AuthContext } from "../auth";
import { executeAction, undoAction, type AgentAction } from "../chat/agent";
import { citedFileIds } from "../chat/handler";
import { readNoteFor } from "../chat/edit";
import { createFilesHandlers, createSyncFilesHandlers } from "../files/handler";
import { noteFileCitations, promoteSourceFile, searchSourceFiles } from "../files/service";
import { confirmTidy, planTidy } from "../files/tidy";
import { createSearchHandlers } from "../search/handler";
import { FakeSupabase } from "./fake-supabase";
import { postJson, setup, USER_ID } from "./helpers";

/* File memory on the server: search, promotion on touch, md-sync's AI route, Aufräumen. Fake Supabase. */

const FILE = "f1111111-1111-4111-8111-111111111111";
const SENS = "f2222222-2222-4222-8222-222222222222";
const ON = { "local-folders": { enabled: true }, "file-memory": { enabled: true } };

const fileRow = (over: Record<string, unknown> = {}) => ({
  id: FILE,
  user_id: USER_ID,
  source: "onedrive",
  path: "Dokumente/Versicherungen/Police HUK.pdf",
  folder: "Dokumente/Versicherungen",
  name: "Police HUK.pdf",
  ext: "pdf",
  size_bytes: 240_000,
  mtime: "2024-03-01T10:00:00Z",
  hash: `file:${"a".repeat(64)}`,
  tier: 2,
  kind: "policy",
  description: "Hausratversicherung HUK 2024",
  sensitive: false,
  online_only: false,
  promoted_item_id: null,
  folder_card_item_id: null,
  cite_count: 0,
  tidy: null,
  ...over,
});

const hit = (over: Record<string, unknown> = {}) => ({
  file_id: FILE,
  source: "onedrive",
  path: "Dokumente/Versicherungen/Police HUK.pdf",
  name: "Police HUK.pdf",
  ext: "pdf",
  tier: 2,
  size_bytes: 240_000,
  mtime: "2024-03-01T10:00:00Z",
  kind: "policy",
  description: "Hausratversicherung HUK 2024",
  online_only: false,
  sensitive: false,
  promoted_item_id: null,
  folder_card_item_id: null,
  chunk_text: "Dokument: Police HUK.pdf\nTyp: file\n\nVersicherungsschein Hausrat, Beitrag 120 Euro",
  page_or_timestamp: "Page 1",
  combined_score: 0.03,
  ...over,
});

function make(plugins: Record<string, unknown> = ON) {
  const db = new FakeSupabase({
    knowledge_items: [],
    item_chunks: [],
    folders: [{ id: "fold-60", user_id: USER_ID, folder_path: "60_Documents", name: "60_Documents", parent_id: null }],
    user_settings: [{ user_id: USER_ID, locale: "de", plugins }],
    source_files: [fileRow(), fileRow({ id: SENS, path: "Gesundheit/Befund.pdf", folder: "Gesundheit", name: "Befund.pdf", sensitive: true, tier: 1, hash: null, kind: null, description: null })],
    source_file_chunks: [
      { id: "c1", file_id: FILE, user_id: USER_ID, chunk_index: 0, page_or_timestamp: "Page 1", chunk_text: "Versicherungsschein Hausrat", embedding: "[0.1,0.2]", metadata: { embedding_model: "openrouter:x" } },
    ],
  });
  db.authUser = { id: USER_ID };
  db.rpcHandlers.match_source_files = () => [hit()];
  const s = setup({ db });
  const ctx: AuthContext = { userId: USER_ID, mode: "api_token", client: db.client };
  return { ...s, ctx };
}

const URL_ = "https://kortex.test";

describe("file memory search", () => {
  it("returns file hits with their source ref while the plugin is on", async () => {
    const { ctx, db } = make();
    const files = await searchSourceFiles(ctx, { queryText: "hausrat" });
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ ref: "onedrive:Dokumente/Versicherungen/Police HUK.pdf", item_id: null, snippet: "Versicherungsschein Hausrat, Beitrag 120 Euro" });
    expect(db.rpcCalls.find((c) => c.name === "match_source_files")?.args).toMatchObject({ p_user_id: USER_ID, query_text: "hausrat" });
  });

  it("finds nothing while the plugin is off, and never fails without the table", async () => {
    const off = make({});
    expect(await searchSourceFiles(off.ctx, { queryText: "hausrat" })).toEqual([]);
    expect(off.db.rpcCalls.some((c) => c.name === "match_source_files")).toBe(false);
    const missing = make();
    missing.db.rpcHandlers.match_source_files = () => {
      throw Object.assign(new Error("Could not find the function kortex.match_source_files"), { code: "PGRST202" });
    };
    expect(await searchSourceFiles(missing.ctx, { queryText: "hausrat" })).toEqual([]);
  });

  it("GET /api/search adds the files with source, year and tier filters", async () => {
    const { deps, db } = make();
    const h = createSearchHandlers(() => deps);
    const res = await h.GET(new Request(`${URL_}/api/search?q=hausrat&source=onedrive&year=2024&tier=2`, { headers: { cookie: "sb-kortex-auth-token=x" } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.files.map((f: { ref: string }) => f.ref)).toEqual(["onedrive:Dokumente/Versicherungen/Police HUK.pdf"]);
    expect(db.rpcCalls.find((c) => c.name === "match_source_files")?.args).toMatchObject({ filter_source: "onedrive", filter_year: 2024, filter_tier: 2 });
  });
});

describe("promotion on touch", () => {
  it("makes the file an entry that points at the original and keeps its chunks", async () => {
    const { deps, ctx, db } = make();
    const out = await promoteSourceFile(deps, ctx, FILE, "opened");
    expect(out.created).toBe(true);
    const item = db.rows("knowledge_items").find((r) => r.id === out.item_id)!;
    expect(item).toMatchObject({ type: "pdf", title: "Police HUK", source_platform: "file-memory", content_hash: `file:${"a".repeat(64)}` });
    expect((item.metadata as { original: { ref: string } }).original.ref).toBe("onedrive:Dokumente/Versicherungen/Police HUK.pdf");
    expect(String(item.content_md)).toContain("`onedrive:Dokumente/Versicherungen/Police HUK.pdf`");
    expect(db.rows("item_chunks")).toHaveLength(1);
    expect(db.rows("item_chunks")[0]).toMatchObject({ item_id: out.item_id, embedding: "[0.1,0.2]" });
    expect(db.rows("source_files").find((r) => r.id === FILE)!.promoted_item_id).toBe(out.item_id);
    // Again: the same entry, nothing new.
    expect(await promoteSourceFile(deps, ctx, FILE, "pinned")).toEqual({ item_id: out.item_id, created: false });
    expect(db.rows("knowledge_items")).toHaveLength(1);
  });

  it("never makes an entry of a sensitive file, and makes a new one when the old entry was deleted", async () => {
    const { deps, ctx, db } = make();
    await expect(promoteSourceFile(deps, ctx, SENS, "opened")).rejects.toMatchObject({ status: 403 });
    expect(db.rows("knowledge_items")).toHaveLength(0);
    db.rows("source_files").find((r) => r.id === FILE)!.promoted_item_id = "dddd1111-1111-4111-8111-111111111111";
    const out = await promoteSourceFile(deps, ctx, FILE, "opened");
    expect(out.created).toBe(true);
    expect(db.rows("source_files").find((r) => r.id === FILE)!.promoted_item_id).toBe(out.item_id);
  });

  it("merges into an entry that already has the same file (dedup.ts)", async () => {
    const { deps, ctx, db } = make();
    db.rows("knowledge_items").push({
      id: "eeee1111-1111-4111-8111-111111111111",
      user_id: USER_ID,
      type: "pdf",
      title: "Hausrat Police",
      content_md: "# Hausrat Police",
      content_hash: `file:${"a".repeat(64)}`,
      source_url_norm: null,
      tags: [],
      metadata: {},
      status: "processed",
    });
    const out = await promoteSourceFile(deps, ctx, FILE, "opened");
    expect(out).toEqual({ item_id: "eeee1111-1111-4111-8111-111111111111", created: false });
    expect(db.rows("knowledge_items")).toHaveLength(1);
  });

  it("promotes after repeated citations", async () => {
    const { deps, ctx, db } = make();
    expect(citedFileIds("Laut [2] und [1].", [
      { n: 1, item_id: "abc", title: "", type: "note", page_or_timestamp: null, folder_path: null, source_url: null, snippet: "" },
      { n: 2, item_id: `file:${FILE}`, title: "", type: "file", page_or_timestamp: null, folder_path: null, source_url: null, snippet: "" },
      { n: 3, item_id: `file:${SENS}`, title: "", type: "file", page_or_timestamp: null, folder_path: null, source_url: null, snippet: "" },
    ])).toEqual([FILE]);
    await noteFileCitations(deps, ctx, [FILE]);
    await noteFileCitations(deps, ctx, [FILE]);
    expect(db.rows("knowledge_items")).toHaveLength(0);
    const promoted = await noteFileCitations(deps, ctx, [FILE]);
    expect(promoted).toHaveLength(1);
    expect(db.rows("source_files").find((r) => r.id === FILE)!.cite_count).toBe(3);
  });

  it("POST /api/files promotes and requests an evaluation, never for a sensitive file", async () => {
    const { deps, db } = make();
    db.rows("allowed_users").push({ user_id: USER_ID, role: "member" });
    const h = createFilesHandlers(() => deps);
    const res = await h.POST(postJson(`${URL_}/api/files`, { op: "promote", file_id: FILE }));
    expect(res.status).toBe(200);
    expect((await res.json()).item_id).toBeTruthy();
    expect((await h.POST(postJson(`${URL_}/api/files`, { op: "promote", file_id: SENS }))).status).toBe(403);
    // Evaluation costs AI money: a sign-in, never an API token.
    expect((await h.POST(postJson(`${URL_}/api/files`, { op: "evaluate", file_id: FILE }))).status).toBe(403);
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIzMyJ9.c2ln";
    const ev = await h.POST(postJson(`${URL_}/api/files`, { op: "evaluate", file_id: FILE }, { token: jwt }));
    expect(ev.status).toBe(200);
    expect(db.rows("source_files").find((r) => r.id === FILE)!.evaluate_requested_at).toBeTruthy();
    expect((await h.POST(postJson(`${URL_}/api/files`, { op: "evaluate", file_id: SENS }, { token: jwt }))).status).toBe(404);
    const off = make({});
    expect((await createFilesHandlers(() => off.deps).POST(postJson(`${URL_}/api/files`, { op: "promote", file_id: FILE }))).status).toBe(403);
  });

  it("reads a file for the copilot from its chunks, a sensitive one not at all", async () => {
    const { ctx } = make();
    const read = await readNoteFor(ctx, `file:${FILE}`);
    expect(read).toMatchObject({ ok: true, title: "Police HUK.pdf" });
    expect(read.content_md).toContain("Versicherungsschein Hausrat");
    expect((await readNoteFor(ctx, `file:${SENS}`)).ok).toBe(false);
  });
});

describe("POST /api/sync/files (md-sync in token mode)", () => {
  it("embeds pending chunks and refuses sensitive files", async () => {
    const { deps, db } = make();
    db.rows("source_file_chunks").push({ id: "c2", file_id: FILE, user_id: USER_ID, chunk_index: 1, page_or_timestamp: null, chunk_text: "Beitrag", embedding: null, metadata: {} });
    const h = createSyncFilesHandlers(() => deps);
    const res = await h.POST(postJson(`${URL_}/api/sync/files`, { op: "embed", file_ids: [FILE] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, embedded: 1 });
    expect(db.rows("source_file_chunks").find((c) => c.id === "c2")!.embedding).toMatch(/^\[/);
    const sens = await h.POST(postJson(`${URL_}/api/sync/files`, { op: "evaluate", file_id: SENS, text: "Diagnose" }));
    expect(sens.status).toBe(403);
  });

  it("answers 402 once the plugin's budget share is used up", async () => {
    const { deps, db } = make({ ...ON, "file-memory": { enabled: true, settings: { budget_share_pct: 0 } } });
    const h = createSyncFilesHandlers(() => deps);
    const res = await h.POST(postJson(`${URL_}/api/sync/files`, { op: "embed", file_ids: [FILE] }));
    expect(res.status).toBe(402);
    expect(db.rows("source_file_chunks").every((c) => c.embedding !== null)).toBe(true);
  });
});

describe("Aufräumen (file_tidy)", () => {
  it("plans a rename that keeps the extension, confirms it as an order for md-sync and takes it back", async () => {
    const { ctx, db } = make();
    const planned = await planTidy(ctx, { ref: "onedrive:Dokumente/Versicherungen/Police HUK.pdf", new_name: "2024-03-01 Police HUK Hausrat" });
    expect(planned).toMatchObject({ ok: true, plan: { to: "Dokumente/Versicherungen/2024-03-01 Police HUK Hausrat.pdf", action: "rename" } });
    expect((await planTidy(ctx, { ref: "onedrive:Dokumente/Versicherungen/Police HUK.pdf", new_name: "x.docx" })).ok).toBe(false);
    if (!planned.ok) return;
    const action: AgentAction = { kind: "file_tidy", ...planned.plan, file_name: planned.name };
    const res = await executeAction(ctx, action);
    expect(res.ok).toBe(true);
    expect(db.rows("source_files").find((r) => r.id === FILE)!.tidy).toMatchObject({ state: "confirmed", action: "rename", to: "Dokumente/Versicherungen/2024-03-01 Police HUK Hausrat.pdf" });
    // The order is bound to the file as it was: place, size, date, content.
    expect(db.rows("source_files").find((r) => r.id === FILE)!.tidy).toMatchObject({
      from: "onedrive:Dokumente/Versicherungen/Police HUK.pdf",
      size_bytes: 240_000,
      mtime: "2024-03-01T10:00:00Z",
      hash: `file:${"a".repeat(64)}`,
    });
    expect(await undoAction(ctx, res.undo!)).toEqual({ ok: true });
    expect((db.rows("source_files").find((r) => r.id === FILE)!.tidy as { state: string }).state).toBe("withdrawn");
  });

  it("refuses hidden and reserved names, and an order for a file that moved meanwhile", async () => {
    const { ctx, db } = make();
    const ref = "onedrive:Dokumente/Versicherungen/Police HUK.pdf";
    expect((await planTidy(ctx, { ref, new_name: ".Police" })).ok).toBe(false);
    expect((await planTidy(ctx, { ref, new_name: "CON" })).ok).toBe(false);
    expect((await planTidy(ctx, { ref, new_name: "nul.pdf" })).ok).toBe(false);
    const planned = await planTidy(ctx, { ref, new_name: "Police 2024" });
    if (!planned.ok) throw new Error("no plan");
    db.rows("source_files").find((r) => r.id === FILE)!.path = "Dokumente/Andere/Police HUK.pdf";
    expect(await confirmTidy(ctx, planned.plan, new Date())).toMatchObject({ ok: false });
    expect(db.rows("source_files").find((r) => r.id === FILE)!.tidy).toBeNull();
  });
});
