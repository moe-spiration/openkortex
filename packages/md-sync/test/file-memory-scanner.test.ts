import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiFileAi, type EvaluateInput, type FileAi } from "../src/file-memory/ai";
import { InMemoryFileIndexStore } from "../src/file-memory/memory";
import { FILE_MEMORY_STATE, FileMemoryScanner } from "../src/file-memory/scanner";
import { photoMetaFrom } from "../src/file-memory/exif";
import { silentLogger } from "../src/logger";

const plugins = (extra: { sensitive?: string[]; tiers?: string[]; off?: boolean } = {}) => ({
  plugins: {
    "local-folders": { enabled: true, settings: { sources: ["docs = Dokumente"], sensitive: extra.sensitive ?? [] } },
    "file-memory": { enabled: !extra.off, settings: { tiers: extra.tiers ?? [] } },
  },
});

class FakeAi implements FileAi {
  embedded: string[][] = [];
  evaluated: { id: string; input: EvaluateInput }[] = [];
  budget = false;
  async embed(fileIds: readonly string[]) {
    this.embedded.push([...fileIds]);
    return { embedded: fileIds.length, budget: false };
  }
  async evaluate(file: { id: string; name: string }, input: EvaluateInput) {
    if (this.budget) return { status: "budget" as const };
    this.evaluated.push({ id: file.id, input });
    return { status: "done" as const, kind: "policy", description: "Hausratpolice 2024" };
  }
}

describe("file memory scanner", () => {
  let root: string;
  let vault: string;
  let store: InMemoryFileIndexStore;
  let ai: FakeAi;
  const put = async (rel: string, content: string | Uint8Array = "x") => {
    const abs = path.join(root, ...rel.split("/"));
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
  };
  const scanner = (opts: Partial<ConstructorParameters<typeof FileMemoryScanner>[0]> = {}) =>
    new FileMemoryScanner({ vaultPath: vault, roots: { docs: root }, store, ai, logger: silentLogger, locale: "de", ...opts });

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "kortex-src-"));
    vault = await mkdtemp(path.join(tmpdir(), "kortex-vault-"));
    store = new InMemoryFileIndexStore();
    store.settings = plugins();
    ai = new FakeAi();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(vault, { recursive: true, force: true });
  });

  it("indexes metadata and text, skips dev folders, vaults and links, and never changes a file", async () => {
    await put("Versicherungen/Hausrat.txt", "Hausratversicherung Beitrag 120 Euro");
    await put("Versicherungen/Foto.jpg", new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
    await put("Code/app/node_modules/x/index.js", "x");
    await put("Code/app/readme.md", "Projekt");
    await put("AnderesVault/.kortex/state.json", "{}");
    await put("AnderesVault/notiz.md", "geheim");
    await put("Versicherungen/~$Hausrat.docx", "lock");
    const before = await readdir(path.join(root, "Versicherungen"));
    const stats = await scanner().runPass();

    expect(stats.sources).toEqual(["docs"]);
    expect([...store.files.values()].map((f) => f.path).sort()).toEqual([
      "Code/app/readme.md",
      "Versicherungen/Foto.jpg",
      "Versicherungen/Hausrat.txt",
    ]);
    const txt = store.byPath("Versicherungen/Hausrat.txt")!;
    expect(txt.tier).toBe(2);
    expect(txt.hash).toMatch(/^file:[0-9a-f]{64}$/);
    expect(await store.chunkText(txt.id)).toContain("Hausratversicherung");
    expect(store.byPath("Versicherungen/Foto.jpg")!.tier).toBe(1);
    expect(ai.embedded.flat()).toContain(txt.id);
    expect(await readdir(path.join(root, "Versicherungen"))).toEqual(before);
    expect(await readFile(path.join(root, "Versicherungen", "Hausrat.txt"), "utf8")).toBe("Hausratversicherung Beitrag 120 Euro");
  });

  it("writes one folder card per folder and keeps the user's notes on the next update", async () => {
    await put("Versicherungen/Hausrat.txt", "Police");
    const s = scanner();
    await s.runPass();
    const [card] = [...store.cards.values()];
    expect(card!.folder_path).toBe("60_Documents/Files/docs");
    expect(card!.title).toBe("Versicherungen");
    expect(card!.metadata.folder_ref).toBe("docs:Versicherungen");
    expect(card!.content_md).toContain("**Hausrat.txt**");
    expect(store.byPath("Versicherungen/Hausrat.txt")!.folder_card_item_id).toBe(card!.id);

    card!.content_md = card!.content_md.replace(/(## Eigene Notizen[^\n]*\n)/, "$1\nVertrag läuft bis 2027.\n");
    expect(card!.content_md).toContain("Vertrag läuft bis 2027.");
    await put("Versicherungen/KFZ.txt", "Kfz");
    await s.runPass();
    const updated = store.cards.get(card!.id)!;
    expect(updated.content_md).toContain("**KFZ.txt**");
    expect(updated.content_md).toContain("Vertrag läuft bis 2027.");
    expect(store.cards.size).toBe(1);
    expect(JSON.parse(await readFile(path.join(vault, FILE_MEMORY_STATE), "utf8")).cards["docs:Versicherungen"]).toBeTruthy();
  });

  it("is incremental and drops rows of vanished files only", async () => {
    await put("A/a.txt", "eins");
    await put("A/b.txt", "zwei");
    const s = scanner();
    await s.runPass();
    const upserts = store.upserts;
    const again = await s.runPass();
    expect(again.upserted).toBe(0);
    expect(store.upserts).toBe(upserts);
    await rm(path.join(root, "A", "b.txt"));
    // Half of the source gone at once: a second pass has to agree before the row goes.
    const third = await s.runPass();
    expect(third.removed).toBe(0);
    expect(store.byPath("A/b.txt")).toBeDefined();
    const fourth = await s.runPass();
    expect(fourth.removed).toBe(1);
    expect(store.byPath("A/b.txt")).toBeUndefined();
    expect(store.byPath("A/a.txt")).toBeDefined();
  });

  it("never mass-deletes after a walk that saw nothing, and keeps other sources going", async () => {
    await put("A/a.txt", "eins");
    const s = scanner();
    await s.runPass();
    await rm(path.join(root, "A", "a.txt"));
    expect((await s.runPass()).removed).toBe(0);
    expect(store.byPath("A/a.txt")).toBeDefined();
    // Root gone entirely: the source is not reachable, its rows stay.
    await rm(root, { recursive: true, force: true });
    const gone = await s.runPass();
    expect(gone.removed).toBe(0);
    expect(store.byPath("A/a.txt")).toBeDefined();
  });

  it("never puts sensitive files or secret names on a card or into chunks", async () => {
    store.settings = plugins({ sensitive: ["docs:Gesundheit"] });
    await put("Gesundheit/Befund.txt", "Diagnose");
    await put("Keys/.env", "TOKEN=1");
    await put("Keys/id_rsa", "KEY");
    await put("Keys/Notiz.txt", "harmlos");
    await scanner().runPass();
    const cards = [...store.cards.values()];
    expect(cards.map((c) => c.metadata.folder_ref)).toEqual(["docs:Keys"]);
    expect(cards[0]!.content_md).not.toContain(".env");
    for (const f of store.files.values()) if (f.name !== "Notiz.txt") expect(store.chunks.get(f.id) ?? []).toHaveLength(0);
  });

  it("keeps sensitive folders and online-only files at tier 1", async () => {
    store.settings = plugins({ sensitive: ["docs:Gesundheit"] });
    await put("Gesundheit/Befund.txt", "Diagnose");
    await put("Cloud/Groß.txt", "nur online");
    const s = scanner({ isOnlineOnly: (st) => st.size === Buffer.byteLength("nur online") });
    await s.runPass();
    const sens = store.byPath("Gesundheit/Befund.txt")!;
    expect(sens.sensitive).toBe(true);
    expect(sens.tier).toBe(1);
    expect(store.chunks.get(sens.id)).toBeUndefined();
    const cloud = store.byPath("Cloud/Groß.txt")!;
    expect(cloud.online_only).toBe(true);
    expect(cloud.tier).toBe(1);
    expect(cloud.hash).toBeNull();
  });

  it("drops the chunks when a folder becomes sensitive", async () => {
    await put("Gesundheit/Befund.txt", "Diagnose");
    const s = scanner();
    await s.runPass();
    const id = store.byPath("Gesundheit/Befund.txt")!.id;
    expect(await store.chunkText(id)).toContain("Diagnose");
    store.settings = plugins({ sensitive: ["docs:Gesundheit"] });
    await s.runPass();
    expect(await store.chunkText(id)).toBe("");
    expect(store.files.get(id)!.tier).toBe(1);
  });

  it("ignores folders with tier 0 and evaluates requested files within the budget", async () => {
    store.settings = plugins({ tiers: ["docs:Privat = 0"] });
    await put("Privat/x.txt", "nein");
    await put("Versicherungen/Hausrat.txt", "Hausratversicherung");
    const s = scanner({ now: () => new Date("2026-11-28T12:00:00") }); // outside the night window
    await s.runPass();
    expect(store.byPath("Privat/x.txt")).toBeUndefined();
    const f = store.byPath("Versicherungen/Hausrat.txt")!;
    expect(ai.evaluated).toHaveLength(0);
    await store.patchFile(f.id, { evaluate_requested_at: "2026-11-28T11:00:00Z" });
    ai.budget = true;
    expect((await s.runPass()).evaluated).toBe(0);
    ai.budget = false;
    expect((await s.runPass()).evaluated).toBe(1);
    expect(ai.evaluated[0]!.input.text).toContain("Hausratversicherung");
  });

  it("evaluates chosen folders at night only", async () => {
    store.settings = plugins({ tiers: ["docs:Versicherungen = 3"] });
    await put("Versicherungen/Hausrat.txt", "Hausratversicherung");
    await scanner({ now: () => new Date("2026-11-28T12:00:00") }).runPass();
    expect(ai.evaluated).toHaveLength(0);
    await scanner({ now: () => new Date("2026-11-28T03:00:00") }).runPass();
    expect(ai.evaluated).toHaveLength(1);
  });

  it("performs a confirmed rename and never overwrites", async () => {
    await put("Scans/scan001.txt", "Rechnung Stadtwerke");
    await put("Scans/scan002.txt", "Rechnung Telekom");
    await put("Scans/Telekom.txt", "schon da");
    const s = scanner();
    await s.runPass();
    const a = store.byPath("Scans/scan001.txt")!;
    const b = store.byPath("Scans/scan002.txt")!;
    // Proposed only: nothing happens.
    await store.patchFile(a.id, { tidy: { state: "proposed", action: "rename", to: "Scans/Stadtwerke.txt" } });
    await s.runPass();
    expect(await readdir(path.join(root, "Scans"))).toContain("scan001.txt");
    const confirmed_at = new Date().toISOString();
    await store.patchFile(a.id, { tidy: { state: "confirmed", action: "rename", from: "docs:Scans/scan001.txt", to: "Scans/Stadtwerke.txt", confirmed_at } });
    await store.patchFile(b.id, { tidy: { state: "confirmed", action: "rename", to: "Scans/Telekom.txt", confirmed_at } });
    const stats = await s.runPass();
    expect(stats.tidied).toBe(1);
    const names = await readdir(path.join(root, "Scans"));
    expect(names).toContain("Stadtwerke.txt");
    expect(names).not.toContain("scan001.txt");
    expect(await readFile(path.join(root, "Scans", "Telekom.txt"), "utf8")).toBe("schon da");
    expect(names).toContain("scan002.txt");
    expect(store.files.get(a.id)!.path).toBe("Scans/Stadtwerke.txt");
    expect((store.files.get(a.id)!.tidy as { state: string }).state).toBe("done");
    expect((store.files.get(b.id)!.tidy as { state: string; error: string })).toMatchObject({ state: "failed", error: "target exists" });
  });

  it("does nothing while the plugin is off and pauses without the database table", async () => {
    store.settings = plugins({ off: true });
    await put("A/a.txt", "eins");
    expect((await scanner().runPass()).skipped).toBe("plugin off");
    expect(store.files.size).toBe(0);
    store.settings = plugins();
    store.missing = true;
    const stats = await scanner().runPass();
    expect(stats.skipped).toBe("database without file memory");
  });

  it("skips the vault when it lies inside a source", async () => {
    await put("Kortex/notiz.md", "vault");
    await put("Dokumente/a.txt", "a");
    await rm(vault, { recursive: true, force: true });
    vault = path.join(root, "Kortex");
    await scanner({ vaultPath: vault }).runPass();
    expect(store.byPath("Kortex/notiz.md")).toBeUndefined();
    expect(store.byPath("Dokumente/a.txt")).toBeDefined();
  });
});

describe("photo metadata", () => {
  it("reads EXIF camera and date from a JPEG head and size from a PNG", () => {
    // Minimal little-endian TIFF: IFD0 with Make, Model and an Exif IFD with DateTimeOriginal.
    const tiff: number[] = [0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00];
    const entries = 3;
    const ifd0 = 8;
    const ifd0Size = 2 + entries * 12 + 4;
    const exifIfd = ifd0 + ifd0Size;
    const exifSize = 2 + 12 + 4;
    let dataAt = exifIfd + exifSize;
    const strings: { at: number; s: string }[] = [];
    const str = (s: string) => {
      const at = dataAt;
      strings.push({ at, s });
      dataAt += s.length + 1;
      return at;
    };
    const u16 = (v: number) => [v & 0xff, v >> 8];
    const u32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24];
    const make = "Apple";
    const model = "iPhone 15";
    const date = "2024:07:01 18:30:00";
    const body = [
      ...u16(entries),
      ...u16(0x010f), ...u16(2), ...u32(make.length + 1), ...u32(str(make)),
      ...u16(0x0110), ...u16(2), ...u32(model.length + 1), ...u32(str(model)),
      ...u16(0x8769), ...u16(4), ...u32(1), ...u32(exifIfd),
      ...u32(0),
      ...u16(1),
      ...u16(0x9003), ...u16(2), ...u32(date.length + 1), ...u32(str(date)),
      ...u32(0),
    ];
    const out = [...tiff, ...body];
    for (const { at, s } of strings) {
      while (out.length < at) out.push(0);
      out.push(...[...s].map((c) => c.charCodeAt(0)), 0);
    }
    const app1 = [...[..."Exif"].map((c) => c.charCodeAt(0)), 0, 0, ...out];
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 0xff, ...app1, 0xff, 0xd9]);
    expect(photoMetaFrom(jpeg)).toEqual({ make: "Apple", model: "iPhone 15", taken_at: "2024-07-01T18:30:00" });

    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(png.buffer).setUint32(16, 640);
    new DataView(png.buffer).setUint32(20, 480);
    expect(photoMetaFrom(png)).toEqual({ width: 640, height: 480 });
    expect(photoMetaFrom(new Uint8Array([1, 2, 3]))).toEqual({});
  });
});

describe("ApiFileAi (token mode)", () => {
  const reply = (status: number, body: unknown) =>
    (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

  it("sends the work to /api/sync/files and maps budget, offline and old servers", async () => {
    let seen: { url: string; body: Record<string, unknown> } | null = null;
    const ok = (async (url: string, init: RequestInit) => {
      seen = { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
      return new Response(JSON.stringify({ ok: true, kind: "policy", description: "Police" }), { status: 200 });
    }) as unknown as typeof fetch;
    const ai = new ApiFileAi("https://kortex.example", "kx_x", ok);
    expect(await ai.evaluate({ id: "f1", name: "a.txt" }, { text: "Hausrat" })).toEqual({ status: "done", kind: "policy", description: "Police" });
    expect(seen!.url).toBe("https://kortex.example/api/sync/files");
    expect(seen!.body).toMatchObject({ op: "evaluate", file_id: "f1", text: "Hausrat" });
    expect(await new ApiFileAi("https://k", "t", reply(402, { error: { code: "budget" } })).evaluate({ id: "f", name: "n" }, {})).toEqual({ status: "budget" });
    expect((await new ApiFileAi("https://k", "t", reply(404, null)).evaluate({ id: "f", name: "n" }, {})).status).toBe("unavailable");
    const offline = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect(await new ApiFileAi("https://k", "t", offline).embed(["a"])).toEqual({ embedded: 0, budget: false });
    expect(await new ApiFileAi("https://k", "t", reply(200, { embedded: 3 })).embed(["a"])).toEqual({ embedded: 3, budget: false });
  });
});
