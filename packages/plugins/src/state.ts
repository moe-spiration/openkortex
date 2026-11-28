import { z } from "zod";
import type { KortexPlugin } from "./manifest";

/*
 * Per-account plugin state: kortex.user_settings.plugins = { [id]: { enabled?, settings? } }.
 * Only what the user changed is stored; everything else comes from the manifest. An unknown id, an
 * invalid value or a missing column (migration not applied yet) all fall back to the defaults, so
 * reading never fails. Pure and client-safe.
 */

export interface PluginEntry {
  enabled?: boolean;
  settings?: Record<string, unknown>;
}
export type PluginsState = Readonly<Record<string, PluginEntry>>;

/** Facts about the account the defaults depend on (filled by the server, empty on the client). */
export interface PluginContext {
  /** Connector ids that are connected (see KortexPlugin.probe). */
  connected?: ReadonlySet<string>;
}

const ID = /^[a-z][a-z0-9-]{0,40}$/;
const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** The stored column as a clean state (anything unreadable is dropped). */
export function parsePluginsState(raw: unknown): PluginsState {
  const out: Record<string, PluginEntry> = {};
  for (const [id, value] of Object.entries(rec(raw) ?? {})) {
    const v = rec(value);
    if (!ID.test(id) || !v) continue;
    const entry: PluginEntry = {};
    if (typeof v.enabled === "boolean") entry.enabled = v.enabled;
    const s = rec(v.settings);
    if (s) entry.settings = s;
    out[id] = entry;
  }
  return out;
}

/** Share of the daily AI budget a plugin may use, in percent (only for plugins that spend AI money). */
export const BUDGET_SHARE_KEY = "budget_share_pct";
const budgetShareField = z.number().int().min(0).max(100).default(100);

/** The full settings schema of a plugin: its own fields plus the budget share where it spends AI money. */
export function settingsSchema(p: KortexPlugin): z.ZodObject {
  const own = p.settings ?? z.object({});
  return p.spendsAi ? own.extend({ [BUDGET_SHARE_KEY]: budgetShareField }) : own;
}

/** Defaults of every setting (the schema parsed from nothing). */
export function defaultSettings(p: KortexPlugin): Record<string, unknown> {
  return settingsSchema(p).parse({}) as Record<string, unknown>;
}

/** The stored settings over the defaults; a field that does not validate keeps its default. */
export function resolveSettings(p: KortexPlugin, stored: Record<string, unknown> | undefined): Record<string, unknown> {
  const schema = settingsSchema(p);
  const out = defaultSettings(p);
  for (const [key, value] of Object.entries(stored ?? {})) {
    const field = schema.shape[key] as z.ZodType | undefined;
    if (!field) continue;
    const parsed = field.safeParse(value);
    if (parsed.success) out[key] = parsed.data;
  }
  return out;
}

/**
 * On/off before the user chose: the manifest's default, but off while a connector of `all` that
 * replaces it by default (`replacesByDefault`) is connected.
 */
export function defaultEnabled(p: KortexPlugin, ctx: PluginContext = {}, all: readonly KortexPlugin[] = []): boolean {
  if (all.some((c) => c.replacesByDefault?.includes(p.id) && ctx.connected?.has(c.id))) return false;
  return p.defaultEnabled ?? true;
}

export interface ResolvedPlugin {
  plugin: KortexPlugin;
  /** The switch (stored choice, else the default). */
  on: boolean;
  /** The user set the switch himself. */
  explicit: boolean;
  /** Required plugins that are off or missing. */
  missing: string[];
  /** Switch on and every requirement met: hooks, skills, tools and crons run. */
  enabled: boolean;
  settings: Record<string, unknown>;
}

/** One plugin with the account's state. `all` resolves `requires` (the catalog the plugin lives in). */
export function resolvePlugin(
  p: KortexPlugin,
  state: PluginsState,
  ctx: PluginContext = {},
  all: readonly KortexPlugin[] = [p],
  seen: ReadonlySet<string> = new Set(),
): ResolvedPlugin {
  const entry = state[p.id];
  const explicit = typeof entry?.enabled === "boolean";
  const on = explicit ? entry!.enabled! : defaultEnabled(p, ctx, all);
  const nextSeen = new Set([...seen, p.id]);
  const missing = (p.requires ?? []).filter((id) => {
    const dep = all.find((x) => x.id === id);
    if (!dep || nextSeen.has(id)) return true;
    return !resolvePlugin(dep, state, ctx, all, nextSeen).enabled;
  });
  return { plugin: p, on, explicit, missing, enabled: on && missing.length === 0, settings: resolveSettings(p, entry?.settings) };
}

/** State after switching one plugin. Settings stay: switching off never forgets them. */
export function withEnabled(state: PluginsState, id: string, enabled: boolean): PluginsState {
  return { ...state, [id]: { ...state[id], enabled } };
}

/** State after changing settings of one plugin (merged over what is stored). */
export function withSettings(state: PluginsState, id: string, patch: Record<string, unknown>): PluginsState {
  return { ...state, [id]: { ...state[id], settings: { ...state[id]?.settings, ...patch } } };
}

/** Budget share of a resolved plugin as a fraction 0..1 (1 for plugins that spend no AI money). */
export function budgetShare(r: Pick<ResolvedPlugin, "plugin" | "settings">): number {
  if (!r.plugin.spendsAi) return 1;
  const pct = Number(r.settings[BUDGET_SHARE_KEY]);
  return Number.isFinite(pct) ? Math.min(1, Math.max(0, pct / 100)) : 1;
}
