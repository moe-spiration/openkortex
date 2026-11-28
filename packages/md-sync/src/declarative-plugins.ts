import { promises as fs } from "node:fs";
import path from "node:path";
import type { UserSettings } from "@kortex/db";
import {
  DECLARATIVE_MAX_BYTES,
  DECLARATIVE_MAX_PLUGINS,
  DECLARATIVE_VAULT_DIR,
  parseDeclarativeManifest,
  parseDeclarativeStore,
  sameDeclarative,
  withVaultPlugins,
  type DeclarativeManifest,
  type DeclarativeStore,
} from "@kortex/plugins";
import type { SyncEngine } from "./engine";
import { silentLogger, type Logger } from "./logger";

/*
 * Declarative plugins from the folder (packages/plugins/src/declarative.ts, "Ein Ordner, eine
 * Wahrheit"): every `<vault>/.kortex/plugins/*.json` that validates becomes a plugin of the account
 * (user_settings.declarative_plugins, source "vault"). Read on start and after every reconcile; a file
 * that is gone takes its plugin with it, the switch the user set in the app stays. md-sync only reads
 * the folder: it never writes, renames or deletes a plugin file. A file that does not validate is
 * skipped with a warning (nothing in it is ever run). A database without the column is left alone.
 */

export interface DeclarativeRemote {
  getUserSettings(): Promise<UserSettings | null>;
  /** Stores the account's declarative plugins; false when the database has no column for them yet. */
  setDeclarativePlugins(store: DeclarativeStore): Promise<boolean>;
}

export interface DeclarativeSyncOptions {
  vaultPath: string;
  remote: DeclarativeRemote;
  engine?: Pick<SyncEngine, "on" | "off">;
  logger?: Logger;
  now?: () => Date;
}

export interface VaultPluginFile {
  file: string;
  manifest: DeclarativeManifest;
}

/** The valid plugin files of the folder (sorted by name) and the problems of the others. */
export async function readVaultPlugins(vaultPath: string): Promise<{ files: VaultPluginFile[]; problems: { file: string; errors: string[] }[] }> {
  const dir = path.join(vaultPath, ...DECLARATIVE_VAULT_DIR.split("/"));
  let names: string[];
  try {
    names = (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".json")).map((e) => e.name);
  } catch {
    return { files: [], problems: [] };
  }
  const files: VaultPluginFile[] = [];
  const problems: { file: string; errors: string[] }[] = [];
  const seen = new Set<string>();
  for (const file of names.sort().slice(0, DECLARATIVE_MAX_PLUGINS * 2)) {
    const full = path.join(dir, file);
    const stat = await fs.stat(full).catch(() => null);
    if (!stat || stat.size > DECLARATIVE_MAX_BYTES) {
      problems.push({ file, errors: ["too large"] });
      continue;
    }
    const check = parseDeclarativeManifest(await fs.readFile(full, "utf8"));
    if (!check.ok) {
      problems.push({ file, errors: check.errors });
      continue;
    }
    if (seen.has(check.manifest.id)) {
      problems.push({ file, errors: [`duplicate id ${check.manifest.id}`] });
      continue;
    }
    seen.add(check.manifest.id);
    if (files.length < DECLARATIVE_MAX_PLUGINS) files.push({ file, manifest: check.manifest });
  }
  return { files, problems };
}

export class DeclarativePluginsSync {
  private readonly log: Logger;
  private readonly onReconciled = () => void this.sync().catch((e) => this.log.warn("declarative plugins sync failed", { error: String(e) }));

  constructor(private readonly o: DeclarativeSyncOptions) {
    this.log = o.logger ?? silentLogger;
  }

  async start(): Promise<this> {
    await this.sync().catch((e) => this.log.warn("declarative plugins sync failed", { error: String(e) }));
    this.o.engine?.on("reconciled", this.onReconciled);
    return this;
  }

  stop(): void {
    this.o.engine?.off("reconciled", this.onReconciled);
  }

  /** Uploads the folder's plugins when they differ from the stored ones. Returns whether it wrote. */
  async sync(): Promise<boolean> {
    const row = (await this.o.remote.getUserSettings()) as (UserSettings & { declarative_plugins?: unknown }) | null;
    // No row, or a database without the column: nothing to do (the app reads "none").
    if (!row || row.declarative_plugins === undefined) return false;
    const { files, problems } = await readVaultPlugins(this.o.vaultPath);
    for (const p of problems) this.log.warn("plugin file skipped", { file: `${DECLARATIVE_VAULT_DIR}/${p.file}`, errors: p.errors.join(" ") });
    const current = parseDeclarativeStore(row.declarative_plugins);
    const next = withVaultPlugins(current, files, this.o.now?.() ?? new Date());
    if (sameDeclarative(current, next)) return false;
    const written = await this.o.remote.setDeclarativePlugins(next);
    if (written) this.log.info("plugins from the folder updated", { plugins: files.map((f) => f.manifest.id).join(", ") || "none" });
    return written;
  }
}
