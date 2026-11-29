import { randomUUID } from "node:crypto";
import { getLocale } from "@kortex/i18n";
import { contentHash, isSensitive, type Json, type KortexClient } from "@kortex/db";
import {
  DECISION_SECTIONS,
  DECISION_TYPE,
  TOPIC_TYPE,
  TWIN_FOLDER,
  TWIN_PAGE_KEYS,
  TWIN_PAGE_PURPOSE,
  TWIN_PAGE_TITLES,
  TWIN_PLUGIN,
  TWIN_STATEMENT_PAGES,
  TWIN_TAG,
  isoWeekKey,
  mergeHints,
  mergeStatements,
  pageOwnNotes,
  pageStatements,
  parseFeedback,
  parseHintsWeek,
  readExclusions,
  readSections,
  suppressedKinds,
  twinPageMarkdown,
  twinPageState,
  voteHint,
  withTwinPageState,
  writeHintsSection,
  type TwinConfidence,
  type TwinHint,
  type TwinHintKind,
  type TwinHintsWeek,
  type TwinPageKey,
  type TwinSource,
  type TwinStatementPage,
  type TwinVote,
} from "@kortex/plugins";
import { feature, t } from "@/i18n";
import { timeZone as configTimeZone } from "@/lib/supabase/config";
import { localDay } from "@/lib/reminders";
import { buildImpulseInput } from "../insights/impulses";
import { computeLife } from "../life/compute";
import { loadLifeSource } from "../life/source";
import { readInsights, writeInsight, type InsightKind } from "../life/state";
import { ensureFolderPath, insertItem } from "../repo";
import { sensitiveSets } from "../sensitive";
import { pluginsFor } from "./state";

/*
 * Digital twin on the server (plugin "twin", packages/plugins/src/bundled/twin.ts):
 *   - the five pages under 40_AI_Memories/Twin (created on first use, found by metadata.twin.page);
 *   - `twinContext`: the compact picture the agent reads (tool twin_context). It is what the
 *     Insights impulses were built from (buildImpulseInput) plus decisions with their reviews,
 *     topics and, with the goals connector on, the goals. Sensitive entries never get in;
 *   - `applyTwinUpdate`: the agent's result (tool twin_update) merged into the pages (the user's
 *     lines, deletions and exclusions win) and at most three hints a week;
 *   - the week's hints and their votes (kortex.user_insights kinds twin_hints / twin_feedback, no
 *     table of their own). No push: phone notifications stay for deadlines and warranties.
 */

type Ctx = { client: KortexClient; userId: string };

export const TWIN_HINTS_KIND = "twin_hints" as const;
export const TWIN_FEEDBACK_KIND = "twin_feedback" as const;

export interface TwinPageRow {
  id: string;
  key: TwinPageKey;
  title: string;
  content_md: string;
  metadata: Record<string, unknown>;
  /** The row's version for the optimistic write (null for a page created in this call). */
  updated_at: string | null;
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const locale = (): "en" | "de" => (getLocale() === "de" ? "de" : "en");

/** ISO week of the user's day ("2026-W48"). */
export const twinWeek = (now: Date, timeZone = configTimeZone()): string => isoWeekKey(localDay(now.toISOString(), timeZone));

/** The twin pages that exist (by metadata.twin.page, in the twin folder). */
export async function loadTwinPages(c: Ctx): Promise<TwinPageRow[]> {
  const { data, error } = await c.client
    .from("knowledge_items")
    .select("id,title,content_md,metadata,updated_at")
    .eq("user_id", c.userId)
    .eq("folder_path", TWIN_FOLDER)
    .neq("status", "archived")
    .limit(50);
  if (error) throw new Error(`twin pages: ${error.message}`);
  const out: TwinPageRow[] = [];
  for (const r of (data ?? []) as PageDbRow[]) {
    const row = toPageRow(r);
    if (row && !out.some((p) => p.key === row.key)) out.push(row);
  }
  return out;
}

type PageDbRow = { id: string; title: string; content_md: string | null; metadata: unknown; updated_at: string | null };
const toPageRow = (r: PageDbRow): TwinPageRow | null => {
  const s = twinPageState(r.metadata);
  return s ? { id: r.id, key: s.page, title: r.title, content_md: r.content_md ?? "", metadata: rec(r.metadata), updated_at: r.updated_at ?? null } : null;
};

/** One page as it is now (for a re-merge after a concurrent change), or null. */
async function reloadTwinPage(c: Ctx, id: string): Promise<TwinPageRow | null> {
  const { data, error } = await c.client
    .from("knowledge_items")
    .select("id,title,content_md,metadata,updated_at")
    .eq("user_id", c.userId)
    .eq("id", id)
    .neq("status", "archived")
    .maybeSingle();
  if (error) throw new Error(`twin page: ${error.message}`);
  return data ? toPageRow(data as PageDbRow) : null;
}

/**
 * Writes body and metadata of a twin page in one update. With `expected` (the updated_at read
 * before) only when nobody changed the page meanwhile: false = changed, re-read and merge again.
 */
async function writeTwinPage(c: Ctx, id: string, md: string, metadata: Record<string, unknown>, expected: string | null): Promise<boolean> {
  let q = c.client
    .from("knowledge_items")
    .update({ content_md: md, content_hash: await contentHash(md), metadata: metadata as unknown as Json })
    .eq("user_id", c.userId)
    .eq("id", id);
  if (expected) q = q.eq("updated_at", expected);
  const { data, error } = await q.select("id");
  if (error) throw new Error(`twin page: ${error.message}`);
  return (data ?? []).length > 0;
}

/** Puts pages back as they were (undo of a twin update), body and metadata in one update each. */
export async function restoreTwinPages(c: Ctx, pages: readonly TwinUndoPage[]): Promise<void> {
  for (const p of pages) await writeTwinPage(c, p.item_id, p.previous_md, p.previous_metadata, null);
}

/** True while the twin plugin is on for this user (fails closed: unreadable state = off). */
export async function twinOn(c: Ctx, now = new Date()): Promise<boolean> {
  return (await pluginsFor(c, now)).enabled(TWIN_PLUGIN);
}

/** Creates the missing pages (normal notes, manually placed, so the organizer never moves them). */
export async function ensureTwinPages(c: Ctx): Promise<TwinPageRow[]> {
  const pages = await loadTwinPages(c);
  const missing = TWIN_PAGE_KEYS.filter((k) => !pages.some((p) => p.key === k));
  if (!missing.length) return pages;
  const loc = locale();
  const folder = await ensureFolderPath(c.client, c.userId, TWIN_FOLDER);
  const { data: taken } = await c.client.from("knowledge_items").select("slug").eq("user_id", c.userId).eq("folder_path", TWIN_FOLDER);
  const slugs = new Set(((taken ?? []) as { slug: string }[]).map((r) => r.slug.toLowerCase()));
  for (const key of missing) {
    const title = TWIN_PAGE_TITLES[key][loc];
    let slug = title.replace(/\s+/g, "-");
    for (let n = 2; slugs.has(slug.toLowerCase()); n++) slug = `${title.replace(/\s+/g, "-")}-${n}`;
    slugs.add(slug.toLowerCase());
    const row: TwinPageRow = { id: randomUUID(), key, title, content_md: twinPageMarkdown(key, loc), metadata: withTwinPageState({}, { page: key, written: [], rejected: [] }), updated_at: null };
    await insertItem(c.client, {
      id: row.id,
      user_id: c.userId,
      type: "note",
      source_platform: "kortex",
      slug,
      title,
      icon: key === "exclusions" ? "ban" : "user-round-search",
      summary: null,
      content_md: row.content_md,
      folder_path: folder.folder_path,
      folder_id: folder.id,
      is_manual_placement: true,
      tags: [TWIN_TAG],
      status: "processed",
      metadata: row.metadata as unknown as Json,
    });
    pages.push(row);
  }
  return pages;
}

// --- hints ------------------------------------------------------------------------------------------

async function readRow(c: Ctx, kind: InsightKind, key: string): Promise<Record<string, unknown> | null> {
  const rows = await readInsights(c.client, c.userId, kind).catch(() => []);
  return rows.find((r) => r.key === key)?.payload ?? null;
}

export async function loadHintsWeek(c: Ctx, week: string): Promise<TwinHintsWeek> {
  return parseHintsWeek(await readRow(c, TWIN_HINTS_KIND, week), week);
}

/** A database without kortex.user_insights (its migration not applied yet). */
export const missingInsightsTable = (e: unknown): boolean => {
  const m = String(e instanceof Error ? e.message : e);
  return /user_insights/i.test(m) && /does not exist|could not find|schema cache|PGRST205|42P01/i.test(m);
};

/** Stores derived twin state; a missing table becomes a message the user can act on. */
async function saveInsight(c: Ctx, kind: InsightKind, key: string, payload: unknown): Promise<void> {
  try {
    await writeInsight(c.client, c.userId, { kind, key, payload: payload as Json });
  } catch (e) {
    if (missingInsightsTable(e)) throw new Error(t("Hints cannot be saved yet: the database needs its latest update."));
    throw e;
  }
}

async function saveHintsWeek(c: Ctx, w: TwinHintsWeek): Promise<void> {
  await saveInsight(c, TWIN_HINTS_KIND, w.week, w);
}

/** True while the goals connector is on and connected (the "goals vs. activity" hints need it). Read-only. */
async function goalsOn(c: Ctx): Promise<boolean> {
  if (!feature("griply")) return false;
  const { griplyOn } = await import("../griply/io");
  if (!(await griplyOn(c))) return false;
  const { data, error } = await c.client.from("external_connections").select("status").eq("user_id", c.userId).eq("provider", "griply").maybeSingle();
  return !error && (data as { status?: string } | null)?.status === "connected";
}

/** Home ("Today"): this week's hints while the twin is on; nothing (and no query) while it is off. */
export async function twinHintsFor(c: Ctx, now = new Date()): Promise<{ on: boolean; week: string; hints: TwinHint[] }> {
  const week = twinWeek(now);
  if (!(await pluginsFor(c, now)).enabled(TWIN_PLUGIN)) return { on: false, week, hints: [] };
  return { on: true, week, hints: (await loadHintsWeek(c, week)).hints };
}

/** "Helpful / not helpful" on a hint (null takes the vote back). The counts per kind steer the next update. */
export async function rateTwinHint(c: Ctx, week: string, hintId: string, vote: TwinVote | null): Promise<TwinHint[]> {
  const w = await loadHintsWeek(c, week);
  const fb = parseFeedback(await readRow(c, TWIN_FEEDBACK_KIND, ""));
  const next = voteHint(w, fb, hintId, vote);
  if (!next) throw new Error(t("Hint not found"));
  await saveHintsWeek(c, next.week);
  await saveInsight(c, TWIN_FEEDBACK_KIND, "", next.feedback);
  return next.week.hints;
}

// --- context for the agent ----------------------------------------------------------------------------

/** Text of a decision's review ("How did it turn out?" answered by the user), or "". */
const reviewOf = (md: string): string => (readSections(DECISION_SECTIONS, md).body.review ?? "").replace(/^>.*$/gm, "").trim();

/** The compact picture the agent reads before it writes the twin (tool twin_context). */
export async function twinContext(c: Ctx, now = new Date()): Promise<Record<string, unknown>> {
  const tz = configTimeZone();
  const [src, sets, pages] = await Promise.all([loadLifeSource(c.client, c.userId, { now, timeZone: tz }), sensitiveSets(c), ensureTwinPages(c)]);
  const visible = src.items.filter((i) => i.folder !== TWIN_FOLDER && !isSensitive({ folder_path: i.folder, tags: i.tags }, sets));
  const input = buildImpulseInput({ ...src, items: visible }, computeLife({ ...src, items: visible }));

  const { data: decided } = await c.client
    .from("knowledge_items")
    .select("id,title,content_md,metadata,folder_path,tags")
    .eq("user_id", c.userId)
    .eq("type", DECISION_TYPE)
    .neq("status", "archived")
    .order("updated_at", { ascending: false })
    .limit(20);
  const decisions = ((decided ?? []) as { id: string; title: string; content_md: string | null; metadata: unknown; folder_path: string | null; tags: string[] | null }[])
    .filter((d) => !isSensitive(d, sets))
    .map((d) => {
      const m = rec(d.metadata);
      return { id: d.id, title: d.title, expectation: typeof m.expectation === "string" ? m.expectation.slice(0, 300) : null, confidence: m.confidence ?? null, decided_at: m.decided_at ?? null, review: reviewOf(d.content_md ?? "").slice(0, 600) || null };
    });

  const { data: topicRows } = await c.client
    .from("knowledge_items")
    .select("id,title,folder_path,tags")
    .eq("user_id", c.userId)
    .eq("type", TOPIC_TYPE)
    .neq("status", "archived")
    .order("updated_at", { ascending: false })
    .limit(30);
  const topics = ((topicRows ?? []) as { id: string; title: string; folder_path: string | null; tags: string[] | null }[]).filter((r) => !isSensitive(r, sets)).map((r) => ({ id: r.id, title: r.title }));

  let goals: { area: string; goal: string; progress?: number; deadline?: string }[] | null = null;
  if (await goalsOn(c).catch(() => false)) {
    try {
      const { griplyIo } = await import("../griply/io");
      const { griplyOverview } = await import("../griply/service");
      const o = await griplyOverview(griplyIo(), c.userId);
      goals = o.areas.flatMap((a) => a.goals.map((g) => ({ area: a.name, goal: g.name, ...(g.progress !== undefined ? { progress: g.progress } : {}), ...(g.deadline ? { deadline: g.deadline } : {}) }))).slice(0, 25);
    } catch {
      goals = null;
    }
  }

  const exclusions = readExclusions(pages.find((p) => p.key === "exclusions")?.content_md ?? "");
  const week = await loadHintsWeek(c, twinWeek(now, tz));
  const fb = parseFeedback(await readRow(c, TWIN_FEEDBACK_KIND, ""));
  return {
    today: src.today,
    entries: input.items,
    open_tasks: input.tasks,
    top_tags: input.topTags,
    life_areas: input.areas,
    energy: input.energy,
    topics,
    decisions,
    goals,
    pages: Object.fromEntries(
      TWIN_STATEMENT_PAGES.map((k) => {
        const p = pages.find((x) => x.key === k);
        return [k, { holds: TWIN_PAGE_PURPOSE[k][locale()], statements: p ? pageStatements(p.content_md) : [], user_notes: p ? pageOwnNotes(p.content_md).slice(0, 1500) : "" }];
      }),
    ),
    exclusions,
    hints: {
      this_week: week.hints.map((h) => ({ kind: h.kind, text: h.text })),
      room_left: Math.max(0, 3 - week.hints.length),
      kinds_not_wanted: suppressedKinds(fb),
      goal_gap_allowed: goals !== null,
    },
  };
}

// --- the agent's update ---------------------------------------------------------------------------

export interface TwinStatementInput {
  text: string;
  sources: readonly string[];
  confidence: TwinConfidence;
}
export interface TwinUpdateInput {
  pages?: Partial<Record<TwinStatementPage, readonly TwinStatementInput[]>>;
  hints?: readonly { kind: TwinHintKind; text: string; sources: readonly string[] }[];
}
export interface TwinUndoPage {
  item_id: string;
  previous_md: string;
  previous_metadata: Record<string, unknown>;
}
export interface TwinUpdateResult {
  pages: number;
  statements: number;
  hints: number;
  undo: TwinUndoPage[];
}

/** Titles of the given entry ids that may serve as sources (the user's, not archived, not sensitive, not a twin page). */
async function sourceTitles(c: Ctx, ids: readonly string[]): Promise<Map<string, string>> {
  const uuids = [...new Set(ids)].filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 200);
  if (!uuids.length) return new Map();
  const { data, error } = await c.client.from("knowledge_items").select("id,title,folder_path,tags,status").eq("user_id", c.userId).in("id", uuids);
  if (error) throw new Error(`twin sources: ${error.message}`);
  const sets = await sensitiveSets(c);
  return new Map(
    ((data ?? []) as { id: string; title: string; folder_path: string | null; tags: string[] | null; status: string }[])
      .filter((r) => r.status !== "archived" && r.folder_path !== TWIN_FOLDER && !isSensitive(r, sets))
      .map((r) => [r.id, r.title]),
  );
}

/** Writes the agent's statements and hints. Returns what is needed to undo the page changes. */
export async function applyTwinUpdate(c: Ctx, input: TwinUpdateInput, now = new Date()): Promise<TwinUpdateResult> {
  const loc = locale();
  const tz = configTimeZone();
  const today = localDay(now.toISOString(), tz);
  const pages = await ensureTwinPages(c);
  const allIds = [...Object.values(input.pages ?? {}).flatMap((list) => (list ?? []).flatMap((s) => s.sources)), ...(input.hints ?? []).flatMap((h) => h.sources)];
  const titles = await sourceTitles(c, allIds);
  const sourcesOf = (ids: readonly string[]): TwinSource[] => [...new Set(ids)].flatMap((id) => (titles.has(id) ? [{ id, title: titles.get(id)! }] : [])).slice(0, 4);
  const exclusions = readExclusions(pages.find((p) => p.key === "exclusions")?.content_md ?? "");
  const undo: TwinUndoPage[] = [];
  const result: TwinUpdateResult = { pages: 0, statements: 0, hints: 0, undo };

  let hintsWeek: TwinHintsWeek | null = null;
  if (input.hints?.length) {
    const week = twinWeek(now, tz);
    const before = await loadHintsWeek(c, week);
    const fb = parseFeedback(await readRow(c, TWIN_FEEDBACK_KIND, ""));
    const goals = await goalsOn(c).catch(() => false);
    const next = mergeHints(before, input.hints.map((h) => ({ kind: h.kind, text: h.text, sources: sourcesOf(h.sources) })), { goals, suppressed: suppressedKinds(fb), exclusions }, now.toISOString());
    result.hints = next.hints.length - before.hints.length;
    if (result.hints > 0) {
      await saveHintsWeek(c, next);
      hintsWeek = next;
    }
  }

  /** The page after this update: statements merged (the user's lines win), the profile with the week's hints. */
  const build = (page: TwinPageRow): { md: string; metadata: Record<string, unknown>; written: number } => {
    let md = page.content_md;
    let metadata = page.metadata;
    let written = 0;
    const list = (TWIN_STATEMENT_PAGES as readonly string[]).includes(page.key) ? input.pages?.[page.key as TwinStatementPage] : undefined;
    if (list) {
      const state = twinPageState(page.metadata) ?? { page: page.key, written: [], rejected: [] };
      const merged = mergeStatements(md, state, list.map((s) => ({ text: s.text, sources: sourcesOf(s.sources), confidence: s.confidence })), exclusions, loc, today);
      md = merged.md;
      metadata = withTwinPageState(page.metadata, merged.state);
      written = merged.written;
    }
    if (hintsWeek && page.key === "profile") md = writeHintsSection(md, hintsWeek, loc);
    return { md, metadata, written };
  };

  for (const first of pages) {
    // Optimistic: write only over the version read. On a concurrent change (the user editing the
    // page meanwhile) read it again and merge again, so their edit is never overwritten.
    let page: TwinPageRow | null = first;
    for (let attempt = 0; page && attempt < 3; attempt++) {
      const next = build(page);
      if (next.md === page.content_md && JSON.stringify(next.metadata) === JSON.stringify(page.metadata)) break;
      if (await writeTwinPage(c, page.id, next.md, next.metadata, page.updated_at)) {
        undo.push({ item_id: page.id, previous_md: page.content_md, previous_metadata: page.metadata });
        result.statements += next.written;
        result.pages++;
        break;
      }
      page = await reloadTwinPage(c, page.id);
    }
  }
  return result;
}
