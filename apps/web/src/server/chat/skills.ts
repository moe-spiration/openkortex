import { DECLARED_SKILL_ID, pluginSkills } from "@kortex/plugins";
import { z } from "zod";

/** Skills of the core; plugins add theirs (packages/plugins, e.g. "dossier" of Living dossiers). */
export const CORE_SKILLS = ["briefing", "research", "tidy", "draft", "week"] as const;
export type CoreSkill = (typeof CORE_SKILLS)[number];

/** Every skill of this build: the core's and those of the bundled plugins (request schemas accept these). */
export const AGENT_SKILLS = [...CORE_SKILLS, ...pluginSkills().map((s) => s.skill.id)] as [string, ...string[]];
export type AgentSkill = string;

/** A skill in a request: one of this build, or a declarative plugin's ("<plugin>_<skill>", checked when it runs). */
export const AgentSkillSchema = z.union([z.enum(AGENT_SKILLS), z.string().regex(DECLARED_SKILL_ID)]);
