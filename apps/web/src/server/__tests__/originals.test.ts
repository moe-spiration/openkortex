import { describe, expect, it } from "vitest";
import {
  loadFiledToday,
  openOriginal,
  pruneDisplayCache,
  requestDuplicateDeletion,
  requestFiling,
} from "../originals/service";
import { strFromU8, unzipSync } from "fflate";
import { buildVaultExport } from "../originals/export";
import { FakeSupabase } from "./fake-supabase";

const UID = "11111111-1111-4111-8111-111111111111";
const ITEM = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-11-28T10:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

const original = (confirmed = true) => ({
  ref: "vault:60_Documents/2026-11-14 Rechnung MediaMarkt.pdf",
  hash: "file:abc",
  size_bytes: 10,
  mime_type: "application/pdf",
  confirmed_at: confirmed ? ago(1) : null,
});

function make(item: Record<string, unknown> = {}, cache: Record<string, unknown>[] = []) {
  const db = new FakeSupabase({
    knowledge_items: [
      {
        id: ITEM,
        user_id: UID,
        title: "Rechnung",
        folder_path: "60_Documents",
        status: "inbox",
        file_storage_path: `${UID}/${ITEM}.pdf`,
        file_mime_type: "application/pdf",
        file_size_bytes: 10,
        created_at: ago(1),
        updated_at: ago(0),
        metadata: { original: original() },
        ...item,
      },
    ],
    original_cache: cache,
    sync_status: [{ user_id: UID, device_id: "pc", sync_requested_at: null }],
    folders: [],
  });
  db.storage.set(`kortex-documents/${UID}/${ITEM}.pdf`, { data: new Uint8Array([1]) });
  return { db, ctx: { client: db.client, userId: UID } };
}

describe("openOriginal", () => {
  it("signs the cached original and records that it was opened", async () => {
    const { db, ctx } = make();
    const link = await openOriginal(ctx, ITEM, NOW);
    expect(link).toMatchObject({ state: "ready", name: "2026-11-14 Rechnung MediaMarkt.pdf", mimeType: "application/pdf" });
    expect(db.rows("original_cache")[0]).toMatchObject({ item_id: ITEM, state: "cached", opened_at: NOW.toISOString() });
  });

  it("asks the PC for a pruned original and pokes md-sync", async () => {
    const { db, ctx } = make({}, [{ item_id: ITEM, user_id: UID, state: "pruned" }]);
    db.storage.clear();
    expect(await openOriginal(ctx, ITEM, NOW)).toEqual({ state: "requested", name: "2026-11-14 Rechnung MediaMarkt.pdf" });
    expect(db.rows("original_cache")[0]).toMatchObject({ state: "requested", requested_at: NOW.toISOString() });
    expect(db.rows("sync_status")[0]?.sync_requested_at).toBe(NOW.toISOString());
  });

  it("without the original_cache table it still signs, and never requests", async () => {
    const { db, ctx } = make();
    db.failNext("original_cache", "select", 'relation "kortex.original_cache" does not exist');
    expect((await openOriginal(ctx, ITEM, NOW)).state).toBe("ready");
    db.storage.clear();
    db.failNext("original_cache", "select", 'relation "kortex.original_cache" does not exist');
    expect(await openOriginal(ctx, ITEM, NOW)).toEqual({ state: "none" });
  });

  it("signs an image in the media bucket (bucket from the mime type)", async () => {
    const { db, ctx } = make({ file_storage_path: `${UID}/${ITEM}.jpg`, file_mime_type: "image/jpeg" });
    db.storage.set(`kortex-media/${UID}/${ITEM}.jpg`, { data: new Uint8Array([1]) });
    const link = await openOriginal(ctx, ITEM, NOW);
    expect(link).toMatchObject({ state: "ready" });
    expect(link.state === "ready" && link.url).toContain("/kortex-media/");
  });

  it("an entry without any original has none", async () => {
    const { ctx } = make({ file_storage_path: null, metadata: {} });
    expect(await openOriginal(ctx, ITEM, NOW)).toEqual({ state: "none" });
  });
});

describe("filing requests", () => {
  const filing = { state: "filed", from: "vault:00_Inbox/Dropzone/scan.pdf", to: "vault:60_Documents/x.pdf", at: ago(0), by: "dropzone" };

  it("undo sets the request md-sync carries out", async () => {
    const { db, ctx } = make({ metadata: { original: original(), filing } });
    await requestFiling(ctx, ITEM, "undo", NOW);
    const meta = db.rows("knowledge_items")[0]?.metadata as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- nested JSON
    expect(meta.filing.request).toEqual({ action: "undo", at: NOW.toISOString() });
    expect(meta.original.ref).toBe(original().ref);
    expect(db.rows("sync_status")[0]?.sync_requested_at).toBe(NOW.toISOString());
  });

  it("refuses a request that does not fit the state", async () => {
    const { ctx } = make({ metadata: { filing: { ...filing, from: null, by: "sync" } } });
    await expect(requestFiling(ctx, ITEM, "undo", NOW)).rejects.toThrow();
    await expect(requestFiling(ctx, ITEM, "place", NOW)).rejects.toThrow();
  });

  it("'Wohin?' answered: manual placement into the chosen folder plus the place request", async () => {
    const { db, ctx } = make({ folder_path: "00_Inbox", metadata: { filing: { ...filing, state: "ask", to: null } } });
    await requestFiling(ctx, ITEM, "place", NOW, "60_Documents/Steuern");
    const row = db.rows("knowledge_items")[0]!;
    expect(row).toMatchObject({ folder_path: "60_Documents/Steuern", is_manual_placement: true });
    expect((row.metadata as Record<string, any>).filing.request.action).toBe("place"); // eslint-disable-line @typescript-eslint/no-explicit-any -- nested JSON
  });

  it("delete of a kept copy is only a request (md-sync moves it to the trash)", async () => {
    const copy = { ref: "vault:00_Inbox/Dropzone/Doppelt/scan.pdf", name: "scan.pdf", at: ago(0), state: "kept" };
    const { db, ctx } = make({ metadata: { duplicates: [copy] } });
    await requestDuplicateDeletion(ctx, ITEM, copy.ref, NOW);
    expect((db.rows("knowledge_items")[0]?.metadata as Record<string, any>).duplicates[0].state).toBe("delete_requested"); // eslint-disable-line @typescript-eslint/no-explicit-any -- nested JSON
    await expect(requestDuplicateDeletion(ctx, ITEM, copy.ref, NOW)).rejects.toThrow();
  });
});

describe("loadFiledToday", () => {
  it("lists recent filings with their names and the kept copies", async () => {
    const { ctx } = make({
      metadata: {
        filing: { state: "filed", from: "vault:00_Inbox/Dropzone/scan.pdf", to: "vault:60_Documents/Steuern/2026-11-14 Rechnung.pdf", at: ago(0), by: "dropzone" },
        duplicates: [{ ref: "vault:00_Inbox/Dropzone/Doppelt/scan (1).pdf", name: "scan (1).pdf", at: ago(0), state: "kept" }],
      },
    });
    const today = await loadFiledToday(ctx, NOW);
    expect(today.filings).toEqual([
      expect.objectContaining({ id: ITEM, state: "filed", fromName: "scan.pdf", toName: "2026-11-14 Rechnung.pdf", toFolder: "60_Documents/Steuern", requested: null }),
    ]);
    expect(today.copies).toEqual([expect.objectContaining({ id: ITEM, name: "scan (1).pdf" })]);
  });
});

/** Reads the streamed zip to the end. */
async function exported(ctx: Parameters<typeof buildVaultExport>[0], max?: number) {
  const out = await buildVaultExport(ctx, NOW, max);
  const zip = new Uint8Array(await new Response(out.stream).arrayBuffer());
  return { files: unzipSync(zip), summary: await out.done };
}

describe("buildVaultExport", () => {
  it("streams the entries like md-sync writes them, originals next to them, settings without secrets", async () => {
    const { db, ctx } = make({
      slug: "2026-11-14 Rechnung MediaMarkt",
      type: "pdf",
      content_md: "![[2026-11-14 Rechnung MediaMarkt.pdf]]\n\nText",
      metadata: { original: original() },
    });
    db.rows("knowledge_items").push(
      { id: "55555555-5555-4555-8555-555555555555", user_id: UID, title: "Notiz", slug: "Notiz", folder_path: "10_Notes", status: "inbox", created_at: ago(3), updated_at: ago(3), metadata: {}, content_md: "Hallo" },
      { id: "66666666-6666-4666-8666-666666666666", user_id: UID, title: "Weg", slug: "Weg", folder_path: "10_Notes", status: "archived", created_at: ago(3), updated_at: ago(3), metadata: {} },
    );
    db.tables.user_settings = [{ user_id: UID, locale: "de", accent: "teal", mcp_token_hash: "secret" }];
    const { files, summary } = await exported(ctx);
    expect(Object.keys(files).sort()).toEqual([
      ".kortex/export.json",
      ".kortex/settings.json",
      "10_Notes/Notiz.md",
      "60_Documents/2026-11-14 Rechnung MediaMarkt.md",
      "60_Documents/2026-11-14 Rechnung MediaMarkt.pdf",
    ]);
    const md = strFromU8(files["60_Documents/2026-11-14 Rechnung MediaMarkt.md"]!);
    expect(md).toContain(`id: ${ITEM}`);
    expect(md).toContain("![[2026-11-14 Rechnung MediaMarkt.pdf]]");
    expect(strFromU8(files[".kortex/settings.json"]!)).not.toContain("secret");
    expect(summary).toEqual({ entries: 2, originals: 1, skipped: [] });
  });

  it("takes images from the media bucket and lists what it leaves out, with the reason", async () => {
    const PHOTO = "77777777-7777-4777-8777-777777777777";
    const BIG = "88888888-8888-4888-8888-888888888888";
    const PRUNED = "99999999-9999-4999-8999-999999999999";
    const { db, ctx } = make({ slug: "Rechnung", type: "pdf" });
    const row = (id: string, slug: string, extra: Record<string, unknown>) => ({
      id, user_id: UID, title: slug, slug, type: "image", folder_path: "30_Clippings", status: "inbox", created_at: ago(2), updated_at: ago(2), metadata: {}, content_md: "x", ...extra,
    });
    db.rows("knowledge_items").push(
      row(PHOTO, "Foto", { file_storage_path: `${UID}/${PHOTO}.jpg`, file_mime_type: "image/jpeg", file_size_bytes: 3 }),
      row(BIG, "Gross", { file_storage_path: `${UID}/${BIG}.jpg`, file_mime_type: "image/jpeg", file_size_bytes: 5_000 }),
      row(PRUNED, "Weg", { file_storage_path: `${UID}/${PRUNED}.jpg`, file_mime_type: "image/jpeg", file_size_bytes: 3 }),
    );
    db.storage.set(`kortex-media/${UID}/${PHOTO}.jpg`, { data: new Uint8Array([7, 7, 7]) });
    db.storage.set(`kortex-media/${UID}/${BIG}.jpg`, { data: new Uint8Array(5_000) });
    const { files, summary } = await exported(ctx, 100);
    expect(files["30_Clippings/Foto.jpg"]).toEqual(new Uint8Array([7, 7, 7]));
    expect(summary.skipped).toEqual([
      { path: "30_Clippings/Gross.jpg", reason: "size_budget" },
      { path: "30_Clippings/Weg.jpg", reason: "not_in_storage" },
    ]);
    expect(JSON.parse(strFromU8(files[".kortex/export.json"]!)).skipped).toHaveLength(2);
  });

  it("never writes two files under one name: the original whose name is taken is listed", async () => {
    const OTHER = "77777777-7777-4777-8777-777777777777";
    // A second entry with the stem of the first one's original ("Rechnung.pdf" next to "Rechnung.pdf.md").
    const { db, ctx } = make({ slug: "Rechnung", type: "pdf" });
    db.rows("knowledge_items").push({
      id: OTHER, user_id: UID, title: "Rechnung.pdf", slug: "Rechnung.pdf", type: "pdf", folder_path: "60_Documents", status: "inbox",
      created_at: ago(2), updated_at: ago(2), metadata: {}, content_md: "x", file_storage_path: `${UID}/${OTHER}.pdf`, file_mime_type: "application/pdf", file_size_bytes: 1,
    });
    db.storage.set(`kortex-documents/${UID}/${OTHER}.pdf`, { data: new Uint8Array([2]) });
    const { files, summary } = await exported(ctx);
    const pdfs = Object.keys(files).filter((n) => n.endsWith(".pdf"));
    expect(new Set(pdfs.map((n) => n.toLowerCase())).size).toBe(pdfs.length);
    expect(summary.originals + summary.skipped.filter((x) => x.reason === "name_taken").length).toBe(2);
  });
});

describe("pruneDisplayCache", () => {
  const H = "file:abc";
  /** md-sync saw these bytes in the folder yesterday and Storage holds them too. */
  const checked = (id: string, extra: Record<string, unknown> = {}) => ({
    item_id: id, user_id: UID, state: "cached", opened_at: null, verified_at: ago(1), verified_hash: H, storage_hash: H, ...extra,
  });

  it("prunes old confirmed and checked originals beyond the budget, keeps new and unconfirmed ones", async () => {
    const NEW = "33333333-3333-4333-8333-333333333333";
    const UNCONFIRMED = "44444444-4444-4444-8444-444444444444";
    const { db } = make({ id: ITEM, created_at: ago(90), metadata: { original: { ...original(), confirmed_at: ago(80) } } }, [checked(ITEM), checked(NEW), checked(UNCONFIRMED)]);
    db.rows("knowledge_items").push(
      { id: NEW, user_id: UID, file_storage_path: `${UID}/${NEW}.pdf`, file_size_bytes: 10, created_at: ago(2), metadata: { original: original() } },
      { id: UNCONFIRMED, user_id: UID, file_storage_path: `${UID}/${UNCONFIRMED}.pdf`, file_size_bytes: 10, created_at: ago(90), metadata: {} },
    );
    db.storage.set(`kortex-documents/${UID}/${NEW}.pdf`, { data: new Uint8Array([1]) });
    db.storage.set(`kortex-documents/${UID}/${UNCONFIRMED}.pdf`, { data: new Uint8Array([1]) });
    // Budget 50 MB minimum: make the old file big enough to fall out.
    db.rows("knowledge_items")[0]!.file_size_bytes = 60 * 1024 * 1024;
    db.tables.user_settings = [{ user_id: UID, vault_options: { display_cache: { enabled: true, days: 30, max_mb: 50 } } }];
    const out = await pruneDisplayCache(db.client, NOW);
    expect(out).toEqual({ users: 1, pruned: 1 });
    expect(db.storage.has(`kortex-documents/${UID}/${ITEM}.pdf`)).toBe(false);
    expect(db.storage.has(`kortex-documents/${UID}/${NEW}.pdf`)).toBe(true);
    expect(db.storage.has(`kortex-documents/${UID}/${UNCONFIRMED}.pdf`)).toBe(true);
    expect(db.rows("original_cache").find((r) => r.item_id === ITEM)).toMatchObject({ state: "pruned" });
  });

  it("keeps the copy when md-sync has not checked the bytes recently or they differ", async () => {
    const opts = { display_cache: { enabled: true, days: 30, max_mb: 50 } };
    const big = { created_at: ago(90), file_size_bytes: 60 * 1024 * 1024, metadata: { original: { ...original(), confirmed_at: ago(80) } } };
    for (const cache of [[], [checked(ITEM, { verified_at: ago(10) })], [checked(ITEM, { storage_hash: "file:other" })], [checked(ITEM, { verified_hash: "file:edited" })]]) {
      const { db } = make(big, cache);
      db.tables.user_settings = [{ user_id: UID, vault_options: opts }];
      expect((await pruneDisplayCache(db.client, NOW)).pruned).toBe(0);
      expect(db.storage.has(`kortex-documents/${UID}/${ITEM}.pdf`)).toBe(true);
    }
  });

  it("an image is removed from the media bucket; a failed remove puts the row back to cached", async () => {
    const opts = { display_cache: { enabled: true, days: 30, max_mb: 50 } };
    const img = {
      created_at: ago(90), file_size_bytes: 60 * 1024 * 1024, file_storage_path: `${UID}/${ITEM}.jpg`, file_mime_type: "image/jpeg",
      metadata: { original: { ...original(), confirmed_at: ago(80) } },
    };
    const { db } = make(img, [checked(ITEM)]);
    db.storage.set(`kortex-media/${UID}/${ITEM}.jpg`, { data: new Uint8Array([1]) });
    db.tables.user_settings = [{ user_id: UID, vault_options: opts }];
    db.storageRemoveError = "storage down";
    expect((await pruneDisplayCache(db.client, NOW)).pruned).toBe(0);
    expect(db.rows("original_cache").find((r) => r.item_id === ITEM)).toMatchObject({ state: "cached", pruned_at: null });
    db.storageRemoveError = null;
    expect((await pruneDisplayCache(db.client, NOW)).pruned).toBe(1);
    expect(db.storage.has(`kortex-media/${UID}/${ITEM}.jpg`)).toBe(false);
  });

  it("switched off or without the table, nothing is pruned", async () => {
    const { db } = make({ created_at: ago(900), file_size_bytes: 1e12 }, [checked(ITEM)]);
    db.tables.user_settings = [{ user_id: UID, vault_options: { display_cache: { enabled: false } } }];
    expect((await pruneDisplayCache(db.client, NOW)).pruned).toBe(0);
    db.tables.user_settings = [{ user_id: UID, vault_options: {} }];
    db.failNext("original_cache", "select", "relation does not exist");
    expect(await pruneDisplayCache(db.client, NOW)).toMatchObject({ pruned: 0, skipped: "original_cache missing" });
    expect(db.storage.size).toBe(1);
  });
});
