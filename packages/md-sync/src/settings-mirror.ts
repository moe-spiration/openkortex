import path from "node:path";
import type { UserSettings } from "@kortex/db";
import type { SyncEngine } from "./engine";
import { readTextIfExists, writeFileAtomic } from "./fs-utils";
import { silentLogger, type Logger } from "./logger";
import { KORTEX_DIR } from "./vault-layout";

/*
 * `<vault>/.kortex/settings.json`: the account's settings mirrored into the folder ("Ein Ordner, eine
 * Wahrheit"), so a move with the folder alone keeps them (the move test restores them into a fresh
 * Kortex). Written by md-sync on start and after every reconcile, only when something changed. Read-only
 * from the folder's side: editing the file changes nothing (the app is where settings are changed).
 * Never contains secrets: token hashes, mail tokens and the embedding lock stay out.
 */

export const SETTINGS_FILE = `${KORTEX_DIR}/settings.json`;

/** Columns that are the user's choices (allowlist; new secret columns can never leak in by accident). */
export const MIRRORED_SETTINGS = [
  "locale",
  "accent",
  "theme_pack",
  "auto_tag_enabled",
  "auto_cluster_enabled",
  "auto_place_threshold",
  "weekly_digest_day",
  "custom_taxonomy",
  "enabled_connectors",
  "ai_routing_config",
  "daily_ai_budget_eur",
  "media_max_minutes",
  "habits",
  "vault_options",
  "plugins",
  "declarative_plugins",
] as const;

export interface SettingsFile {
  version: 1;
  /** When md-sync wrote it (not part of the comparison). */
  exported_at: string;
  settings: Record<string, unknown>;
}

/** The mirrored part of a settings row (unknown columns of a newer database are left out). */
export function settingsSnapshot(row: UserSettings | Record<string, unknown> | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!row) return out;
  const r = row as Record<string, unknown>;
  for (const key of MIRRORED_SETTINGS) if (r[key] !== undefined) out[key] = r[key];
  return out;
}

export interface SettingsMirrorOptions {
  vaultPath: string;
  remote: { getUserSettings(): Promise<UserSettings | null> };
  engine?: Pick<SyncEngine, "on" | "off">;
  logger?: Logger;
  now?: () => Date;
}

export class SettingsMirror {
  private readonly file: string;
  private readonly log: Logger;
  private readonly onReconciled = () => void this.write().catch((e) => this.log.warn("settings mirror failed", { error: String(e) }));

  constructor(private readonly o: SettingsMirrorOptions) {
    this.file = path.join(o.vaultPath, ...SETTINGS_FILE.split("/"));
    this.log = o.logger ?? silentLogger;
  }

  async start(): Promise<this> {
    await this.write().catch((e) => this.log.warn("settings mirror failed", { error: String(e) }));
    this.o.engine?.on("reconciled", this.onReconciled);
    return this;
  }

  stop(): void {
    this.o.engine?.off("reconciled", this.onReconciled);
  }

  /** Writes the file when the settings differ from what it holds. Returns whether it wrote. */
  async write(): Promise<boolean> {
    const row = await this.o.remote.getUserSettings();
    if (!row) return false;
    const settings = settingsSnapshot(row);
    const before = await readTextIfExists(this.file);
    if (before) {
      try {
        if (JSON.stringify((JSON.parse(before) as SettingsFile).settings) === JSON.stringify(settings)) return false;
      } catch {
        // broken file: write it new
      }
    }
    const data: SettingsFile = { version: 1, exported_at: (this.o.now?.() ?? new Date()).toISOString(), settings };
    await writeFileAtomic(this.file, `${JSON.stringify(data, null, 2)}\n`);
    this.log.info("settings mirrored into the folder", { file: SETTINGS_FILE });
    return true;
  }
}

/** Reads `.kortex/settings.json` of a vault (move test, rebuild). Null when missing or broken. */
export async function readSettingsFile(vaultPath: string): Promise<Record<string, unknown> | null> {
  const text = await readTextIfExists(path.join(vaultPath, ...SETTINGS_FILE.split("/")));
  if (!text) return null;
  try {
    const data = JSON.parse(text) as SettingsFile;
    return data.version === 1 && data.settings && typeof data.settings === "object" ? settingsSnapshot(data.settings) : null;
  } catch {
    return null;
  }
}
