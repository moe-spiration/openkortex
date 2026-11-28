import type { RegisteredType } from "@kortex/db/type-registry";
import type { Feature } from "@kortex/i18n";
import type { z } from "zod";
import type { RiskClass } from "./risk";
import type { SectionDef } from "./sections";

/*
 * The plugin manifest (plan 2026-11-25, section 3). A plugin is a bundled module of this repository:
 * no code is loaded at runtime. The manifest is pure data plus label getters, so web, Android, the
 * MCP server and tests read the same object. What a contribution does on the server (a hook, a
 * cron, a tool) is bound by id in apps/web/src/server/plugins; a test checks both sides match.
 *
 * No `mcp` contribution yet. A `connection` is a remote MCP server the user signs in to with OAuth
 * (apps/web/src/server/connections): the manifest names the provider, which tools mean "may change",
 * and how references (contracts, amounts) are read and parsed. References are read only and never
 * copied into the vault: an entry stores "<provider>:<id>" in metadata.external_refs and shows the
 * live value.
 */

/** One thing in an outside tool an entry can point at (a contract, a booked amount, an account). */
export interface ConnectionReference {
  /** Stored in metadata.external_refs: "<provider>:<kind>:<id>". */
  ref: string;
  kind: "contract" | "amount" | "account" | "other";
  title: string;
  amount?: number;
  currency?: string;
  /** "monthly", "yearly", ... for a contract. */
  interval?: string;
  counterparty?: string;
  /** YYYY-MM-DD: the date of an amount, or the next date of a contract (end, notice). */
  date?: string;
  /** Read only: what the date means ("ends", "notice by", "booked"). */
  dateLabel?: string;
}

/** A remote MCP server this connector signs in to (OAuth 2.1 with discovery and PKCE). */
export interface RemoteConnectionDecl {
  /** kortex.external_connections.provider; also the callback path /api/connections/<provider>/callback. */
  provider: string;
  /** Where the user finds the server address in the tool. */
  serverHint: () => string;
  /** Tools whose presence in tools/list means the user allowed "read and change". */
  writeTools?: readonly string[];
  /**
   * Searching references by a free text (a counterparty, a contract name). Read only. Every listed
   * tool the server offers is called and the answers are merged; tools it does not offer are skipped,
   * so a renamed tool costs one kind of reference, not the connector.
   */
  search: readonly { tool: string; args: (query: string) => Record<string, unknown> }[];
  /** Reads one tool result into references; unknown shapes give an empty list, never an error. */
  parse: (result: unknown, provider: string) => ConnectionReference[];
}

export type PluginKind = "feature" | "connector";
export type PluginEdition = "oss" | "private";

export const PLATFORMS = ["web", "windows", "android", "ios", "extension", "mcp"] as const;
export type Platform = (typeof PLATFORMS)[number];
/** Where the plugin does something (true) or is only settings or absent (false / missing). */
export type PlatformMatrix = Partial<Record<Platform, boolean>>;

/** An agent skill a plugin brings: shown as a tile and slash command, instructions for the model. */
export interface PluginSkill {
  /** Stored in agent_jobs.skill / agent_standing_orders.skill ([a-z][a-z0-9_-]*). */
  id: string;
  /** Slash command in the web Orbit-Bar (its id in lib/shell/orbit.ts). */
  command: string;
  /** Icon id of the web shell (components/shell/icons). */
  icon: string;
  tint: string;
  label: () => string;
  help: () => string;
  /** Asked for when the skill needs a subject; skills without it start at once. */
  ask?: () => string;
  /** The request of a skill that needs no subject. */
  prompt?: () => string;
  /** The skill's line in the agent's system prompt (prompt text, so both languages here). */
  instructions: { en: string; de: string };
}

/** An agent tool a plugin brings. The implementation is bound on the server by `name`. */
export interface PluginTool {
  name: string;
  risk: RiskClass;
}

/** "After an entry was processed": the cheap filter runs inline; AI work becomes an agent job. */
export interface ItemHookDecl {
  /** Only entries of these types (empty or missing = every type). */
  types?: readonly string[];
}

/** Work on the server's hourly cron. */
export interface ScheduleHookDecl {
  cadence: "hourly" | "daily" | "weekly";
  /** Ids of the cron jobs this plugin owns (e.g. "radar", "weekly_digest"). */
  jobs: readonly string[];
}

/** How the server tells that a connector is connected (only what the first connectors need). */
export type ConnectionProbe =
  /** A row in kortex.external_connections with this provider. */
  | { via: "external_connection"; provider: string }
  /** A daily note carries a managed section with this heading (any date, so the default stays stable). */
  | { via: "daily_section"; heading: string };

export interface KortexPlugin {
  /** "radar", "briefing", "dossiers", "griply" ([a-z][a-z0-9-]*). */
  id: string;
  /** Settings > Plugins (feature) or Settings > Connectors (connector). */
  kind: PluginKind;
  label: () => string;
  /** One line under the label in the settings. */
  help: () => string;
  /** Lucide icon name. */
  icon: string;
  version: string;
  /** Private plugins live in src/private/ and are not part of the open-source export. */
  edition: PluginEdition;
  /** Build switch (packages/i18n/product.json `features`) the plugin needs to exist at all. */
  feature?: Feature;
  /** Plugins that must be on for this one to run. */
  requires?: readonly string[];
  platforms: PlatformMatrix;
  /** Default of the on/off switch before the user touched it. Missing = on. */
  defaultEnabled?: boolean;
  /** Connectors only: while connected, these plugins are off by default (the user's choice still wins). */
  replacesByDefault?: readonly string[];
  /** Connectors only: how the server sees that the account is connected. */
  probe?: ConnectionProbe;
  /** Connectors only: a remote MCP server signed in to with the shared OAuth client. */
  connection?: RemoteConnectionDecl;
  /** Spends AI money: the settings get a share of the daily AI budget. */
  spendsAi?: boolean;
  /** Plugin settings, stored in user_settings.plugins[id].settings. Every field needs a default. */
  settings?: z.ZodObject;
  /** Labels of the settings fields (and of enum values) for the generic form. */
  settingsLabels?: Record<string, { label: () => string; help?: () => string; options?: Record<string, () => string> }>;
  contributes: {
    /** Item types this plugin introduces (defined in the type registry; they stay registered when off). */
    types?: readonly RegisteredType[];
    /** Ingestion adapter ids (packages/ai-core adapter registry). */
    adapters?: readonly string[];
    skills?: readonly PluginSkill[];
    tools?: readonly PluginTool[];
    hooks?: { onItemProcessed?: ItemHookDecl; onSchedule?: ScheduleHookDecl };
    /** Managed Markdown sections inside entries (see ./sections). */
    sections?: readonly SectionDef[];
  };
}

/** Identity helper with type checking for manifests. */
export const definePlugin = <const P extends KortexPlugin>(p: P): P => p;
