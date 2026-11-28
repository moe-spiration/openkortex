import { withLocale } from "@kortex/i18n";
import { catalog, type PluginSkill, type ResolvedPlugin } from "@kortex/plugins";
import { msg } from "@/i18n";
import type { IconId } from "@/components/shell/icons";
import { COMMAND_PLUGIN, type CommandId } from "@/lib/shell/orbit";

/*
 * The agent's skills as the pages show them (agent page tiles, Orbit-Bar skill menu): name, one line of
 * what it does, glyph and tint. Texts are English sources (`msg`), shown with `t(...)`. The core's five are
 * listed here; plugins add theirs from their manifest (packages/plugins, e.g. "dossier" of Living dossiers),
 * offered only while the plugin is on (`visibleSkills`). What a skill does on the server is in
 * server/chat/agent.ts (SKILL_PROMPTS) and in the plugin's `instructions`.
 */

export type SkillId = string;

export interface AgentSkillInfo {
  id: SkillId;
  /** The slash command that starts it in the Orbit-Bar. */
  command: CommandId;
  icon: IconId;
  /** Tint of the glyph tile. */
  tint: string;
  label: string;
  help: string;
  /** Asked for when the skill needs a subject; skills without it start at once. */
  ask?: string;
  /** The request of a skill that needs no subject. */
  prompt?: string;
  /** The plugin that brings the skill; core skills have none. */
  plugin?: string;
  /** A skill of a declarative plugin of the account: its texts are the plugin's own (shown as they are, no slash command). */
  declared?: true;
}

/** English source of a manifest text, so the pages translate it with `t(...)` like the core's. */
const en = (fn: () => string): string => withLocale("en", fn);

function fromPlugin(plugin: string, s: PluginSkill): AgentSkillInfo {
  const info: AgentSkillInfo = {
    id: s.id,
    command: s.command as CommandId,
    icon: s.icon as IconId,
    tint: s.tint,
    label: en(s.label),
    help: en(s.help),
    plugin,
  };
  if (s.ask) info.ask = en(s.ask);
  if (s.prompt) info.prompt = en(s.prompt);
  return info;
}

export const AGENT_SKILL_INFO: readonly AgentSkillInfo[] = [
  { id: "briefing", command: "briefing", icon: "o-person", tint: "#60A5FA", label: msg("Briefing"), help: msg("Prepares you for a conversation: dossier, meetings, open points."), ask: msg("Who or what is the briefing about?") },
  { id: "research", command: "recherche", icon: "globe", tint: "#F472B6", label: msg("Research"), help: msg("Searches your vault, compares and writes a report with sources."), ask: msg("Which topic should I research?") },
  { id: "tidy", command: "aufraeumen", icon: "inbox", tint: "#34D399", label: msg("Tidy up"), help: msg("Sorts inbox and filing, merges duplicates, adds tags."), prompt: msg("Sort my inbox and find duplicates.") },
  { id: "draft", command: "entwurf", icon: "mail", tint: "#A5B4FC", label: msg("Draft"), help: msg("Writes mails and texts in your tone, with the knowledge from your vault."), ask: msg("What should I draft?") },
  { id: "week", command: "woche", icon: "calendar", tint: "#2DD4BF", label: msg("Weekly review"), help: msg("Reads journal and new entries and drafts your review."), prompt: msg("Prepare my weekly review with the open loops.") },
  ...catalog().flatMap((p) => (p.contributes.skills ?? []).map((s) => fromPlugin(p.id, s))),
];

/** The skills to offer: the core's and those of plugins that are on. */
export const visibleSkills = (resolved: readonly ResolvedPlugin[]): AgentSkillInfo[] =>
  AGENT_SKILL_INFO.filter((s) => !s.plugin || resolved.some((r) => r.plugin.id === s.plugin && r.enabled));

const pluginOn = (id: string, resolved: readonly ResolvedPlugin[]) => resolved.some((r) => r.plugin.id === id && r.enabled);

/**
 * True for an Orbit-Bar command of a plugin (a skill's, or one of COMMAND_PLUGIN such as /decision) while
 * that plugin is off (the command is hidden).
 */
export const commandOff = (id: string, resolved: readonly ResolvedPlugin[]): boolean => {
  const own = COMMAND_PLUGIN[id as CommandId];
  if (own) return !pluginOn(own, resolved);
  return AGENT_SKILL_INFO.some((s) => s.command === id && !!s.plugin && !pluginOn(s.plugin, resolved));
};

/** The skill an Orbit-Bar command starts; a plugin's only while it is on (pass `resolved`). */
export const skillOfCommand = (id: string, resolved?: readonly ResolvedPlugin[]): AgentSkillInfo | undefined =>
  (resolved ? visibleSkills(resolved) : AGENT_SKILL_INFO).find((s) => s.command === id);
