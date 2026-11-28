import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileHash } from "@kortex/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exists } from "../src/fs-utils";
import { OriginalKeeper, filingFolderOf, ingestBusy } from "../src/originals";
import { OriginalsIndex } from "../src/originals-index";
import { readSettingsFile, SettingsMirror, SETTINGS_FILE } from "../src/settings-mirror";
import type { SyncItem } from "../src/types";
import { createHarness, USER_ID, type Harness } from "./helpers";

// Real temp vault + SyncEngine on the in-memory remote; the keeper runs as in the daemon.
describe("original keeper", () => {
  let h: Harness;
  let keeper: OriginalKeeper;
  const wait = { timeout: 10_000, interval: 30 };
  const PDF = new TextEncoder().encode("%PDF-1.4 Rechnung MediaMarkt");

  const startKeeper = async (extra: Partial<ConstructorParameters<typeof OriginalKeeper>[0]> = {}) => {
    keeper = await new OriginalKeeper({ vaultPath: h.vault, remote: h.store, engine: h.engine, debounceMs: 10, pollMs: 0, sweepDelayMs: 0, minSweepIntervalMs: 0, ...extra }).start();
    return keeper;
  };
  const settleAll = async () => {
    for (let i = 0; i < 4; i++) {
      await h.settle();
      await keeper.idle();
    }
  };
  const item = (id: string) => h.store.items.get(id) as SyncItem;
  const meta = (id: string) => (item(id).metadata ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- test reads nested JSON

  /** A file the dropzone handed over: lies in the dropzone, the entry is queued in the pipeline. */
  const dropped = async (name: string, bytes: Uint8Array, seed: Partial<SyncItem> = {}) => {
    const rel = `00_Inbox/Dropzone/${name}`;
    await mkdir(path.dirname(h.abs(rel)), { recursive: true });
    await writeFile(h.abs(rel), bytes);
    const row = h.store.seedItem({
      title: name.replace(/\.[^.]+$/, ""),
      type: "pdf",
      source_platform: "upload",
      metadata: { ingest: { state: "queued" }, original_file_name: name },
      status: "processing",
      ...seed,
    });
    await keeper.handedOver({ rel, name, hash: await fileHash(bytes), size: bytes.byteLength }, row.id);
    return { id: row.id, rel };
  };
  /** The pipeline finished: type folder, name parts, placement confidence. */
  const enriched = (id: string, extra: Record<string, unknown> = {}, confidence = 0.9) =>
    h.store.editItem(id, {
      title: "Rechnung Fernseher",
      folder_path: "60_Documents",
      status: "inbox",
      metadata: {
        ...meta(id),
        ingest: { state: "done" },
        placement: { confidence, review: false, folder_path: "60_Documents" },
        filing_hint: { document_date: "2026-11-14", kind: "Rechnung", counterparty: "MediaMarkt", subject: "Fernseher LG OLED" },
        ...extra,
      },
    });

  beforeEach(async () => {
    h = await createHarness();
    await h.engine.start();
    await h.settle();
  });
  afterEach(async () => {
    await keeper?.stop();
    await h.cleanup();
  });

  it("files a dropped file after the filing template, next to its entry with the same name", async () => {
    await startKeeper();
    const { id, rel } = await dropped("scan_0042.pdf", PDF);
    await settleAll();
    // Still queued: the file waits in the dropzone.
    expect(await exists(h.abs(rel))).toBe(true);

    enriched(id);
    await vi.waitFor(async () => {
      await settleAll();
      expect(await exists(h.abs("60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.pdf"))).toBe(true);
      expect(await exists(h.abs("60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.md"))).toBe(true);
    }, wait);
    expect(await exists(h.abs(rel))).toBe(false);
    const m = meta(id);
    expect(m.original_name).toBe("scan_0042.pdf");
    expect(m.original).toMatchObject({
      ref: "vault:60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.pdf",
      hash: await fileHash(PDF),
      size_bytes: PDF.byteLength,
      mime_type: "application/pdf",
    });
    expect(m.original.confirmed_at).toBeTruthy();
    expect(m.filing).toMatchObject({ state: "filed", from: "vault:00_Inbox/Dropzone/scan_0042.pdf", by: "dropzone" });
    expect(item(id).content_md?.split("\n")[0]).toBe("![[2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.pdf]]");
    expect(await readFile(h.abs("60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.pdf"))).toEqual(Buffer.from(PDF));
    expect(keeper.stats.filed).toBe(1);
  });

  it("never overwrites: a taken name gets ' (2)'", async () => {
    await startKeeper();
    await mkdir(h.abs("60_Documents"), { recursive: true });
    await writeFile(h.abs("60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.pdf"), "someone else's file");
    const { id } = await dropped("scan.pdf", PDF);
    enriched(id);
    await vi.waitFor(async () => {
      await settleAll();
      expect(await exists(h.abs("60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED (2).pdf"))).toBe(true);
    }, wait);
    expect(await readFile(h.abs("60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.pdf"), "utf8")).toBe("someone else's file");
    expect(meta(id).original.ref).toBe("vault:60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED (2).pdf");
  });

  it("below the threshold the file stays and Kortex asks; a place request files it", async () => {
    await startKeeper();
    const { id, rel } = await dropped("unsure.pdf", PDF);
    enriched(id, {}, 0.3);
    await vi.waitFor(async () => {
      await settleAll();
      expect(meta(id).filing?.state).toBe("ask");
    }, wait);
    expect(await exists(h.abs(rel))).toBe(true);
    expect(keeper.isPending(await fileHash(PDF))).toBe(true);

    // "Wohin?" answered in the app: folder chosen, manual placement, place request.
    h.store.editItem(id, {
      folder_path: "60_Documents/Steuern",
      is_manual_placement: true,
      metadata: { ...meta(id), filing: { ...meta(id).filing, request: { action: "place", at: new Date().toISOString() } } },
    });
    await vi.waitFor(async () => {
      await settleAll();
      expect(await exists(h.abs("60_Documents/Steuern/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.pdf"))).toBe(true);
    }, wait);
    expect(meta(id).filing.state).toBe("filed");
    expect(await exists(h.abs(rel))).toBe(false);
  });

  it("undo puts the file back into the dropzone and the entry gets its old name", async () => {
    await startKeeper();
    const { id, rel } = await dropped("brief.pdf", PDF);
    enriched(id);
    const filed = "60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.pdf";
    await vi.waitFor(async () => {
      await settleAll();
      expect(await exists(h.abs(filed))).toBe(true);
    }, wait);
    const previous = meta(id).filing.previous_stem;

    h.store.editItem(id, { metadata: { ...meta(id), filing: { ...meta(id).filing, request: { action: "undo", at: new Date().toISOString() } } } });
    await vi.waitFor(async () => {
      await settleAll();
      expect(await exists(h.abs(rel))).toBe(true);
    }, wait);
    expect(await exists(h.abs(filed))).toBe(false);
    expect(meta(id).filing).toMatchObject({ state: "undone", request: null });
    expect(item(id).slug).toBe(previous);
    expect(item(id).content_md ?? "").not.toContain("![[");
    // Undone means: not filed again on its own.
    await settleAll();
    expect(await exists(h.abs(rel))).toBe(true);
  });

  it("a dropped copy goes to Doppelt/, the entry lists it, delete only on request (into the trash)", async () => {
    await startKeeper();
    const { id } = await dropped("orig.pdf", PDF);
    enriched(id);
    await vi.waitFor(async () => {
      await settleAll();
      expect(meta(id).filing?.state).toBe("filed");
    }, wait);

    const copy = { rel: "00_Inbox/Dropzone/copy.pdf", name: "copy.pdf", hash: await fileHash(PDF), size: PDF.byteLength };
    expect(await keeper.duplicateOf(copy, id)).toBe("duplicate");
    await mkdir(h.abs("00_Inbox/Dropzone/Doppelt"), { recursive: true });
    await writeFile(h.abs("00_Inbox/Dropzone/Doppelt/copy.pdf"), PDF);
    await keeper.keptDuplicate(id, "00_Inbox/Dropzone/Doppelt/copy.pdf", "copy.pdf");
    expect(meta(id).duplicates).toEqual([expect.objectContaining({ ref: "vault:00_Inbox/Dropzone/Doppelt/copy.pdf", state: "kept" })]);
    await settleAll();
    expect(await exists(h.abs("00_Inbox/Dropzone/Doppelt/copy.pdf"))).toBe(true);

    // A request for a path outside Doppelt/ is ignored (never another file of the folder).
    h.store.editItem(id, {
      metadata: {
        ...meta(id),
        duplicates: [
          { ...meta(id).duplicates[0], state: "delete_requested" },
          { ref: "vault:60_Documents/other.pdf", name: "other.pdf", at: "2026-11-14T00:00:00Z", state: "delete_requested" },
        ],
      },
    });
    await mkdir(h.abs("60_Documents"), { recursive: true });
    await writeFile(h.abs("60_Documents/other.pdf"), "keep me");
    await vi.waitFor(async () => {
      await settleAll();
      expect(meta(id).duplicates[0].state).toBe("deleted");
    }, wait);
    expect(await exists(h.abs("00_Inbox/Dropzone/Doppelt/copy.pdf"))).toBe(false);
    expect((await readdir(h.abs(".kortex/trash"))).some((n) => n.endsWith("copy.pdf"))).toBe(true);
    expect(await readFile(h.abs("60_Documents/other.pdf"), "utf8")).toBe("keep me");
  });

  it("adopts a dropped file as the original of an entry that has none in the folder yet", async () => {
    await startKeeper();
    const row = h.store.seedItem({
      title: "Kassenbon",
      type: "pdf",
      folder_path: "60_Documents",
      metadata: { ingest: { state: "done" }, filing_hint: { document_date: "2026-11-01", kind: "Kassenbon", counterparty: "Rewe", subject: "Einkauf" } },
    });
    await settleAll();
    const rel = "00_Inbox/Dropzone/bon.pdf";
    await mkdir(path.dirname(h.abs(rel)), { recursive: true });
    await writeFile(h.abs(rel), PDF);
    expect(await keeper.duplicateOf({ rel, name: "bon.pdf", hash: await fileHash(PDF), size: PDF.byteLength }, row.id)).toBe("adopt");
    await vi.waitFor(async () => {
      await settleAll();
      expect(await exists(h.abs("60_Documents/2026-11-01 Kassenbon Rewe Einkauf.pdf"))).toBe(true);
    }, wait);
  });

  /** The entry's .md as the engine wrote it, with another extension. */
  const beside = (id: string, ext: string) => h.engine.trackedPath(id)!.replace(/\.md$/, `.${ext}`);
  const tracked = async (id: string) =>
    vi.waitFor(async () => {
      await settleAll();
      expect(h.engine.trackedPath(id)).toBeTruthy();
    }, wait);

  it("fetches Storage originals next to the entry as it is: never renames or moves the entry", async () => {
    const day = 86_400_000;
    h.store.storage.set(`${USER_ID}/young.pdf`, PDF);
    h.store.storage.set(`${USER_ID}/old.pdf`, new TextEncoder().encode("%PDF old"));
    h.store.storage.set(`${USER_ID}/inbox.pdf`, new TextEncoder().encode("%PDF inbox"));
    const young = h.store.seedItem({
      title: "Handy Scan",
      type: "pdf",
      folder_path: "60_Documents",
      file_storage_path: `${USER_ID}/young.pdf`,
      file_mime_type: "application/pdf",
      metadata: { ingest: { state: "done" }, original_file_name: "IMG_1.pdf", filing_hint: { document_date: "2026-11-20", kind: "Brief", counterparty: "Finanzamt", subject: "Bescheid" } },
    });
    // An entry in the inbox: a sync fetch must not move it into the type folder.
    const inbox = h.store.seedItem({
      title: "Eingang",
      type: "pdf",
      folder_path: "00_Inbox",
      file_storage_path: `${USER_ID}/inbox.pdf`,
      file_mime_type: "application/pdf",
      metadata: { ingest: { state: "done" }, filing_hint: { document_date: "2026-11-21", kind: "Brief", counterparty: "Bank", subject: "Konto" } },
    });
    const old = h.store.seedItem({
      title: "Alter Vertrag",
      type: "pdf",
      folder_path: "60_Documents",
      file_storage_path: `${USER_ID}/old.pdf`,
      file_mime_type: "application/pdf",
      created_at: new Date(Date.now() - 400 * day).toISOString(),
      metadata: { ingest: { state: "done" }, original_file_name: "vertrag.pdf", filing_hint: { document_date: "2025-09-01", kind: "Vertrag", counterparty: "Telekom", subject: "Mobilfunk" } },
    });
    await tracked(young.id);
    await tracked(inbox.id);
    const slugs = { young: item(young.id).slug, inbox: item(inbox.id).slug, old: item(old.id).slug };
    const youngMd = h.engine.trackedPath(young.id)!;
    await startKeeper();
    await settleAll();
    expect(await exists(h.abs(beside(young.id, "pdf")))).toBe(true);
    expect(meta(young.id).original).toMatchObject({ ref: `vault:${beside(young.id, "pdf")}`, placed_by: "sync" });
    expect(meta(young.id).original.confirmed_at).toBeTruthy();
    expect(meta(young.id).filing).toBeUndefined();
    expect(item(young.id).slug).toBe(slugs.young);
    expect(h.engine.trackedPath(young.id)).toBe(youngMd);
    expect(item(inbox.id).folder_path).toBe("00_Inbox");
    expect(item(inbox.id).slug).toBe(slugs.inbox);
    expect(beside(inbox.id, "pdf").startsWith("00_Inbox/")).toBe(true);
    expect(h.store.originalCache?.get(young.id)).toMatchObject({ state: "cached", storage_hash: await fileHash(PDF) });
    expect(meta(old.id).original).toBeUndefined();

    await tracked(old.id);
    const oldTarget = beside(old.id, "pdf");
    const dry = await keeper.sweep({ backfill: true, dryRun: true });
    expect(dry).toContainEqual(expect.objectContaining({ id: old.id, action: "fetch", to: oldTarget }));
    expect(await exists(h.abs(oldTarget))).toBe(false);
    expect(meta(old.id).original).toBeUndefined();

    await keeper.sweep({ backfill: true });
    expect(await exists(h.abs(oldTarget))).toBe(true);
    expect(meta(old.id).original).toMatchObject({ placed_by: "cleanup" });
    expect(item(old.id).slug).toBe(slugs.old);
    // Storage keeps its copy (only a display cache from now on).
    expect(h.store.storage.has(`${USER_ID}/old.pdf`)).toBe(true);
  });

  it("asks Storage in the bucket of the file's type", async () => {
    const JPG = new TextEncoder().encode("jpg bytes");
    h.store.storage.set(`${USER_ID}/foto.jpg`, JPG);
    const row = h.store.seedItem({
      title: "Foto",
      type: "image",
      folder_path: "30_Clippings",
      file_storage_path: `${USER_ID}/foto.jpg`,
      file_mime_type: "image/jpeg",
      metadata: { ingest: { state: "done" } },
    });
    await tracked(row.id);
    await startKeeper();
    await settleAll();
    expect(h.store.downloads).toContainEqual({ path: `${USER_ID}/foto.jpg`, mimeType: "image/jpeg" });
    expect(await exists(h.abs(beside(row.id, "jpg")))).toBe(true);
  });

  it("start does not wait for the sweep", async () => {
    h.store.storage.set(`${USER_ID}/s.pdf`, PDF);
    const row = h.store.seedItem({ title: "Später", type: "pdf", folder_path: "60_Documents", file_storage_path: `${USER_ID}/s.pdf`, metadata: { ingest: { state: "done" } } });
    await tracked(row.id);
    await startKeeper({ sweepDelayMs: 60_000 });
    expect(keeper.stats.fetched).toBe(0);
    expect(meta(row.id).original).toBeUndefined();
    await keeper.sweep();
    expect(keeper.stats.fetched).toBe(1);
  });

  it("does not download a second copy when another PC confirmed the original", async () => {
    h.store.storage.set(`${USER_ID}/x.pdf`, PDF);
    h.store.seedItem({
      title: "Anderer PC",
      type: "pdf",
      folder_path: "60_Documents",
      file_storage_path: `${USER_ID}/x.pdf`,
      metadata: { ingest: { state: "done" }, original: { ref: "vault:60_Documents/Anderer PC.pdf", hash: "file:x", size_bytes: 3, mime_type: "application/pdf", confirmed_at: "2026-11-01T00:00:00Z" } },
    });
    await startKeeper();
    await settleAll();
    expect(await exists(h.abs("60_Documents/Anderer PC.pdf"))).toBe(false);
    expect(keeper.stats.fetched).toBe(0);
  });

  it("keeps the pair together: the original follows its entry, the entry follows a renamed original", async () => {
    h.store.storage.set(`${USER_ID}/p.pdf`, PDF);
    const row = h.store.seedItem({
      title: "Paar",
      type: "pdf",
      folder_path: "60_Documents",
      file_storage_path: `${USER_ID}/p.pdf`,
      metadata: { ingest: { state: "done" } },
    });
    await tracked(row.id);
    await startKeeper();
    await settleAll();
    const first = beside(row.id, "pdf");
    const stem = path.posix.basename(first, ".pdf");
    expect(await exists(h.abs(first))).toBe(true);

    // The app moves the entry: the original Kortex placed follows.
    h.store.editItem(row.id, { folder_path: "60_Documents/Bank" });
    await vi.waitFor(async () => {
      await settleAll();
      expect(await exists(h.abs(`60_Documents/Bank/${stem}.pdf`))).toBe(true);
    }, wait);
    expect(await exists(h.abs(first))).toBe(false);
    expect(meta(row.id).original.ref).toBe(`vault:60_Documents/Bank/${stem}.pdf`);

    // The user renames the original in Explorer: the entry takes its name.
    await (await import("node:fs/promises")).rename(h.abs(`60_Documents/Bank/${stem}.pdf`), h.abs("60_Documents/Bank/Kontoeröffnung.pdf"));
    await keeper.sweep();
    await vi.waitFor(async () => {
      await settleAll();
      expect(item(row.id).slug).toBe("Kontoeröffnung");
      expect(h.engine.trackedPath(row.id)).toBe("60_Documents/Bank/Kontoeröffnung.md");
    }, wait);
    expect(meta(row.id).original.ref).toBe("vault:60_Documents/Bank/Kontoeröffnung.pdf");
    expect(item(row.id).content_md?.split("\n")[0]).toBe("![[Kontoeröffnung.pdf]]");
  });

  it("never moves a file the user put there when its entry moves", async () => {
    await mkdir(h.abs("60_Documents"), { recursive: true });
    const bytes = new TextEncoder().encode("%PDF mine");
    await writeFile(h.abs("60_Documents/Meine Police.pdf"), bytes);
    const row = h.store.seedItem({
      title: "Meine Police",
      type: "pdf",
      folder_path: "60_Documents",
      metadata: { original: { ref: "vault:60_Documents/Meine Police.pdf", hash: await fileHash(bytes), size_bytes: bytes.byteLength, mime_type: "application/pdf", confirmed_at: null } },
    });
    await tracked(row.id);
    await startKeeper();
    await settleAll();
    h.store.editItem(row.id, { folder_path: "60_Documents/Versicherung" });
    await vi.waitFor(async () => {
      await settleAll();
      expect(h.engine.trackedPath(row.id)?.startsWith("60_Documents/Versicherung/")).toBe(true);
    }, wait);
    await keeper.sweep();
    expect(await exists(h.abs("60_Documents/Meine Police.pdf"))).toBe(true);
    expect(meta(row.id).original.ref).toBe("vault:60_Documents/Meine Police.pdf");
  });

  it("a confirmed original that vanished from the folder loses its confirmation (Storage keeps the only copy)", async () => {
    h.store.storage.set(`${USER_ID}/v.pdf`, PDF);
    const row = h.store.seedItem({ title: "Weg", type: "pdf", folder_path: "60_Documents", file_storage_path: `${USER_ID}/v.pdf`, metadata: { ingest: { state: "done" } } });
    // An unrelated older copy with the same bytes elsewhere: it was there before, so it is not taken for it.
    await mkdir(h.abs("10_Notes"), { recursive: true });
    await writeFile(h.abs("10_Notes/alte Kopie.pdf"), PDF);
    await tracked(row.id);
    await new Promise((r) => setTimeout(r, 20));
    await startKeeper({ clockSlackMs: 0 });
    await settleAll();
    const file = beside(row.id, "pdf");
    expect(meta(row.id).original.confirmed_at).toBeTruthy();
    expect(h.store.originalCache?.get(row.id)?.verified_hash).toBe(await fileHash(PDF));
    await (await import("node:fs/promises")).rm(h.abs(file));
    await keeper.sweep();
    await settleAll();
    expect(meta(row.id).original.confirmed_at).toBeNull();
    expect(meta(row.id).original.missing_since).toBeTruthy();
    expect(meta(row.id).original.ref).toBe(`vault:${file}`);
    expect(item(row.id).slug).not.toBe("alte Kopie");
    // Not fetched back on its own (the user may have removed it); the cleanup helper restores it.
    expect(await exists(h.abs(file))).toBe(false);
    await keeper.sweep({ backfill: true });
    expect(await exists(h.abs(file))).toBe(true);
    expect(meta(row.id).original.confirmed_at).toBeTruthy();
  });

  it("never takes another entry's file for a lost original", async () => {
    h.store.storage.set(`${USER_ID}/x1.pdf`, PDF);
    h.store.storage.set(`${USER_ID}/x2.pdf`, PDF);
    const a = h.store.seedItem({ title: "Erste", type: "pdf", folder_path: "60_Documents", file_storage_path: `${USER_ID}/x1.pdf`, metadata: { ingest: { state: "done" } } });
    const b = h.store.seedItem({ title: "Zweite", type: "pdf", folder_path: "60_Documents/B", file_storage_path: `${USER_ID}/x2.pdf`, metadata: { ingest: { state: "done" } } });
    await tracked(a.id);
    await tracked(b.id);
    await startKeeper({ clockSlackMs: 0 });
    await settleAll();
    const fileA = beside(a.id, "pdf");
    const fileB = beside(b.id, "pdf");
    await (await import("node:fs/promises")).rm(h.abs(fileA));
    await keeper.sweep();
    await settleAll();
    expect(meta(a.id).original.ref).toBe(`vault:${fileA}`);
    expect(meta(a.id).original.confirmed_at).toBeNull();
    expect(meta(b.id).original.ref).toBe(`vault:${fileB}`);
    expect(await exists(h.abs(fileB))).toBe(true);
  });

  it("does not confirm a dropped file whose Storage copy has other bytes", async () => {
    await startKeeper();
    const { id } = await dropped("anders.pdf", PDF, { file_storage_path: `${USER_ID}/anders.pdf`, file_mime_type: "application/pdf" });
    h.store.storage.set(`${USER_ID}/anders.pdf`, new TextEncoder().encode("%PDF other bytes"));
    enriched(id);
    await vi.waitFor(async () => {
      await settleAll();
      expect(meta(id).filing?.state).toBe("filed");
    }, wait);
    expect(meta(id).original.confirmed_at).toBeNull();
    expect(meta(id).original.placed_by).toBe("dropzone");
    expect(h.store.originalCache?.get(id)?.storage_hash ?? null).toBeNull();
  });

  it("releases a dropped file into .processed when its entry was deleted before filing", async () => {
    await startKeeper();
    const { id, rel } = await dropped("weg.pdf", PDF);
    h.store.removeItem(id);
    await settleAll();
    await keeper.sweep();
    expect(await exists(h.abs(rel))).toBe(false);
    const day = new Date().toISOString().slice(0, 10);
    expect(await exists(h.abs(`00_Inbox/Dropzone/.processed/${day}/weg.pdf`))).toBe(true);
  });

  it("uploads a pruned original again on request; tolerates a database without original_cache", async () => {
    h.store.storage.set(`${USER_ID}/u.pdf`, PDF);
    const row = h.store.seedItem({
      title: "Upload",
      type: "pdf",
      folder_path: "60_Documents",
      file_storage_path: `${USER_ID}/u.pdf`,
      metadata: { ingest: { state: "done" } },
    });
    await startKeeper();
    await settleAll();
    expect(meta(row.id).original?.confirmed_at).toBeTruthy();
    // Pruned by the web runtime, then someone opens it.
    h.store.storage.delete(`${USER_ID}/u.pdf`);
    h.store.originalCache?.set(row.id, { state: "requested", size_bytes: null, requested_at: new Date().toISOString(), uploaded_at: null });
    await keeper.handleUploadRequests();
    expect(h.store.storage.get(`${USER_ID}/u.pdf`)).toEqual(PDF);
    expect(h.store.originalCache?.get(row.id)?.state).toBe("cached");
    expect(keeper.stats.uploaded).toBe(1);

    h.store.originalCache = null;
    await expect(keeper.handleUploadRequests()).resolves.toBeUndefined();
    await expect(keeper.sweep()).resolves.toBeInstanceOf(Array);
  });
});

describe("originals index", () => {
  it("re-hashes a binary only when size or mtime changed", async () => {
    const h = await createHarness();
    try {
      await mkdir(h.abs("60_Documents"), { recursive: true });
      const rel = "60_Documents/a.pdf";
      await writeFile(h.abs(rel), "one");
      const idx = await OriginalsIndex.load(h.vault, USER_ID);
      const st = await (await import("node:fs/promises")).stat(h.abs(rel));
      idx.set("i1", { rel, hash: "file:stale", size: st.size, mtimeMs: st.mtimeMs });
      // Same size + mtime: trusted without reading (the stale hash stays).
      expect(await idx.verify(h.vault, "i1")).toEqual({ hash: "file:stale", changed: false });
      await writeFile(h.abs(rel), "two!");
      const later = new Date(Date.now() + 5000);
      await utimes(h.abs(rel), later, later);
      const v = await idx.verify(h.vault, "i1");
      expect(v?.changed).toBe(true);
      expect(v?.hash).toBe(await fileHash(new TextEncoder().encode("two!")));
      expect(await idx.verify(h.vault, "missing")).toBeNull();
      await idx.save();
      const again = await OriginalsIndex.load(h.vault, USER_ID);
      expect(again.get("i1")?.hash).toBe(v?.hash);
    } finally {
      await h.cleanup();
    }
  });
});

describe("keeper helpers", () => {
  it("knows when the pipeline is still busy and where an inbox entry is filed", () => {
    expect(ingestBusy({ metadata: { ingest: { state: "processing" } }, status: "inbox" })).toBe(true);
    expect(ingestBusy({ metadata: { ingest: { state: "done" } }, status: "processing" })).toBe(false);
    expect(ingestBusy({ metadata: {}, status: "processing" })).toBe(true);
    expect(filingFolderOf({ folder_path: "00_Inbox", type: "pdf", is_manual_placement: false })).toBe("60_Documents");
    expect(filingFolderOf({ folder_path: "00_Inbox", type: "pdf", is_manual_placement: true })).toBe("00_Inbox");
    expect(filingFolderOf({ folder_path: "60_Documents/Steuern", type: "pdf", is_manual_placement: false })).toBe("60_Documents/Steuern");
  });
});

describe("settings mirror", () => {
  it("writes the account's choices into .kortex/settings.json, never secrets, only when changed", async () => {
    const h = await createHarness();
    try {
      h.store.userSettings = {
        locale: "de",
        accent: "teal",
        auto_place_threshold: 0.8,
        vault_options: { filing_template: "{date} {subject}" },
        mcp_token_hash: "secret-hash",
        mail_ingest_token: "secret-token",
      } as never;
      let t = 0;
      const mirror = new SettingsMirror({ vaultPath: h.vault, remote: h.store, now: () => new Date(Date.UTC(2026, 10, 28, 0, 0, t++)) });
      expect(await mirror.write()).toBe(true);
      const text = await readFile(h.abs(SETTINGS_FILE), "utf8");
      expect(text).not.toContain("secret");
      expect(await readSettingsFile(h.vault)).toEqual({
        locale: "de",
        accent: "teal",
        auto_place_threshold: 0.8,
        vault_options: { filing_template: "{date} {subject}" },
      });
      expect(await mirror.write()).toBe(false);
      (h.store.userSettings as Record<string, unknown>).accent = "plum";
      expect(await mirror.write()).toBe(true);
      expect((await readSettingsFile(h.vault))?.accent).toBe("plum");
      await writeFile(h.abs(SETTINGS_FILE), "{broken");
      expect(await readSettingsFile(h.vault)).toBeNull();
      expect(await mirror.write()).toBe(true);
    } finally {
      await h.cleanup();
    }
  });
});
