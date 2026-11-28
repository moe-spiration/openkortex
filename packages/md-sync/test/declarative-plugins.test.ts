import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UserSettings } from "@kortex/db";
import { DECLARATIVE_FORMAT, parseDeclarativeStore, withDeclared, withDeclaredEnabled, type DeclarativeStore } from "@kortex/plugins";
import { DeclarativePluginsSync, readVaultPlugins } from "../src/declarative-plugins";

/* `.kortex/plugins/*.json` → user_settings.declarative_plugins (md-sync reads the folder, never writes it). */

const example = path.join(__dirname, "..", "..", "plugins", "examples", "meal-planner.json");
const plugin = (id: string, body = "## Notes\n") => ({ format: DECLARATIVE_FORMAT, id, name: id, version: "1.0.0", contributes: { templates: [{ id: "memo", label: "Memo", body }] } });

function remote(initial: unknown = {}) {
  let row: Record<string, unknown> | null = { user_id: "u1", declarative_plugins: initial };
  const writes: DeclarativeStore[] = [];
  return {
    writes,
    set row(r: Record<string, unknown> | null) {
      row = r;
    },
    get store() {
      return parseDeclarativeStore(row?.declarative_plugins);
    },
    async getUserSettings() {
      return row as unknown as UserSettings | null;
    },
    async setDeclarativePlugins(store: DeclarativeStore) {
      writes.push(store);
      row = { ...row, declarative_plugins: JSON.parse(JSON.stringify(store)) };
      return true;
    },
  };
}

describe("declarative plugins from the folder", () => {
  let vault: string;
  let dir: string;
  beforeEach(async () => {
    vault = await mkdtemp(path.join(tmpdir(), "kortex-plugins-"));
    dir = path.join(vault, ".kortex", "plugins");
    await mkdir(dir, { recursive: true });
  });
  afterEach(() => rm(vault, { recursive: true, force: true }));

  it("uploads valid files, skips invalid and executable ones, and never touches the files", async () => {
    await writeFile(path.join(dir, "meal-planner.json"), await readFile(example, "utf8"));
    await writeFile(path.join(dir, "broken.json"), "{ nope");
    await writeFile(path.join(dir, "evil.json"), JSON.stringify(plugin("evil", "<script>alert(1)</script>")));
    await writeFile(path.join(dir, "code.json"), JSON.stringify({ ...plugin("code"), main: "index.js" }));
    await writeFile(path.join(dir, "readme.md"), "# not a plugin");
    const before = (await readdir(dir)).sort();
    const r = remote();
    const sync = new DeclarativePluginsSync({ vaultPath: vault, remote: r });
    expect(await sync.sync()).toBe(true);
    expect(Object.keys(r.store)).toEqual(["meal-planner"]);
    expect(r.store["meal-planner"]).toMatchObject({ source: "vault", file: "meal-planner.json", enabled: true });
    const { problems } = await readVaultPlugins(vault);
    expect(problems.map((p) => p.file).sort()).toEqual(["broken.json", "code.json", "evil.json"]);
    // nothing changed: no second write; the folder is as it was
    expect(await sync.sync()).toBe(false);
    expect(r.writes).toHaveLength(1);
    expect((await readdir(dir)).sort()).toEqual(before);
  });

  it("keeps the user's switch and uploads, and drops a plugin whose file is gone", async () => {
    await writeFile(path.join(dir, "a.json"), JSON.stringify(plugin("alpha")));
    const uploaded = withDeclared({}, parseDeclarativeStore({ beta: { manifest: plugin("beta"), source: "upload" } }).beta!.manifest, "upload", new Date());
    const r = remote(uploaded);
    const sync = new DeclarativePluginsSync({ vaultPath: vault, remote: r });
    await sync.sync();
    expect(Object.keys(r.store).sort()).toEqual(["alpha", "beta"]);
    r.row = { user_id: "u1", declarative_plugins: withDeclaredEnabled(r.store, "alpha", false) };
    await writeFile(path.join(dir, "a.json"), JSON.stringify({ ...plugin("alpha"), version: "1.1.0" }));
    await sync.sync();
    expect(r.store.alpha).toMatchObject({ enabled: false });
    expect(r.store.alpha!.manifest.version).toBe("1.1.0");
    await rm(path.join(dir, "a.json"));
    await sync.sync();
    expect(Object.keys(r.store)).toEqual(["beta"]);
  });

  it("leaves a database without the column alone", async () => {
    await writeFile(path.join(dir, "a.json"), JSON.stringify(plugin("alpha")));
    const r = remote();
    r.row = { user_id: "u1" };
    expect(await new DeclarativePluginsSync({ vaultPath: vault, remote: r }).sync()).toBe(false);
    expect(r.writes).toHaveLength(0);
    // no folder at all: nothing found, nothing written
    await rm(dir, { recursive: true });
    expect(await readVaultPlugins(vault)).toEqual({ files: [], problems: [] });
  });
});
