import { getLocale, t, type Locale } from "@kortex/i18n";
import { z } from "zod";
import { ALL_PLUGINS } from "./catalog";
import type { KortexPlugin, RemoteConnectionDecl } from "./manifest";
import "./i18n";

/*
 * Declarative plugins (plan 2026-11-25, decision 1: "later declarative plugins without code; never
 * foreign code at runtime"). A declarative plugin is one JSON file: it can contribute agent skills
 * (prompt templates), item templates (Markdown) and connectors to remote MCP servers (an address the
 * user signs in to with OAuth). Nothing in it is executed: every field is text, a number or a switch,
 * unknown fields are refused, and text that a browser could run (script tags, javascript: links, event
 * handler attributes) is refused too.
 *
 * Where they come from: the vault folder `.kortex/plugins/*.json` (md-sync uploads them) or an upload in
 * Settings > Plugins. Stored per account in kortex.user_settings.declarative_plugins
 * (`{ [id]: DeclaredPlugin }`); every reader tolerates a database without the column. Pure and
 * client-safe, like the rest of this package.
 */

export const DECLARATIVE_FORMAT = "kortex-plugin/1";
/** Largest manifest file accepted (bytes of JSON text). */
export const DECLARATIVE_MAX_BYTES = 64 * 1024;
/** Most declarative plugins one account keeps. */
export const DECLARATIVE_MAX_PLUGINS = 20;
/** Folder of the vault md-sync reads declarative plugins from. */
export const DECLARATIVE_VAULT_DIR = ".kortex/plugins";

const SLUG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const slug = (max: number) => z.string().min(2).max(max).regex(SLUG);

/** A text in one or both languages; a plain string is used for both. */
const text = (max: number) =>
  z.union([
    z.string().trim().min(1).max(max),
    z
      .strictObject({ en: z.string().trim().min(1).max(max).optional(), de: z.string().trim().min(1).max(max).optional() })
      .refine((v) => !!(v.en || v.de), { message: "empty text" }),
  ]);
export type DeclaredText = string | { en?: string; de?: string };

/** https only, no user or password in it, a host name with a dot, no IP address, no local names. */
export function isSafeServerUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return false;
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) return false;
  if (/^[\d.]+$/.test(host) || host.startsWith("[")) return false;
  return true;
}

const SkillSchema = z.strictObject({
  id: slug(15),
  label: text(60),
  help: text(200).optional(),
  /** Asked for when the skill needs a subject. */
  ask: text(300).optional(),
  /** The request of a skill that needs no subject. */
  prompt: text(300).optional(),
  /** What the agent should do: added to its instructions while the skill runs. */
  instructions: text(4000),
});

const TemplateSchema = z.strictObject({
  id: slug(15),
  label: text(60),
  /** Markdown the new entry starts with. */
  body: text(20_000),
});

const ToolSchema = z.strictObject({
  /** The tool's name on the server. */
  name: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
  description: text(300).optional(),
  /** "read" changes nothing there; everything else counts as "external" and is only ever proposed. */
  risk: z.enum(["read", "external"]).default("external"),
});

const ConnectorSchema = z.strictObject({
  id: slug(12),
  label: text(60),
  help: text(200).optional(),
  /** Address of the remote MCP server (https). The user signs in there with OAuth. */
  url: z.string().max(300).refine(isSafeServerUrl, { message: "unsafe url" }),
  /** Read only by default: only tools declared "read" are offered. With false, the others become proposals. */
  readOnly: z.boolean().default(true),
  tools: z.array(ToolSchema).min(1).max(30),
});

export const DeclarativeManifestSchema = z.strictObject({
  format: z.literal(DECLARATIVE_FORMAT),
  id: slug(24),
  name: text(60),
  description: text(500).optional(),
  version: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,6}$/),
  author: z.string().trim().min(1).max(80).optional(),
  homepage: z.string().max(300).refine((u) => { try { return new URL(u).protocol === "https:"; } catch { return false; } }, { message: "unsafe url" }).optional(),
  contributes: z
    .strictObject({
      skills: z.array(SkillSchema).max(10).optional(),
      templates: z.array(TemplateSchema).max(20).optional(),
      connectors: z.array(ConnectorSchema).max(3).optional(),
    })
    .refine((c) => !!(c.skills?.length || c.templates?.length || c.connectors?.length), { message: "no contribution" }),
});
export type DeclarativeManifest = z.infer<typeof DeclarativeManifestSchema>;
export type DeclaredSkillDef = NonNullable<DeclarativeManifest["contributes"]["skills"]>[number];
export type DeclaredTemplateDef = NonNullable<DeclarativeManifest["contributes"]["templates"]>[number];
export type DeclaredConnectorDef = NonNullable<DeclarativeManifest["contributes"]["connectors"]>[number];
export type DeclaredToolDef = DeclaredConnectorDef["tools"][number];

/*
 * Text a browser or a Markdown renderer could run. Refused anywhere in the file: a declarative plugin
 * carries words, never code.
 */
const EXECUTABLE = [
  /<\s*script\b/i,
  /<\s*(?:iframe|object|embed|applet|meta|link|base|form)\b/i,
  /\bjavascript\s*:/i,
  /\bvbscript\s*:/i,
  /\bdata\s*:\s*(?:text\/html|application\/(?:x-)?javascript|image\/svg)/i,
  /<[^>]*\son[a-z]+\s*=/i,
];

/** True when a text looks like something that could run (script, event handler, javascript: link). */
export const looksExecutable = (s: string): boolean => EXECUTABLE.some((re) => re.test(s));

function executablePaths(value: unknown, path: string[] = [], out: string[] = []): string[] {
  if (typeof value === "string") {
    if (looksExecutable(value)) out.push(path.join(".") || "(root)");
  } else if (Array.isArray(value)) value.forEach((v, i) => executablePaths(v, [...path, String(i)], out));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) executablePaths(v, [...path, k], out);
  return out;
}

export type ManifestCheck = { ok: true; manifest: DeclarativeManifest } | { ok: false; errors: string[] };

const duplicates = (ids: readonly string[]) => ids.filter((id, i) => ids.indexOf(id) !== i);

/**
 * Reads a declarative plugin file (its JSON text or the parsed value). `reserved` are ids that are taken
 * (default: every bundled plugin). Errors are sentences for the user, in the current language.
 */
/** Ids a declarative plugin may not take: every bundled plugin of this repository. */
export const reservedPluginIds = (): string[] => ALL_PLUGINS.map((p) => p.id);

export function parseDeclarativeManifest(input: unknown, opts: { reserved?: Iterable<string> } = {}): ManifestCheck {
  let raw = input;
  if (typeof input === "string") {
    if (new TextEncoder().encode(input).length > DECLARATIVE_MAX_BYTES) return { ok: false, errors: [t("The file is larger than 64 KB.")] };
    try {
      raw = JSON.parse(input.replace(/^\uFEFF/, ""));
    } catch {
      return { ok: false, errors: [t("This is not a plugin file (JSON expected).")] };
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, errors: [t("This is not a plugin file (JSON expected).")] };
  const code = executablePaths(raw);
  if (code.length) return { ok: false, errors: code.slice(0, 5).map((path) => t("Executable content is not allowed: {path}", { path })) };
  const r = DeclarativeManifestSchema.safeParse(raw);
  if (!r.success) {
    const errors = r.error.issues.slice(0, 5).map((i) => {
      const path = i.path.join(".") || "(root)";
      if (i.code === "unrecognized_keys") return t("Unknown field: {path}", { path: [...i.path, ...i.keys].join(".") });
      if (path === "format") return t("The field format must be \"{format}\".", { format: DECLARATIVE_FORMAT });
      return t("Invalid value at {path}", { path });
    });
    return { ok: false, errors };
  }
  const m = r.data;
  const errors: string[] = [];
  if ([...(opts.reserved ?? reservedPluginIds())].includes(m.id)) errors.push(t("The id {id} belongs to a built-in plugin.", { id: m.id }));
  const c = m.contributes;
  for (const [kind, ids] of [
    ["skills", (c.skills ?? []).map((s) => s.id)],
    ["templates", (c.templates ?? []).map((s) => s.id)],
    ["connectors", (c.connectors ?? []).map((s) => s.id)],
  ] as const)
    for (const id of new Set(duplicates(ids))) errors.push(t("The id {id} is used twice in {kind}.", { id, kind }));
  for (const con of c.connectors ?? [])
    for (const name of new Set(duplicates(con.tools.map((x) => x.name)))) errors.push(t("The id {id} is used twice in {kind}.", { id: name, kind: `connectors.${con.id}.tools` }));
  return errors.length ? { ok: false, errors } : { ok: true, manifest: m };
}

/** One text in the current language (falls back to the other one). */
export function textOf(v: DeclaredText | undefined, locale: Locale = getLocale()): string {
  if (v === undefined) return "";
  if (typeof v === "string") return v;
  return (locale === "de" ? (v.de ?? v.en) : (v.en ?? v.de)) ?? "";
}

/** Both languages of a text (the agent's instructions are kept per language). */
export const bothOf = (v: DeclaredText): { en: string; de: string } => ({ en: textOf(v, "en"), de: textOf(v, "de") });

// --- stored state ------------------------------------------------------------------------------

export type DeclaredSource = "vault" | "upload";

export interface DeclaredPlugin {
  manifest: DeclarativeManifest;
  source: DeclaredSource;
  /** Vault plugins: the file name in .kortex/plugins/. */
  file?: string;
  enabled: boolean;
  installed_at: string;
}
export type DeclarativeStore = Readonly<Record<string, DeclaredPlugin>>;

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The stored column as a clean store: entries whose manifest no longer validates are dropped. */
export function parseDeclarativeStore(raw: unknown, opts: { reserved?: Iterable<string> } = {}): DeclarativeStore {
  const out: Record<string, DeclaredPlugin> = {};
  const reserved = [...(opts.reserved ?? reservedPluginIds())];
  for (const [id, value] of Object.entries(rec(raw) ?? {})) {
    const v = rec(value);
    if (!v) continue;
    const m = parseDeclarativeManifest(v.manifest, { reserved });
    if (!m.ok || m.manifest.id !== id) continue;
    out[id] = {
      manifest: m.manifest,
      source: v.source === "vault" ? "vault" : "upload",
      ...(typeof v.file === "string" && /^[^/\\]{1,120}\.json$/.test(v.file) ? { file: v.file } : {}),
      enabled: v.enabled !== false,
      installed_at: typeof v.installed_at === "string" ? v.installed_at : "",
    };
  }
  return out;
}

/** The store with one plugin added or replaced (a new version keeps the switch). */
export function withDeclared(store: DeclarativeStore, manifest: DeclarativeManifest, source: DeclaredSource, now: Date, file?: string): DeclarativeStore {
  const old = store[manifest.id];
  return {
    ...store,
    [manifest.id]: {
      manifest,
      source,
      ...(file ? { file } : {}),
      enabled: old?.enabled ?? true,
      installed_at: old?.installed_at || now.toISOString(),
    },
  };
}

export function withDeclaredEnabled(store: DeclarativeStore, id: string, enabled: boolean): DeclarativeStore {
  const p = store[id];
  return p ? { ...store, [id]: { ...p, enabled } } : store;
}

/** The store without one plugin. Removing a plugin never touches entries made with it. */
export function withoutDeclared(store: DeclarativeStore, id: string): DeclarativeStore {
  return Object.fromEntries(Object.entries(store).filter(([k]) => k !== id));
}

/**
 * The store after md-sync read `.kortex/plugins/`: every vault plugin is the file as it is now (a file
 * that is gone takes its plugin with it), a switch the user set stays, an upload with the same id is
 * replaced by the file (the folder wins). Uploads with other ids stay.
 */
export function withVaultPlugins(store: DeclarativeStore, files: readonly { file: string; manifest: DeclarativeManifest }[], now: Date): DeclarativeStore {
  let next: DeclarativeStore = Object.fromEntries(Object.entries(store).filter(([, p]) => p.source !== "vault"));
  for (const f of files) {
    const old = store[f.manifest.id];
    next = withDeclared(next, f.manifest, "vault", now, f.file);
    if (old) next = withDeclaredEnabled(next, f.manifest.id, old.enabled);
  }
  return next;
}

/** True when both stores hold the same plugins (ignoring when they were installed). */
export const sameDeclarative = (a: DeclarativeStore, b: DeclarativeStore): boolean => {
  const norm = (s: DeclarativeStore) => JSON.stringify(Object.keys(s).sort().map((k) => [k, s[k]!.manifest, s[k]!.source, s[k]!.file ?? null, s[k]!.enabled]));
  return norm(a) === norm(b);
};

// --- what an enabled plugin brings -------------------------------------------------------------

const enabledOf = (store: DeclarativeStore) => Object.values(store).filter((p) => p.enabled);

/**
 * Id of a declarative skill in agent jobs and requests: "<plugin>_<skill>". Bundled skills never carry an
 * underscore, so the two never meet (a test checks it), and it fits the slug check of agent_jobs.skill.
 */
export const declaredSkillId = (plugin: string, skill: string): string => `${plugin}_${skill}`;
export const DECLARED_SKILL_ID = /^[a-z][a-z0-9-]{1,23}_[a-z][a-z0-9-]{1,14}$/;
export const isDeclaredSkillId = (id: string): boolean => DECLARED_SKILL_ID.test(id);

/** Provider id of a declarative connector in kortex.external_connections: "<plugin>--<connector>". */
export const declaredProvider = (plugin: string, connector: string): string => `${plugin}--${connector}`;
export const isDeclaredProvider = (provider: string): boolean => /^[a-z][a-z0-9-]*--[a-z][a-z0-9-]*$/.test(provider) && !/---/.test(provider);

export interface DeclaredSkill {
  plugin: string;
  /** Runtime id ("<plugin>_<skill>"). */
  id: string;
  skill: DeclaredSkillDef;
}
export const declaredSkills = (store: DeclarativeStore): DeclaredSkill[] =>
  enabledOf(store).flatMap((p) => (p.manifest.contributes.skills ?? []).map((skill) => ({ plugin: p.manifest.id, id: declaredSkillId(p.manifest.id, skill.id), skill })));

/** The agent instructions of a declarative skill while its plugin is on; null otherwise. */
export function declaredSkillInstructions(store: DeclarativeStore, id: string): { en: string; de: string } | null {
  const s = declaredSkills(store).find((x) => x.id === id);
  return s ? bothOf(s.skill.instructions) : null;
}

export interface DeclaredTemplate {
  plugin: string;
  /** "<plugin>_<template>". */
  id: string;
  template: DeclaredTemplateDef;
}
export const declaredTemplates = (store: DeclarativeStore): DeclaredTemplate[] =>
  enabledOf(store).flatMap((p) => (p.manifest.contributes.templates ?? []).map((template) => ({ plugin: p.manifest.id, id: `${p.manifest.id}_${template.id}`, template })));

export interface DeclaredConnector {
  plugin: string;
  /** external_connections.provider. */
  provider: string;
  connector: DeclaredConnectorDef;
}
export const declaredConnectors = (store: DeclarativeStore, opts: { all?: boolean } = {}): DeclaredConnector[] =>
  (opts.all ? Object.values(store) : enabledOf(store)).flatMap((p) =>
    (p.manifest.contributes.connectors ?? []).map((connector) => ({ plugin: p.manifest.id, provider: declaredProvider(p.manifest.id, connector.id), connector })),
  );

/**
 * The tools of a connector the agent is offered: those declared "read", and, when the connector is not
 * read only, the others as "external" (always a proposal the user confirms).
 */
export const offeredTools = (c: DeclaredConnectorDef): DeclaredToolDef[] => c.tools.filter((x) => x.risk === "read" || !c.readOnly);

/**
 * A declarative connector in the shape of a bundled connector with a remote MCP `connection`, so the
 * shared sign-in (web server/connections) and its settings card work for it unchanged. It has no
 * references; its tools reach the agent through `offeredTools`, never through `search`.
 */
export function declaredConnectionPlugin(d: DeclaredConnector): KortexPlugin & { connection: RemoteConnectionDecl } {
  return {
    id: d.plugin,
    kind: "connector",
    label: () => textOf(d.connector.label),
    help: () => textOf(d.connector.help),
    icon: "plug",
    version: "1.0.0",
    edition: "oss",
    platforms: { web: true, windows: true },
    contributes: {},
    connection: {
      provider: d.provider,
      serverHint: () => d.connector.url,
      writeTools: d.connector.tools.filter((x) => x.risk !== "read").map((x) => x.name),
      search: [],
      parse: () => [],
    },
  };
}

/** What a plugin brings, counted (Settings > Plugins). */
export const contributionCounts = (m: DeclarativeManifest) => ({
  skills: m.contributes.skills?.length ?? 0,
  templates: m.contributes.templates?.length ?? 0,
  connectors: m.contributes.connectors?.length ?? 0,
});
