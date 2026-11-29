import { columnMissing, forgetColumnMissing, isMissingColumn, markColumnMissing, type Json, type KortexClient } from "@kortex/db";
import {
  DECLARATIVE_MAX_PLUGINS,
  declaredConnectors,
  parseDeclarativeManifest,
  parseDeclarativeStore,
  withDeclared,
  withDeclaredEnabled,
  withoutDeclared,
  type DeclarativeStore,
} from "@kortex/plugins";
import { t } from "@/i18n";

/*
 * Declarative plugins on the server (packages/plugins/src/declarative.ts): the account's manifests in
 * kortex.user_settings.declarative_plugins (migration 20261129100000). Reading is tolerant: a missing
 * column or row means "none", so the app may deploy before the migration. Writing on a database without
 * the column says so instead of failing with a raw error. Nothing here runs code from a manifest.
 */

type Ctx = { client: KortexClient; userId: string };

/** Negative-cache key (packages/db/src/missing-column.ts). */
export const DECLARATIVE_COLUMN_KEY = "user_settings.declarative_plugins";

/** The account's declarative plugins; {} when the column or row is missing or unreadable. */
export async function loadDeclarative(client: KortexClient, userId: string): Promise<DeclarativeStore> {
  if (columnMissing(DECLARATIVE_COLUMN_KEY)) return {};
  const { data, error } = await client.from("user_settings").select("declarative_plugins").eq("user_id", userId).maybeSingle();
  if (isMissingColumn(error)) markColumnMissing(DECLARATIVE_COLUMN_KEY);
  if (error || !data) return {};
  return parseDeclarativeStore((data as { declarative_plugins?: unknown }).declarative_plugins);
}

async function save(c: Ctx, store: DeclarativeStore): Promise<DeclarativeStore> {
  const { data, error } = await c.client
    .from("user_settings")
    .update({ declarative_plugins: store as unknown as Json })
    .eq("user_id", c.userId)
    .select("user_id")
    .maybeSingle();
  if (isMissingColumn(error)) {
    markColumnMissing(DECLARATIVE_COLUMN_KEY);
    throw new Error(t("Plugins without code can be added once the database is updated."));
  }
  if (error) throw new Error(error.message);
  if (!data) throw new Error(t("No settings found"));
  forgetColumnMissing(DECLARATIVE_COLUMN_KEY);
  return store;
}

/** Adds a plugin from an uploaded file (its JSON text). A plugin from the vault folder is changed there. */
export async function installDeclarative(c: Ctx, text: string, now: Date): Promise<DeclarativeStore> {
  const check = parseDeclarativeManifest(text);
  if (!check.ok) throw new Error(check.errors.join(" "));
  const store = await loadDeclarative(c.client, c.userId);
  const old = store[check.manifest.id];
  if (old?.source === "vault") throw new Error(t("This plugin comes from your folder (.kortex/plugins/{file}). Change the file there.", { file: old.file ?? `${check.manifest.id}.json` }));
  if (!old && Object.keys(store).length >= DECLARATIVE_MAX_PLUGINS) throw new Error(t("At most {n} plugins without code per account.", { n: DECLARATIVE_MAX_PLUGINS }));
  return save(c, withDeclared(store, check.manifest, "upload", now));
}

export async function setDeclarativeEnabled(c: Ctx, id: string, enabled: boolean): Promise<DeclarativeStore> {
  const store = await loadDeclarative(c.client, c.userId);
  if (!store[id]) throw new Error(t("Plugin not found"));
  return save(c, withDeclaredEnabled(store, id, enabled));
}

/**
 * Removes an uploaded plugin and the sign-ins of its connectors. Entries made with its templates or
 * skills stay as they are. A plugin from the vault folder is removed by deleting its file there.
 */
export async function removeDeclarative(c: Ctx, id: string, dropConnection: (provider: string) => Promise<void>): Promise<DeclarativeStore> {
  const store = await loadDeclarative(c.client, c.userId);
  const p = store[id];
  if (!p) throw new Error(t("Plugin not found"));
  if (p.source === "vault") throw new Error(t("This plugin comes from your folder (.kortex/plugins/{file}). Delete the file there to remove it.", { file: p.file ?? `${id}.json` }));
  for (const con of declaredConnectors({ [id]: p }, { all: true })) await dropConnection(con.provider).catch(() => undefined);
  return save(c, withoutDeclared(store, id));
}
