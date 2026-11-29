import { columnMissing, isMissingColumn, markColumnMissing, type KortexClient } from "@kortex/db";
import { idChunks } from "../id-chunks";
import { catalog, parsePluginsState, resolveAll, type KortexPlugin, type PluginContext, type PluginsState, type ResolvedPlugin } from "@kortex/plugins";

/*
 * Plugin state on the server: user_settings.plugins (tolerant: a missing column or row means "all
 * defaults", so the app may deploy before migration 20261128140000) and the connector probes the
 * defaults depend on. Every hook, cron, skill and tool asks `pluginsFor(...).enabled(id)`.
 */

type Ctx = { client: KortexClient; userId: string };

export interface UserPlugins {
  state: PluginsState;
  ctx: PluginContext;
  resolved: ResolvedPlugin[];
  enabled(id: string): boolean;
  get(id: string): ResolvedPlugin | undefined;
}

/** Negative-cache key (packages/db/src/missing-column.ts): a database without the column. */
export const PLUGINS_COLUMN_KEY = "user_settings.plugins";

const noteMissing = (error: { code?: string | null } | null) => {
  if (isMissingColumn(error)) markColumnMissing(PLUGINS_COLUMN_KEY);
};

/** The stored state of one user; {} when the column or row is missing. */
export async function loadPluginsState(client: KortexClient, userId: string): Promise<PluginsState> {
  if (columnMissing(PLUGINS_COLUMN_KEY)) return {};
  const { data, error } = await client.from("user_settings").select("plugins").eq("user_id", userId).maybeSingle();
  noteMissing(error);
  if (error || !data) return {};
  return parsePluginsState((data as { plugins?: unknown }).plugins);
}

/** Stored state of many users (crons, service role). Users without a row or column get {}; other errors throw. */
export async function loadPluginsStates(service: KortexClient, userIds: readonly string[]): Promise<Map<string, PluginsState>> {
  const out = new Map<string, PluginsState>();
  if (!userIds.length || columnMissing(PLUGINS_COLUMN_KEY)) return out;
  for (const slice of idChunks(userIds)) {
    const { data, error } = await service.from("user_settings").select("user_id,plugins").in("user_id", slice);
    if (isMissingColumn(error)) {
      markColumnMissing(PLUGINS_COLUMN_KEY);
      return new Map();
    }
    // Any other error: the cron fails this round (and retries) rather than run plugins a user switched off.
    if (error) throw new Error(`load plugin states: ${error.message}`);
    for (const r of (data ?? []) as { user_id: string; plugins?: unknown }[]) out.set(r.user_id, parsePluginsState(r.plugins));
  }
  return out;
}

async function probe(c: Ctx, p: KortexPlugin, now: Date): Promise<boolean> {
  const pr = p.probe;
  if (!pr) return false;
  if (pr.via === "external_connection") {
    const { data, error } = await c.client.from("external_connections").select("status").eq("user_id", c.userId).eq("provider", pr.provider).maybeSingle();
    return !error && (data as { status?: string } | null)?.status === "connected";
  }
  // Stable on purpose: one daily note that ever carried the section counts, with no time window,
  // so the default does not flip back and forth when the outside assistant skips a few days. The
  // user's own switch always wins; nothing is stored automatically.
  void now;
  const { data, error } = await c.client
    .from("knowledge_items")
    .select("id")
    .eq("user_id", c.userId)
    .eq("type", "daily_note")
    .ilike("content_md", `%## ${pr.heading.replace(/[%_]/g, "\\$&")}%`)
    .limit(1);
  return !error && (data ?? []).length > 0;
}

/**
 * Connectors whose connection changes a default the user did not set himself (today: an outside
 * morning brief turns Briefing off). Other probes are not run, so most calls cost no query.
 */
export async function detectConnected(c: Ctx, state: PluginsState, now: Date): Promise<Set<string>> {
  const all = catalog();
  const needed = all.filter((p) => p.probe && (p.replacesByDefault ?? []).some((id) => typeof state[id]?.enabled !== "boolean"));
  const hits = await Promise.all(needed.map((p) => probe(c, p, now).catch(() => false)));
  return new Set(needed.filter((_, i) => hits[i]).map((p) => p.id));
}

export function userPlugins(state: PluginsState, ctx: PluginContext = {}): UserPlugins {
  const resolved = resolveAll(state, ctx);
  const get = (id: string) => resolved.find((r) => r.plugin.id === id);
  return { state, ctx, resolved, get, enabled: (id) => get(id)?.enabled ?? false };
}

/** The plugins of one user, with the connector probes the defaults need. Never throws. */
export async function pluginsFor(c: Ctx, now: Date = new Date(), state?: PluginsState): Promise<UserPlugins> {
  const s = state ?? (await loadPluginsState(c.client, c.userId).catch(() => ({})));
  const connected = await detectConnected(c, s, now).catch(() => new Set<string>());
  return userPlugins(s, { connected });
}
