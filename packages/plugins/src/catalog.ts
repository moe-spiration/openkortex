import { feature } from "@kortex/i18n";
import { briefingPlugin } from "./bundled/briefing";
import { casesPlugin } from "./bundled/cases";
import { digestPlugin } from "./bundled/digest";
import { decisionsPlugin } from "./bundled/decisions";
import { dossiersPlugin } from "./bundled/dossiers";
import { fileMemoryPlugin } from "./bundled/file-memory";
import { localFoldersPlugin } from "./bundled/local-folders";
import { possessionsPlugin } from "./bundled/possessions";
import { radarPlugin } from "./bundled/radar";
import { topicsPlugin } from "./bundled/topics";
import { twinPlugin } from "./bundled/twin";
import type { KortexPlugin, PluginKind, PluginSkill, PluginTool } from "./manifest";
import { PRIVATE_PLUGINS } from "./private";
import { resolvePlugin, type PluginContext, type PluginsState, type ResolvedPlugin } from "./state";

/*
 * The catalog of bundled plugins: the only list of what can be switched on and off. The settings
 * pages (web and Android), the agent's skills and tools, the hooks and crons on the server and the
 * MCP guide are derived from it. Private plugins come from src/private/ (left out of the open-source
 * export); a plugin that needs a build switch (product.json `features`) only exists when it is set.
 */

/** Generic plugins of every edition, in settings order. */
export const OSS_PLUGINS: readonly KortexPlugin[] = [dossiersPlugin, topicsPlugin, decisionsPlugin, twinPlugin, radarPlugin, briefingPlugin, digestPlugin, possessionsPlugin, casesPlugin, fileMemoryPlugin, localFoldersPlugin];

/** Every plugin of this repository, whether or not this build shows it. */
export const ALL_PLUGINS: readonly KortexPlugin[] = [...OSS_PLUGINS, ...PRIVATE_PLUGINS];

/** Plugins of this build (build switches applied). */
export function catalog(): readonly KortexPlugin[] {
  return ALL_PLUGINS.filter((p) => !p.feature || feature(p.feature));
}

export const pluginById = (id: string): KortexPlugin | undefined => catalog().find((p) => p.id === id);

export const pluginsOfKind = (kind: PluginKind): KortexPlugin[] => catalog().filter((p) => p.kind === kind);

/** Every plugin of this build with the account's state. */
export function resolveAll(state: PluginsState, ctx: PluginContext = {}): ResolvedPlugin[] {
  const all = catalog();
  return all.map((p) => resolvePlugin(p, state, ctx, all));
}

/** One plugin with the account's state; null when this build has no such plugin. */
export function resolveOne(id: string, state: PluginsState, ctx: PluginContext = {}): ResolvedPlugin | null {
  const all = catalog();
  const p = all.find((x) => x.id === id);
  return p ? resolvePlugin(p, state, ctx, all) : null;
}

/** True when the plugin exists in this build, is on and its requirements are met. */
export const isPluginEnabled = (id: string, state: PluginsState, ctx: PluginContext = {}): boolean =>
  resolveOne(id, state, ctx)?.enabled ?? false;

/** Ids of the plugins that run for this account. */
export const enabledPluginIds = (state: PluginsState, ctx: PluginContext = {}): Set<string> =>
  new Set(resolveAll(state, ctx).filter((r) => r.enabled).map((r) => r.plugin.id));

/** Skills of every plugin of this build, with the plugin they belong to. */
export const pluginSkills = (): { plugin: string; skill: PluginSkill }[] =>
  catalog().flatMap((p) => (p.contributes.skills ?? []).map((skill) => ({ plugin: p.id, skill })));

/** Tools of every plugin of this build, with the plugin they belong to. */
export const pluginTools = (): { plugin: string; tool: PluginTool }[] =>
  catalog().flatMap((p) => (p.contributes.tools ?? []).map((tool) => ({ plugin: p.id, tool })));

/** The plugin a skill comes from, or null for a core skill. */
export const pluginOfSkill = (skillId: string): string | null => pluginSkills().find((s) => s.skill.id === skillId)?.plugin ?? null;

/** The plugin a tool comes from, or null for a core tool. */
export const pluginOfTool = (name: string): string | null => pluginTools().find((s) => s.tool.name === name)?.plugin ?? null;

/** The plugin that owns a cron job id ("radar", "weekly_digest", ...), or null. */
export const pluginOfJob = (job: string): string | null =>
  catalog().find((p) => p.contributes.hooks?.onSchedule?.jobs.includes(job))?.id ?? null;

/** Build switches (product.json `features`) that private plugins need. */
export const pluginFeatures = (): string[] => [...new Set(ALL_PLUGINS.flatMap((p) => (p.feature ? [p.feature] : [])))];
