"use server";

import { requestLocale } from "@/app/request-locale";
import { enterRequestLocale } from "@/i18n/server";
import { t } from "@/i18n";
import { columnMissing, isMissingColumn, markColumnMissing, type KortexClient } from "@kortex/db";
import { PLUGINS_COLUMN_KEY } from "@/server/plugins/state";
import { dataSource } from "@/lib/supabase/config";
import { ensureBootstrapped, getSession } from "@/lib/supabase/server";
import { newMcpTokenRecord } from "@/lib/settings/mcp-token";
import { checkUserSettingsPatch } from "@/lib/settings/patch";
import type { ClientUserSettings, McpTokenInfo } from "@/lib/settings/types";

/*
 * Server actions behind the settings store (lib/settings/store.tsx) in live mode. They run as the
 * signed-in user (RLS) and also filter by user_id. Never throw to the client: `{ ok: false, error }`,
 * the store rolls its optimistic change back.
 *
 * The browser never sees mcp_token_hash: reads select every column except it.
 */

export type SettingsResult<T> = { ok: true; data: T } | { ok: false; error: string };

type Ctx = { client: KortexClient; userId: string };

/** Every user_settings column the client may read (all but mcp_token_hash). */
const CLIENT_COLUMNS =
  "user_id,preferred_chat_model,preferred_fast_model,embedding_model,auto_tag_enabled,auto_cluster_enabled," +
  "weekly_digest_day,custom_taxonomy,enabled_connectors,subscription_tier,ai_routing_config,embedding_lock," +
  "mcp_token_hint,mcp_token_created_at,locale,habits,daily_ai_budget_eur,auto_place_threshold,theme_pack,accent,updated_at";

async function run<T>(what: string, fn: (ctx: Ctx) => Promise<T>): Promise<SettingsResult<T>> {
  enterRequestLocale(await requestLocale());
  if (dataSource() === "mock")
    return { ok: false, error: t("Mock mode: settings stay on this device") };
  try {
    const session = await getSession();
    if (!session) return { ok: false, error: t("Not signed in") };
    await ensureBootstrapped(session);
    return { ok: true, data: await fn({ client: session.client, userId: session.user.id }) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[kortex] ${what} failed:`, message);
    return { ok: false, error: message };
  }
}

/** `plugins` (migration 20261128140000) is read when the column exists; without it the row has `{}`. */
const WITH_PLUGINS = `${CLIENT_COLUMNS},plugins`;
const missingColumn = isMissingColumn;

async function readRow({ client, userId }: Ctx): Promise<ClientUserSettings> {
  const columns = columnMissing(PLUGINS_COLUMN_KEY) ? CLIENT_COLUMNS : WITH_PLUGINS;
  let res = await client.from("user_settings").select(columns).eq("user_id", userId).maybeSingle();
  if (res.error && columns === WITH_PLUGINS && missingColumn(res.error)) {
    markColumnMissing(PLUGINS_COLUMN_KEY);
    res = await client.from("user_settings").select(CLIENT_COLUMNS).eq("user_id", userId).maybeSingle();
  }
  const { data, error } = res;
  if (error) throw new Error(error.message);
  if (!data) throw new Error(t("No settings found"));
  return { plugins: {}, ...(data as object) } as unknown as ClientUserSettings;
}

/** The signed-in user's user_settings row (without the token hash). */
export async function getUserSettings(): Promise<SettingsResult<ClientUserSettings>> {
  return run("getUserSettings", readRow);
}

/** Saves whitelisted columns (lib/settings/patch.ts) and returns the saved row. */
export async function updateUserSettings(
  patch: unknown,
): Promise<SettingsResult<ClientUserSettings>> {
  const check = checkUserSettingsPatch(patch);
  if (!check.ok) return { ok: false, error: check.error };
  return run("updateUserSettings", async (ctx) => {
    if (!Object.keys(check.patch).length) return readRow(ctx);
    const { data, error } = await ctx.client
      .from("user_settings")
      .update(check.patch as never)
      .eq("user_id", ctx.userId)
      .select("user_id")
      .maybeSingle();
    if (error) throw new Error(check.patch.plugins && missingColumn(error) ? t("Plugins can be switched once the database is updated.") : error.message);
    if (!data) throw new Error(t("No settings found"));
    return readRow(ctx);
  });
}

/**
 * New MCP bearer token: generated here, stored as SHA-256 hash + hint, returned exactly once.
 * The previous token stops working immediately.
 */
export async function rotateMcpToken(): Promise<SettingsResult<McpTokenInfo & { token: string }>> {
  return run("rotateMcpToken", async ({ client, userId }) => {
    const { token, columns } = newMcpTokenRecord();
    const { data, error } = await client
      .from("user_settings")
      .update(columns)
      .eq("user_id", userId)
      .select("user_id");
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error(t("No settings found"));
    return { token, hint: columns.mcp_token_hint, createdAt: columns.mcp_token_created_at };
  });
}

/** Revokes the MCP bearer token (clears hash, hint and timestamp). */
export async function revokeMcpToken(): Promise<SettingsResult<null>> {
  return run("revokeMcpToken", async ({ client, userId }) => {
    const { error } = await client
      .from("user_settings")
      .update({ mcp_token_hash: null, mcp_token_hint: null, mcp_token_created_at: null })
      .eq("user_id", userId);
    if (error) throw new Error(error.message);
    return null;
  });
}
