import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileHash } from "@kortex/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileMemoryPlacer, insideRoot } from "../src/file-memory/placer";
import { exists } from "../src/fs-utils";
import { OriginalKeeper } from "../src/originals";
import type { SyncItem } from "../src/types";
import { createHarness, type Harness } from "./helpers";

/*
 * Dropzone filing next to related files (file memory, plan bullet 6): a real temp vault and a temp "OneDrive"
 * source folder; the file memory search is a fixture. Existing files there are never touched.
 */
describe("dropzone filing into a source folder", () => {
  let h: Harness;
  let keeper: OriginalKeeper;
  let root: string;
  const wait = { timeout: 10_000, interval: 30 };
  const PDF = new TextEncoder().encode("%PDF-1.4 Police HUK Hausrat 2026");
  const FOLDER = "Dokumente/Versicherungen";
  const on = { plugins: { "local-folders": { enabled: true }, "file-memory": { enabled: true } } };
  const RELATED = [
    { source: "onedrive", path: `${FOLDER}/Police HUK 2024.pdf`, kind: "Police", score: 0.04, sensitive: false },
    { source: "onedrive", path: `${FOLDER}/Beitrag HUK 2025.pdf`, kind: "Police", score: 0.03, sensitive: false },
    { source: "onedrive", path: `${FOLDER}/Kündigung.pdf`, kind: null as string | null, score: 0.02, sensitive: false },
  ];
  let related = RELATED;
  const seedRelated = async () => {
    for (const f of related) {
      await mkdir(path.dirname(path.join(root, f.path)), { recursive: true });
      if (!(await exists(path.join(root, f.path)))) await writeFile(path.join(root, f.path), `existing ${f.path}`);
    }
  };

  const startKeeper = async () => {
    const placer = new FileMemoryPlacer({ roots: { onedrive: root }, settings: async () => on, search: async () => related });
    keeper = await new OriginalKeeper({ vaultPath: h.vault, remote: h.store, engine: h.engine, debounceMs: 10, pollMs: 0, sweepDelayMs: 0, minSweepIntervalMs: 0, placer }).start();
  };
  const settleAll = async () => {
    for (let i = 0; i < 4; i++) {
      await h.settle();
      await keeper.idle();
    }
  };
  const item = (id: string) => h.store.items.get(id) as SyncItem;
  const meta = (id: string) => (item(id).metadata ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- nested JSON
  const dropped = async (name: string) => {
    const rel = `00_Inbox/Dropzone/${name}`;
    await mkdir(path.dirname(h.abs(rel)), { recursive: true });
    await writeFile(h.abs(rel), PDF);
    const row = h.store.seedItem({ title: "scan", type: "pdf", source_platform: "upload", metadata: { ingest: { state: "queued" }, original_file_name: name }, status: "processing" });
    await keeper.handedOver({ rel, name, hash: await fileHash(PDF), size: PDF.byteLength }, row.id);
    return { id: row.id, rel };
  };
  const enriched = (id: string, kind = "Police") =>
    h.store.editItem(id, {
      title: "Police Hausrat",
      folder_path: "60_Documents",
      status: "inbox",
      metadata: {
        ...meta(id),
        ingest: { state: "done" },
        placement: { confidence: 0.9, review: false, folder_path: "60_Documents" },
        filing_hint: { document_date: "2026-11-14", kind, counterparty: "HUK", subject: "Hausrat" },
      },
    });

  beforeEach(async () => {
    h = await createHarness();
    root = await mkdtemp(path.join(os.tmpdir(), "kortex-onedrive-"));
    related = RELATED.map((r) => ({ ...r }));
    await seedRelated();
    await h.engine.start();
    await h.settle();
  });
  afterEach(async () => {
    await keeper?.stop();
    await h.cleanup();
    await rm(root, { recursive: true, force: true });
  });

  it("files a sure match next to the related files, never over one, and undo brings it back", async () => {
    // A file with the planned name is there already: it gets " (2)", the existing one stays as it is.
    await writeFile(path.join(root, FOLDER, "2026-11-14 Police HUK Hausrat.pdf"), "the user's own file");
    await startKeeper();
    const { id, rel } = await dropped("scan_7.pdf");
    enriched(id);
    const placed = path.join(root, FOLDER, "2026-11-14 Police HUK Hausrat (2).pdf");
    await vi.waitFor(async () => {
      await settleAll();
      expect(await exists(placed)).toBe(true);
    }, wait);
    expect(await exists(h.abs(rel))).toBe(false);
    expect(await readFile(path.join(root, FOLDER, "2026-11-14 Police HUK Hausrat.pdf"), "utf8")).toBe("the user's own file");
    for (const f of related) expect(await readFile(path.join(root, f.path), "utf8")).toBe(`existing ${f.path}`);
    expect(meta(id).original).toMatchObject({ ref: `onedrive:${FOLDER}/2026-11-14 Police HUK Hausrat (2).pdf`, confirmed_at: null, placed_by: "dropzone" });
    expect(meta(id).filing).toMatchObject({ state: "filed", from: "vault:00_Inbox/Dropzone/scan_7.pdf", to: `onedrive:${FOLDER}/2026-11-14 Police HUK Hausrat (2).pdf` });
    // The entry stays in the vault and is never pulled into it (no vault copy of the original).
    await settleAll();
    expect((await readdir(h.abs("60_Documents"))).filter((n) => n.endsWith(".pdf"))).toEqual([]);

    h.store.editItem(id, { metadata: { ...meta(id), filing: { ...meta(id).filing, request: { action: "undo", at: new Date().toISOString() } } } });
    await vi.waitFor(async () => {
      await settleAll();
      expect(await exists(h.abs(rel))).toBe(true);
    }, wait);
    expect(await exists(placed)).toBe(false);
    expect(meta(id).filing).toMatchObject({ state: "undone", request: null });
    expect(await readFile(path.join(root, FOLDER, "2026-11-14 Police HUK Hausrat.pdf"), "utf8")).toBe("the user's own file");
  });

  it("below the threshold asks Wohin? with the proposed folder; the answer files it there", async () => {
    related = related.map((r) => ({ ...r, kind: null }));
    related.push({ source: "onedrive", path: "Scans/a.pdf", kind: null, score: 0.05, sensitive: false }, { source: "onedrive", path: "Scans/b.pdf", kind: null, score: 0.05, sensitive: false });
    await seedRelated();
    await startKeeper();
    const { id, rel } = await dropped("scan_8.pdf");
    enriched(id, "Brief");
    await vi.waitFor(async () => {
      await settleAll();
      expect(meta(id).filing?.state).toBe("ask");
    }, wait);
    expect(meta(id).filing.proposal).toMatchObject({ source: "onedrive" });
    expect(await exists(h.abs(rel))).toBe(true);
    const folder = meta(id).filing.proposal.folder as string;

    h.store.editItem(id, { metadata: { ...meta(id), filing: { ...meta(id).filing, request: { action: "place", at: new Date().toISOString(), target: "source" } } } });
    await vi.waitFor(async () => {
      await settleAll();
      expect(meta(id).filing.state).toBe("filed");
    }, wait);
    expect(await exists(path.join(root, folder, "2026-11-14 Brief HUK Hausrat.pdf"))).toBe(true);
    expect(await exists(h.abs(rel))).toBe(false);
  });

  it("keeps vault filing while the plugin is off or nothing related is found", async () => {
    related = [];
    await startKeeper();
    const { id } = await dropped("scan_9.pdf");
    enriched(id);
    await vi.waitFor(async () => {
      await settleAll();
      expect(meta(id).original?.ref).toBe("vault:60_Documents/2026-11-14 Police HUK Hausrat.pdf");
    }, wait);
  });

  it("never resolves a folder outside the source root", () => {
    expect(insideRoot("/data/onedrive", "Dokumente/x")).toBe(path.resolve("/data/onedrive/Dokumente/x"));
    expect(insideRoot("/data/onedrive", "../etc")).toBeNull();
  });
});
