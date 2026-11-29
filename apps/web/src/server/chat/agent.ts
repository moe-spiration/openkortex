import { z } from "zod";
import { byLocale, getLocale } from "@kortex/i18n";
import { insertTaskOnce } from "@kortex/db";
import { t } from "@/i18n";
import { getItem, updateItem } from "../repo";
import { createNoteFor, updateNoteFor, type NoteCtx } from "../notes/service";
import { editNoteFor, ReplacementSchema, type EditData } from "./edit";
import type { Citation } from "./contract";
import type { ContextSource } from "./retrieval";
import { isDossierType, updateDossier } from "@/lib/dossier";
import { TOPIC_TYPE, TWIN_CONFIDENCE, TWIN_HINT_KINDS, declaredSkillInstructions, foldPending, isDeclaredSkillId, pluginSkills, stricter, topicState, withTopicState, writeTopic, type DeclarativeStore, type RiskClass } from "@kortex/plugins";
import { callDeclaredTool } from "../plugins/declarative-tools";
import { applyTwinUpdate, restoreTwinPages, twinOn } from "../plugins/twin";
import type { Json } from "@kortex/db";
import { localDay } from "@/lib/reminders";
import { confirmTidy, undoTidy } from "../files/tidy";

/*
 * Agent copilot: instead of one retrieval pass the chat model works in steps. It searches the vault
 * as often as it needs (`vault_search`), reads whole entries (`note_read`) and, depending on the
 * autonomy level, proposes or carries out changes:
 *   read  no write tools at all
 *   ask   write tools only record a proposal (`data-proposal`); nothing changes until the user
 *         confirms it (POST /api/chat/agent, op "execute")
 *   self  write tools run at once; every result carries what is needed to undo it (op "undo")
 * Changes stay inside the user's vault. Everything is scoped by user_id and RLS like the editor.
 */

export const AGENT_AUTONOMY = ["read", "ask", "self"] as const;
export type AgentAutonomy = (typeof AGENT_AUTONOMY)[number];

import { CORE_SKILLS, type AgentSkill } from "./skills";
export { AGENT_SKILLS, CORE_SKILLS, type AgentSkill } from "./skills";

const TwinStatements = z
  .array(z.object({ text: z.string().trim().min(1).max(400), sources: z.array(z.string().max(60)).min(1).max(4), confidence: z.enum(TWIN_CONFIDENCE) }))
  .max(30);

/** A change the agent wants to make. The same shape is proposed, confirmed and executed. */
export const AgentActionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("note_create"),
    title: z.string().trim().min(1).max(300),
    markdown: z.string().max(60_000),
    folder_path: z.string().trim().min(1).max(300).optional(),
  }),
  z.object({
    kind: z.literal("note_edit"),
    item_id: z.uuid(),
    /** Title of the entry, for the confirmation card only. */
    item_title: z.string().max(300).optional(),
    replacements: z.array(ReplacementSchema).max(50).optional(),
    append_markdown: z.string().max(20_000).optional(),
    new_title: z.string().max(300).optional(),
  }),
  z.object({
    /** Living dossier of a person, company or project: only the two agent sections change. */
    kind: z.literal("dossier_update"),
    item_id: z.uuid(),
    item_title: z.string().max(300).optional(),
    /** New text of "Where things stand". */
    state: z.string().max(6_000).optional(),
    /** The complete new list of open points. */
    open_points: z.array(z.string().trim().min(1).max(400)).max(30).optional(),
  }),
  z.object({
    /** Topic page (type concept): only the four agent sections change; what was waiting is linked. */
    kind: z.literal("topic_update"),
    item_id: z.uuid(),
    item_title: z.string().max(300).optional(),
    state: z.string().max(6_000).optional(),
    new_points: z.array(z.string().trim().min(1).max(600)).max(40).optional(),
    contradictions: z.array(z.string().trim().min(1).max(600)).max(20).optional(),
    questions: z.array(z.string().trim().min(1).max(400)).max(20).optional(),
  }),
  z.object({
    /** Digital twin: statements per page (sources are entry ids) and up to three hints of the week. */
    kind: z.literal("twin_update"),
    pages: z
      .object({ profile: TwinStatements, topics: TwinStatements, thinking: TwinStatements, evolution: TwinStatements })
      .partial()
      .optional(),
    hints: z
      .array(z.object({ kind: z.enum(TWIN_HINT_KINDS), text: z.string().trim().min(1).max(600), sources: z.array(z.string().max(60)).min(1).max(4) }))
      .max(6)
      .optional(),
  }),
  z.object({
    kind: z.literal("task_create"),
    title: z.string().trim().min(1).max(300),
    description: z.string().max(2_000).optional(),
    due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    /** The entry the task comes from. */
    source_item_id: z.uuid().optional(),
  }),
  z.object({
    /**
     * File memory "Aufräumen": a new name or place for a file in the user's source folders. Always a
     * proposal; confirming hands the order to md-sync on the PC, which never overwrites.
     */
    kind: z.literal("file_tidy"),
    file_id: z.uuid(),
    file_name: z.string().max(300),
    /** Source ref now (`onedrive:Scans/scan001.pdf`). */
    from: z.string().max(1100),
    /** Source-relative path afterwards, same source. */
    to: z.string().min(1).max(1024),
    action: z.enum(["rename", "move"]),
    reason: z.string().max(400).optional(),
  }),
  z.object({
    /**
     * A tool of a declarative connector that changes something outside (risk `external`). Always a
     * proposal; confirming calls it once at the remote MCP server (server/plugins/declarative-tools.ts).
     */
    kind: z.literal("connector_call"),
    provider: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
    tool: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
    arguments: z.record(z.string(), z.unknown()),
    /** The connector's name, for the proposal line. */
    connector: z.string().max(80).optional(),
  }),
]);
export type AgentAction = z.infer<typeof AgentActionSchema>;

/**
 * Risk class of a change (packages/plugins/src/risk.ts): a change of the vault is `write`; a task
 * with a due date sets a deadline and is therefore always a proposal, whatever the autonomy.
 */
export function actionRisk(a: AgentAction): RiskClass {
  // file_tidy is `write` too, but never runs without the user's OK (alwaysProposed).

  if (a.kind === "connector_call") return "external";
  return a.kind === "task_create" && a.due_date ? stricter("write", "deadline") : "write";
}

/** Changes that are proposed whatever the autonomy: the user's own files on the PC, anything outside. */
export const alwaysProposed = (a: AgentAction): boolean => a.kind === "file_tidy" || a.kind === "connector_call";

/** What the client needs to take a change back. */
export const AgentUndoSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("note_create"), item_id: z.uuid() }),
  z.object({
    kind: z.literal("note_edit"),
    item_id: z.uuid(),
    previous_md: z.string().max(2_000_000).optional(),
    previous_title: z.string().max(300).optional(),
    /** Metadata before the change (a topic update also links the waiting entries). */
    previous_metadata: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({ kind: z.literal("task_create"), task_id: z.uuid() }),
  z.object({ kind: z.literal("file_tidy"), file_id: z.uuid() }),
  z.object({
    /** The twin pages as they were before an update (the week's hints stay). */
    kind: z.literal("twin_update"),
    pages: z
      .array(z.object({ item_id: z.uuid(), previous_md: z.string().max(2_000_000), previous_metadata: z.record(z.string(), z.unknown()) }))
      .max(8),
  }),
]);
export type AgentUndo = z.infer<typeof AgentUndoSchema>;

export interface AgentActionResult {
  ok: boolean;
  /** One line for the UI: "Notiz „Briefing“ angelegt". */
  label: string;
  item_id?: string;
  error?: string;
  undo?: AgentUndo;
}

/** `data-step`: one visible step of the agent's work. */
export interface StepData {
  kind: "search" | "read" | "write";
  label: string;
  /** search: number of hits. */
  count?: number;
}
/** `data-proposal`: the changes waiting for the user's confirmation (autonomy "ask"). */
export interface ProposalData {
  actions: AgentAction[];
  /** One line per action, in the user's language. */
  labels: string[];
}
/** `data-done`: changes the agent already made (autonomy "self"). */
export interface DoneData {
  results: AgentActionResult[];
}

/** One line describing an action, in the user's language. */
export function actionLabel(a: AgentAction): string {
  if (a.kind === "note_create") return t("Create note “{title}”", { title: a.title });
  if (a.kind === "task_create") return t("Create task “{title}”", { title: a.title });
  if (a.kind === "dossier_update") return t("Update dossier “{title}”", { title: a.item_title ?? t("Entry") });
  if (a.kind === "topic_update") return t("Update topic “{title}”", { title: a.item_title ?? t("Entry") });
  if (a.kind === "file_tidy") {
    const name = a.to.split("/").pop() ?? a.to;
    return a.action === "rename"
      ? t("Rename file “{from}” to “{to}”", { from: a.file_name, to: name })
      : t("Move file “{from}” to {folder}", { from: a.file_name, folder: a.to.split("/").slice(0, -1).join("/") || "/" });
  }
  if (a.kind === "twin_update") return t("Update the digital twin");
  if (a.kind === "connector_call") return t("Run “{tool}” at {connector}", { tool: a.tool, connector: a.connector ?? a.provider });
  const what = [
    a.replacements?.length ? t("replace text") : null,
    a.append_markdown?.trim() ? t("add text") : null,
    a.new_title?.trim() ? t("rename") : null,
  ].filter(Boolean);
  return t("Change “{title}”", { title: a.item_title ?? t("Entry") }) + (what.length ? ` (${what.join(", ")})` : "");
}

/**
 * The numbered sources of one answer. The first retrieval pass fills it; every `vault_search` adds
 * to it, so numbers stay stable while the model works and the answer can cite any of them.
 */
export class SourceRegistry {
  private readonly byKey = new Map<string, Citation>();
  constructor(
    initial: readonly Citation[] = [],
    private readonly snippetChars = 2_500,
  ) {
    for (const c of initial) this.byKey.set(`${c.item_id}|${c.page_or_timestamp ?? ""}`, c);
  }
  /** Adds sources; returns the citation of each (existing numbers are kept). */
  add(sources: readonly ContextSource[]): Citation[] {
    const out: Citation[] = [];
    for (const s of sources) {
      const key = `${s.item_id}|${s.page_or_timestamp ?? ""}`;
      let c = this.byKey.get(key);
      if (!c) {
        c = {
          n: this.byKey.size + 1,
          item_id: s.item_id,
          title: s.title,
          type: s.type,
          page_or_timestamp: s.page_or_timestamp,
          folder_path: s.folder_path,
          source_url: s.source_url,
          snippet: s.text.slice(0, this.snippetChars),
        };
        this.byKey.set(key, c);
      }
      if (!out.includes(c)) out.push(c);
    }
    return out;
  }
  get(n: number): Citation | undefined {
    for (const c of this.byKey.values()) if (c.n === n) return c;
    return undefined;
  }
  list(): Citation[] {
    return [...this.byKey.values()];
  }
}

/** Carries out one confirmed action. Never throws: a failure is reported in the result. */
export async function executeAction(
  ctx: NoteCtx,
  action: AgentAction,
  /** Called with the saved edit of a note_edit, so an open note can show it. */
  onEdit?: (edit: EditData) => void,
): Promise<AgentActionResult> {
  try {
    if (action.kind === "connector_call") {
      const text = await callDeclaredTool(ctx, action.provider, action.tool, action.arguments, "confirmed");
      return { ok: true, label: t("“{tool}” ran at {connector}: {result}", { tool: action.tool, connector: action.connector ?? action.provider, result: text.slice(0, 200) }) };
    }
    if (action.kind === "file_tidy") {
      const res = await confirmTidy(ctx, action, new Date());
      if (!res.ok) return { ok: false, label: actionLabel(action), error: res.error };
      return {
        ok: true,
        label: t("“{name}”: Kortex renames it on your PC with the next sync pass", { name: action.file_name }),
        undo: { kind: "file_tidy", file_id: action.file_id },
      };
    }
    if (action.kind === "note_create") {
      const { id } = await createNoteFor(ctx, {
        title: action.title,
        contentMd: action.markdown,
        ...(action.folder_path ? { folderPath: action.folder_path } : {}),
      });
      return {
        ok: true,
        label: t("Note “{title}” created", { title: action.title }),
        item_id: id,
        undo: { kind: "note_create", item_id: id },
      };
    }
    if (action.kind === "task_create") {
      const res = await insertTaskOnce(ctx.client, ctx.userId, {
        user_id: ctx.userId,
        title: action.title,
        description: action.description ?? null,
        status: "open",
        due_date: action.due_date ?? null,
        source_item_id: action.source_item_id ?? null,
      });
      // An open task with the same title already exists: nothing new, so nothing to undo.
      if (res.duplicate) return { ok: true, label: t("Task “{title}” already exists", { title: action.title }) };
      return {
        ok: true,
        label: t("Task “{title}” created", { title: action.title }),
        undo: { kind: "task_create", task_id: res.id },
      };
    }
    if (action.kind === "dossier_update") {
      const item = await getItem(ctx.client, ctx.userId, action.item_id, ["id", "title", "type", "content_md"] as const);
      if (!item) return { ok: false, label: actionLabel(action), error: t("Entry not found") };
      if (!isDossierType(item.type))
        return { ok: false, label: actionLabel(action), item_id: item.id, error: t("Only persons, companies and projects have a dossier") };
      const previous = item.content_md ?? "";
      const next = updateDossier(previous, { state: action.state, open: action.open_points }, getLocale());
      if (next === previous) return { ok: false, label: actionLabel(action), item_id: item.id, error: t("No change given") };
      await updateNoteFor(ctx, item.id, { contentMd: next });
      onEdit?.({ item_id: item.id, title: item.title, content_md: next, replacements: [] });
      return {
        ok: true,
        label: t("Dossier “{title}” updated", { title: item.title }),
        item_id: item.id,
        undo: { kind: "note_edit", item_id: item.id, previous_md: previous },
      };
    }
    if (action.kind === "topic_update") {
      const item = await getItem(ctx.client, ctx.userId, action.item_id, ["id", "title", "type", "content_md", "metadata"] as const);
      if (!item) return { ok: false, label: actionLabel(action), error: t("Entry not found") };
      if (item.type !== TOPIC_TYPE) return { ok: false, label: actionLabel(action), item_id: item.id, error: t("Only topics have a topic page") };
      const previous = item.content_md ?? "";
      const { kind: _k, item_id: _i, item_title: _t, ...update } = action;
      void _k;
      void _i;
      void _t;
      const next = writeTopic(previous, update, getLocale());
      if (next === previous) return { ok: false, label: actionLabel(action), item_id: item.id, error: t("No change given") };
      const meta = (item.metadata && typeof item.metadata === "object" && !Array.isArray(item.metadata) ? item.metadata : {}) as Record<string, unknown>;
      await updateNoteFor(ctx, item.id, { contentMd: next });
      await updateItem(ctx.client, ctx.userId, item.id, {
        metadata: withTopicState(meta, foldPending(topicState(meta), localDay(new Date().toISOString()))) as unknown as Json,
      });
      onEdit?.({ item_id: item.id, title: item.title, content_md: next, replacements: [] });
      return {
        ok: true,
        label: t("Topic “{title}” updated", { title: item.title }),
        item_id: item.id,
        undo: { kind: "note_edit", item_id: item.id, previous_md: previous, previous_metadata: meta },
      };
    }
    if (action.kind === "twin_update") {
      // Checked here too, not only when the tool is offered: a queued or replayed action never writes while the twin is off.
      if (!(await twinOn(ctx))) return { ok: false, label: actionLabel(action), error: t("The digital twin is switched off.") };
      const res = await applyTwinUpdate(ctx, { ...(action.pages ? { pages: action.pages } : {}), ...(action.hints ? { hints: action.hints } : {}) });
      if (!res.pages && !res.hints) return { ok: false, label: actionLabel(action), error: t("No change given") };
      return {
        ok: true,
        label: t("Digital twin updated: {n} statements, {h} hints", { n: res.statements, h: res.hints }),
        undo: { kind: "twin_update", pages: res.undo },
      };
    }
    const before = await getItem(ctx.client, ctx.userId, action.item_id, ["id", "title", "content_md"] as const);
    if (!before) return { ok: false, label: actionLabel(action), error: t("Entry not found") };
    const { result, data } = await editNoteFor(ctx, action.item_id, {
      replacements: action.replacements,
      append_markdown: action.append_markdown,
      new_title: action.new_title,
    });
    if (!result.ok || !data) return { ok: false, label: actionLabel(action), item_id: action.item_id, error: result.error };
    onEdit?.(data);
    return {
      ok: true,
      label: t("“{title}” changed", { title: data.title }),
      item_id: action.item_id,
      undo: {
        kind: "note_edit",
        item_id: action.item_id,
        ...(data.content_md !== undefined ? { previous_md: before.content_md ?? "" } : {}),
        ...(data.previous_title ? { previous_title: data.previous_title } : {}),
      },
    };
  } catch (err) {
    return { ok: false, label: actionLabel(action), error: err instanceof Error ? err.message : String(err) };
  }
}

/** Takes one change back. A created note is archived (never deleted), a created task removed. */
export async function undoAction(ctx: NoteCtx, undo: AgentUndo): Promise<{ ok: boolean; error?: string }> {
  try {
    if (undo.kind === "note_create") {
      const item = await getItem(ctx.client, ctx.userId, undo.item_id, ["id"] as const);
      if (!item) return { ok: false, error: t("Entry not found") };
      await updateItem(ctx.client, ctx.userId, undo.item_id, { status: "archived" });
      return { ok: true };
    }
    if (undo.kind === "task_create") {
      const { error } = await ctx.client.from("action_items").delete().eq("user_id", ctx.userId).eq("id", undo.task_id);
      if (error) return { ok: false, error: error.message };
      return { ok: true };
    }
    if (undo.kind === "file_tidy") return await undoTidy(ctx, undo.file_id, new Date());
    if (undo.kind === "twin_update") {
      if (!(await twinOn(ctx))) return { ok: false, error: t("The digital twin is switched off.") };
      await restoreTwinPages(ctx, undo.pages);
      return { ok: true };
    }
    await updateNoteFor(ctx, undo.item_id, {
      ...(undo.previous_md !== undefined ? { contentMd: undo.previous_md } : {}),
      ...(undo.previous_title ? { title: undo.previous_title } : {}),
    });
    if (undo.previous_metadata) await updateItem(ctx.client, ctx.userId, undo.item_id, { metadata: undo.previous_metadata as unknown as Json });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const SKILL_PROMPTS: Record<(typeof CORE_SKILLS)[number], { en: string; de: string }> = {
  briefing: {
    en: "Skill briefing: prepare the user for a conversation. Find the person, company or project in the vault, read the dossier and the latest meetings, then write a short briefing: where things stand, open points, decisions made, what to ask. Offer to save it as a note in 20_Meetings.",
    de: "Fähigkeit Briefing: Bereite den Nutzer auf ein Gespräch vor. Finde Person, Firma oder Projekt im Vault, lies die Akte und die letzten Meetings und schreibe ein kurzes Briefing: Stand der Dinge, offene Punkte, getroffene Entscheidungen, was zu fragen ist. Biete an, es als Notiz in 20_Meetings zu speichern.",
  },
  research: {
    en: "Skill research: search the vault from several angles (at least three different searches), compare what you find and write a short report with the key findings and what is still unknown. Offer to save the report as a note.",
    de: "Fähigkeit Recherche: Durchsuche den Vault aus mehreren Blickwinkeln (mindestens drei verschiedene Suchen), vergleiche die Funde und schreibe einen kurzen Bericht mit den wichtigsten Erkenntnissen und dem, was noch offen ist. Biete an, den Bericht als Notiz zu speichern.",
  },
  tidy: {
    en: "Skill tidy up: look at the newest entries in 00_Inbox, say for each where it belongs and which ones look like duplicates. Propose the changes; do not move anything yourself.",
    de: "Fähigkeit Aufräumen: Sieh dir die neuesten Einträge in 00_Inbox an, sag zu jedem, wohin er gehört und welche nach Duplikaten aussehen. Schlage die Änderungen vor; verschiebe nichts selbst.",
  },
  draft: {
    en: "Skill draft: write the mail or text the user asks for, in the user's own tone, using what the vault knows about the recipient and the matter. Show the draft in the answer and offer to save it as a note.",
    de: "Fähigkeit Entwurf: Schreibe die Mail oder den Text, den der Nutzer verlangt, in seinem eigenen Ton, mit dem Wissen des Vaults über Empfänger und Sache. Zeige den Entwurf in der Antwort und biete an, ihn als Notiz zu speichern.",
  },
  week: {
    en: "Skill weekly review: read this week's daily notes and new entries, name the themes, what went well, what cost energy and the open loops. Offer to save the review as a note in 90_Digests and to create tasks for the open loops.",
    de: "Fähigkeit Wochenrückblick: Lies die Tagesnotizen und neuen Einträge dieser Woche, benenne die Themen, was gut lief, was Energie gekostet hat und die offenen Schleifen. Biete an, den Rückblick als Notiz in 90_Digests zu speichern und Aufgaben für die offenen Schleifen anzulegen.",
  },
};

/**
 * The instructions of a skill: the core's, those of an enabled plugin, or those of an enabled
 * declarative plugin of the user (`declared`; null when off or unknown).
 */
export function skillInstructions(skill: string | undefined, pluginOn: (id: string) => boolean, declared: DeclarativeStore = {}): { en: string; de: string } | null {
  if (!skill) return null;
  if (Object.hasOwn(SKILL_PROMPTS, skill)) return SKILL_PROMPTS[skill as (typeof CORE_SKILLS)[number]];
  if (isDeclaredSkillId(skill)) return declaredSkillInstructions(declared, skill);
  const found = pluginSkills().find((s) => s.skill.id === skill);
  return found && pluginOn(found.plugin) ? found.skill.instructions : null;
}

/**
 * The agent part of the system prompt (appended to the copilot prompt). `writeTools` are the write
 * tools the model gets (a plugin that is off brings none); `pluginOn` decides plugin skills.
 */
export function agentPrompt(
  autonomy: AgentAutonomy,
  skill: AgentSkill | undefined,
  noteOpen: boolean,
  opts: { writeTools?: readonly string[]; pluginOn?: (id: string) => boolean; declared?: DeclarativeStore } = {},
): string {
  const list = (opts.writeTools ?? ["note_create", "note_edit", "dossier_update", "topic_update", "twin_update", "task_create"]).join(", ");
  const writes = byLocale({
    en: {
      read: "You cannot change anything (read only). If a change would help, say what you would do.",
      ask: `Changes (${list}) are only proposed: the user sees them as a list and confirms them. Call the tools for everything you suggest, then tell the user briefly what is waiting for confirmation. Never claim something was saved.`,
      self: `Changes (${list}) are carried out at once and can be undone by the user. Make only the changes the request needs and report each one briefly. A task with a due date is only proposed and waits for the user's confirmation.`,
    },
    de: {
      read: "Du kannst nichts ändern (nur lesen). Wenn eine Änderung helfen würde, sag, was du tun würdest.",
      ask: `Änderungen (${list}) werden nur vorgeschlagen: Der Nutzer sieht sie als Liste und bestätigt sie. Rufe die Werkzeuge für alles auf, was du vorschlägst, und sag dem Nutzer dann kurz, was auf Bestätigung wartet. Behaupte nie, etwas sei gespeichert.`,
      self: `Änderungen (${list}) werden sofort ausgeführt und sind für den Nutzer rückgängig zu machen. Mach nur die Änderungen, die der Auftrag braucht, und berichte jede kurz. Eine Aufgabe mit Fälligkeitsdatum wird nur vorgeschlagen und wartet auf die Bestätigung des Nutzers.`,
    },
  })[autonomy];
  const instructions = skillInstructions(skill, opts.pluginOn ?? (() => true), opts.declared);
  const skillLine = instructions ? `\n${byLocale(instructions)}` : "";
  return byLocale({
    en: `
You work as an agent, in steps:
- The sources above are only a first pass. Use vault_search whenever something is missing, with different wording and narrower questions, until you can really answer. New hits get new numbers [n] you can cite.
- Use note_read to read an entry in full before you rely on details or change it${noteOpen ? " (omit source for the open note)" : ""}.
- Do the work instead of describing it: if the user asks for a briefing, a draft or a summary, write it.
- ${writes}${skillLine}
`,
    de: `
Du arbeitest als Agent, in Schritten:
- Die Quellen oben sind nur ein erster Durchgang. Nutze vault_search, sobald etwas fehlt, mit anderen Formulierungen und engeren Fragen, bis du wirklich antworten kannst. Neue Treffer bekommen neue Nummern [n], die du zitieren kannst.
- Lies einen Eintrag mit note_read ganz, bevor du dich auf Details verlässt oder ihn änderst${noteOpen ? " (source weglassen für die geöffnete Notiz)" : ""}.
- Erledige die Arbeit, statt sie zu beschreiben: Wenn der Nutzer ein Briefing, einen Entwurf oder eine Zusammenfassung will, schreib es.
- ${writes}${skillLine}
`,
  });
}

/** POST /api/chat/agent: confirm proposed actions or take changes back. */
export const AgentRequestSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("execute"), actions: z.array(AgentActionSchema).min(1).max(20) }),
  z.object({ op: z.literal("undo"), undo: z.array(AgentUndoSchema).min(1).max(20) }),
]);
export type AgentRequest = z.infer<typeof AgentRequestSchema>;
export type AgentResponse =
  | { ok: true; op: "execute"; results: AgentActionResult[]; edits: EditData[] }
  | { ok: true; op: "undo"; results: { ok: boolean; error?: string }[] };
