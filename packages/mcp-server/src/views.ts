import {
  TOPIC_TYPE,
  TWIN_FOLDER,
  TWIN_PLUGIN,
  inTwinFolder,
  isoWeekKey,
  parseHintsWeek,
  parsePluginsState,
  renderTodayMd,
  renderTopicsMd,
  renderTwinMd,
  resolveAll,
  twinPageState,
  type KortexPlugin,
  type TwinHint,
  type TwinPageView,
  type ViewId,
} from "@kortex/plugins";
import type { BrainRepository } from "./repository";
import type { ScopeGuard } from "./scopes";
import { BrainError } from "./util";

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/*
 * Virtual items of brain_get_item (plan 2026-11-25, sections 6 and 7), read like agents.md so the
 * server keeps six tools. Scopes (./scopes.ts):
 *   today.md   read; this week's twin hints only with twin as well
 *   topics.md  read, and the topics plugin on
 *   twin.md    read and twin, and the twin plugin on
 * A view the token or the plugin state does not allow answers like a missing item.
 */

export const TOPICS_PLUGIN = "topics";

/** The plugins that are on (catalog order); empty when the state cannot be read. */
export async function enabledPlugins(repo: BrainRepository): Promise<KortexPlugin[]> {
  try {
    const state = parsePluginsState(repo.pluginsState ? await repo.pluginsState() : {});
    return resolveAll(state).filter((r) => r.enabled).map((r) => r.plugin);
  } catch (e) {
    console.error("[kortex-mcp] plugin state failed:", errorMessage(e));
    return [];
  }
}

/** The views this token may read with these plugins on (the agents guide lists them). */
export function availableViews(plugins: readonly KortexPlugin[]): { id: ViewId; about: string }[] {
  const on = new Set(plugins.map((p) => p.id));
  const out: { id: ViewId; about: string }[] = [
    { id: "today.md", about: "what needs attention today, as on the Home page: due tasks, reminders, inbox, recently filed (scope read)" },
  ];
  if (on.has(TOPICS_PLUGIN)) out.push({ id: "topics.md", about: "every topic page with where it stands (scope read)" });
  if (on.has(TWIN_PLUGIN)) out.push({ id: "twin.md", about: "the digital twin in short: statements with sources and confidence, the user's own notes, this week's hints; read-only (scopes read and twin)" });
  return out;
}

/** Markdown section of the agents guide naming the views. */
export function renderViewsSection(plugins: readonly KortexPlugin[]): string {
  const lines = ["## Views (read with brain_get_item)", "", "Read-only overviews built on request; they are not stored entries and cannot be saved or searched.", ""];
  for (const v of availableViews(plugins)) lines.push(`- \`${v.id}\`: ${v.about}.`);
  lines.push("");
  return lines.join("\n");
}

const INBOX_FOLDER = "00_Inbox";
const notFound = (id: string) => new BrainError(`Item ${id} not found`);
const DAY_MS = 86_400_000;

/** The configured zone of "today", the same one the web app uses (KORTEX_TIMEZONE). */
export const viewTimeZone = (): string => {
  const raw = (process.env.KORTEX_TIMEZONE ?? "").trim().replace(/^"|"$/g, "");
  if (!raw) return "Europe/Berlin";
  try {
    new Intl.DateTimeFormat("en", { timeZone: raw });
    return raw;
  } catch {
    return "UTC";
  }
};

/** YYYY-MM-DD of an instant in a zone (as the web's localDay). */
export const localDay = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

/** The last instant of the local day `day` in `timeZone` (for due reminders). */
export function endOfLocalDay(day: string, timeZone: string): string {
  const next = new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS);
  // Offset of the zone at that point: local wall time read back as UTC minus the instant.
  const wall = new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .format(next)
    .replace(" ", "T");
  const offset = Date.parse(`${wall}Z`) - next.getTime();
  return new Date(next.getTime() - offset - 1).toISOString();
}

async function weekHints(repo: BrainRepository, day: string): Promise<TwinHint[]> {
  if (!repo.insight) return [];
  const week = isoWeekKey(day);
  try {
    return parseHintsWeek(await repo.insight("twin_hints", week), week).hints;
  } catch {
    return [];
  }
}

/** Renders a view, or throws "not found" when the scopes or plugins do not allow it. */
export async function renderView(id: ViewId, repo: BrainRepository, guard: ScopeGuard, now: Date, timeZone = viewTimeZone()): Promise<string> {
  guard.need("brain_get_item", "read");
  const plugins = await enabledPlugins(repo);
  const on = new Set(plugins.map((p) => p.id));
  const list = repo.listItems?.bind(repo);
  // "Today" and the hints' ISO week in the configured zone, like the web app's twinWeek().
  const date = localDay(now, timeZone);

  if (id === "today.md") {
    const [tasks, reminders, inbox, recent] = await Promise.all([
      repo.listTasks({ includeDone: false }),
      repo.search({ query: "", embedding: null, remindDueBy: endOfLocalDay(date, timeZone), limit: 20 }),
      list ? list({ folderPath: INBOX_FOLDER, limit: 20 }) : Promise.resolve([]),
      list ? list({ since: new Date(now.getTime() - DAY_MS).toISOString(), limit: 40 }) : Promise.resolve([]),
    ]);
    const filed = recent
      .filter((i) => i.folder_path !== INBOX_FOLDER && i.type !== "daily_note" && guard.canSee(i) && !inTwinFolder(i.folder_path))
      .slice(0, 10);
    const hints = on.has(TWIN_PLUGIN) && guard.has("twin") ? await weekHints(repo, date) : [];
    return renderTodayMd({
      date,
      tasks: tasks.map((t) => ({ id: t.id, title: t.title, due: t.due_date })),
      reminders: reminders.filter((r) => r.remind_at && guard.canSeeFolder(r.folder_path)).map((r) => ({ id: r.item_id, title: r.title, remind_at: r.remind_at! })),
      inbox: inbox.filter((i) => guard.canSee(i)).map((i) => ({ id: i.id, title: i.title })),
      filed: filed.map((i) => ({ id: i.id, title: i.title, folder_path: i.folder_path })),
      hints,
    });
  }

  if (id === "topics.md") {
    if (!on.has(TOPICS_PLUGIN) || !list) throw notFound(id);
    const topics = (await list({ type: TOPIC_TYPE, limit: 100 })).filter((t) => guard.canSee(t));
    return renderTopicsMd(topics.map((t) => ({ id: t.id, title: t.title, content_md: t.content_md, metadata: t.metadata, updated_at: t.updated_at })));
  }

  // twin.md
  if (!on.has(TWIN_PLUGIN) || !guard.has("twin") || !list) throw notFound(id);
  const pages: TwinPageView[] = [];
  for (const item of await list({ folderPath: TWIN_FOLDER, limit: 20 })) {
    const key = guard.canSee(item) ? twinPageState(item.metadata)?.page : undefined;
    if (key && !pages.some((p) => p.key === key)) pages.push({ id: item.id, key, content_md: item.content_md });
  }
  return renderTwinMd(pages, await weekHints(repo, date));
}
