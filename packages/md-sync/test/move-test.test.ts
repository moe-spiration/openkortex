import { readFile, rm, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { withHighlightSection } from "@kortex/db";
import { runMoveTest } from "../src/move-test";
import { OriginalKeeper } from "../src/originals";
import { InMemoryRemoteStore } from "../src/remote/memory";
import { SettingsMirror } from "../src/settings-mirror";
import { vaultFiles } from "../src/vault-file";
import { createHarness, USER_ID, type Harness } from "./helpers";

const PDF = new TextEncoder().encode("%PDF-1.4 move test");

describe("move test (Umzugsprobe)", () => {
  let h: Harness;
  afterEach(async () => h?.cleanup());

  /** A synced vault with a note, a filed original, a highlight section and the settings mirror. */
  async function sourceVault() {
    h = await createHarness();
    h.store.userSettings = { locale: "de", accent: "teal", vault_options: {} } as never;
    h.store.storage.set(`${USER_ID}/r.pdf`, PDF);
    h.store.seedItem({ title: "Gedanke", folder_path: "10_Notes", content_md: "Ein Gedanke mit [[Rechnung]]." });
    const pdf = h.store.seedItem({
      title: "Rechnung",
      type: "pdf",
      folder_path: "60_Documents",
      file_storage_path: `${USER_ID}/r.pdf`,
      file_mime_type: "application/pdf",
      metadata: { ingest: { state: "done" }, filing_hint: { document_date: "2026-11-14", kind: "Rechnung", counterparty: "MediaMarkt", subject: "Fernseher" } },
      content_md: withHighlightSection("Text", [{ id: "aaaaaaaa-1111-4111-8111-111111111111", quote_text: "Summe 999 EUR", note_text: null, locator: { page: 1 } }]),
    });
    await h.engine.start();
    const keeper = await new OriginalKeeper({ vaultPath: h.vault, remote: h.store, engine: h.engine, debounceMs: 10, pollMs: 0, sweepDelayMs: 0, minSweepIntervalMs: 0 }).start();
    for (let i = 0; i < 4; i++) {
      await h.settle();
      await keeper.idle();
    }
    await keeper.stop();
    await new SettingsMirror({ vaultPath: h.vault, remote: h.store }).write();
    await h.engine.stop();
    return { pdf };
  }

  it("a fresh Kortex built from the folder alone has every entry, original, reference, highlight and setting", async () => {
    await sourceVault();
    const before = await readFile(h.abs("60_Documents/rechnung.md"), "utf8");
    const report = await runMoveTest({ sourceVault: h.vault, remote: new InMemoryRemoteStore(USER_ID) });
    expect(report.problems).toEqual([]);
    expect(report).toMatchObject({ entries: 2, originals: 1, highlights: 1 });
    expect(report.references).toBeGreaterThanOrEqual(1);
    expect(report.settings).toBeGreaterThanOrEqual(2);
    // The given folder is untouched.
    expect(await readFile(h.abs("60_Documents/rechnung.md"), "utf8")).toBe(before);
  });

  it("reports a missing original and refuses a target that is not empty", async () => {
    await sourceVault();
    await rm(h.abs("60_Documents/rechnung.pdf"));
    const report = await runMoveTest({ sourceVault: h.vault, remote: new InMemoryRemoteStore(USER_ID) });
    expect(report.problems.some((p) => p.includes("is not in the folder"))).toBe(true);

    const busy = new InMemoryRemoteStore(USER_ID);
    busy.seedItem({ title: "schon da" });
    await expect(runMoveTest({ sourceVault: h.vault, remote: busy })).rejects.toThrow(/not empty/);
  });

  it("flags absolute paths in the metadata", async () => {
    await sourceVault();
    const rel = "10_Notes/gedanke.md";
    const text = await readFile(h.abs(rel), "utf8");
    await writeFile(h.abs(rel), text.replace("metadata: {}", "metadata:\n  original:\n    ref: 'C:\\Users\\me\\a.pdf'"));
    const report = await runMoveTest({ sourceVault: h.vault, remote: new InMemoryRemoteStore(USER_ID) });
    expect(report.problems.some((p) => p.includes("absolute path"))).toBe(true);
  });
});

describe("vault files (export)", () => {
  it("uses md-sync's names, -id8 on a collision, and puts the original next to its entry", () => {
    const base = { user_id: USER_ID, parent_item_id: null, folder_id: null, source_platform: "manual", source_url: null, cover_image_url: null, icon: null, cluster_name: null, is_manual_placement: false, tags: [], entities: [], status: "inbox", local_file_hash: null, updated_at: "2026-11-14T10:00:00Z", content_md: "x" } as const;
    const files = vaultFiles(
      [
        { ...base, id: "11111111-0000-4000-8000-000000000001", title: "Plan", slug: "Plan", type: "note", folder_path: "10_Notes", metadata: {}, created_at: "2026-11-01T00:00:00Z" },
        { ...base, id: "22222222-0000-4000-8000-000000000002", title: "plan", slug: "plan", type: "note", folder_path: "10_Notes", metadata: {}, created_at: "2026-11-02T00:00:00Z" },
        { ...base, id: "33333333-0000-4000-8000-000000000003", title: "Scan", slug: "Scan", type: "pdf", folder_path: "60_Documents", metadata: { original_file_name: "IMG_1.PDF" }, created_at: "2026-11-03T00:00:00Z" },
      ] as never,
      (i) => ((i.metadata as Record<string, unknown>).original_file_name as string) ?? null,
    );
    expect(files.map((f) => [f.path, f.originalPath])).toEqual([
      ["10_Notes/Plan.md", null],
      ["10_Notes/plan-22222222.md", null],
      ["60_Documents/Scan.md", "60_Documents/Scan.pdf"],
    ]);
    expect(files[0]?.text).toContain("id: 11111111-0000-4000-8000-000000000001");
  });
});
