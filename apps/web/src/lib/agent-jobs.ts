import { REGISTERED_TYPES, typeLabel } from "@kortex/db";
import { withLocale } from "@kortex/i18n";
import { intlLocale, t, tn } from "@/i18n";

/*
 * Agent jobs ("Aufträge") and standing orders ("Daueraufträge"): the shapes the pages use and the
 * pure rules (reading a standing order from a sentence, when one is due, how jobs are grouped).
 * The work itself runs on the server (server/agent). Covered by tests.
 */

export const JOB_STATUSES = ["queued", "running", "waiting", "done", "error", "cancelled"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export type JobOrigin = "manual" | "standing" | "task" | "presort" | "event" | "plugin";
export type JobAutonomy = "read" | "ask" | "self";

export interface JobStep {
  kind: "search" | "read" | "write";
  /** May carry **entities** and [[Wiki-Links]] (see labelParts). */
  label: string;
  count?: number;
  /** When the step happened (ISO); older jobs have none. */
  at?: string;
}
/** How far a running job is (optional, newer jobs and the mock fixtures). */
export interface JobProgress {
  done: number;
  total: number;
  /** What it is doing now, e.g. "reads source 7 of 11". */
  label?: string;
}
export interface JobSource {
  n: number;
  item_id: string;
  title: string;
  type: string;
}
export interface JobActionResult {
  ok: boolean;
  label: string;
  item_id?: string;
  error?: string;
  /** What is needed to take the change back (opaque for the page). */
  undo?: unknown;
}

/** Outcome of a job, stored in kortex.agent_jobs.result. */
export interface JobResult {
  answer_md?: string;
  steps?: JobStep[];
  sources?: JobSource[];
  /** Changes waiting for confirmation (autonomy "ask"). `actions` are opaque for the page. */
  proposal?: { actions: unknown[]; labels: string[] };
  /** Changes carried out (autonomy "self", or after the confirmation). */
  done?: { results: JobActionResult[] };
  /** The carried-out changes were taken back. */
  undone?: boolean;
  /** Progress of a running job. */
  progress?: JobProgress;
}

export interface JobView {
  id: string;
  title: string;
  prompt: string;
  skill: string | null;
  autonomy: JobAutonomy;
  status: JobStatus;
  origin: JobOrigin;
  actionItemId: string | null;
  result: JobResult | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface StandingOrderView {
  id: string;
  title: string;
  prompt: string;
  cadence: "daily" | "weekly";
  hour: number;
  /** ISO weekday 1 (Monday) to 7 (Sunday), weekly only. */
  weekday: number | null;
  autonomy: JobAutonomy;
  enabled: boolean;
  lastPeriod: string | null;
  /**
   * "item": the order runs when an entry was processed ("when a receipt arrives"), not on a
   * schedule; `cadence`/`hour` are then unused. Absent or "schedule" on a scheduled order.
   */
  trigger?: "schedule" | "item";
  /** Item trigger: the entry's type (null = any type). */
  triggerType?: string | null;
  /** Item trigger: a tag, its subtags included (null = any tag). */
  triggerTag?: string | null;
}

/** Title of a job from its request: one line, at most 80 characters. */
export function jobTitle(prompt: string): string {
  const line = prompt.replace(/\s+/g, " ").trim();
  return line.length > 80 ? `${line.slice(0, 78).trimEnd()} …` : line || "–";
}

const active = (s: JobStatus) => s === "queued" || s === "running";

/** The three groups of the job list: waiting for the user, running, finished (newest first). */
export function groupJobs(jobs: readonly JobView[]): { waiting: JobView[]; running: JobView[]; finished: JobView[] } {
  const newest = (a: JobView, b: JobView) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt);
  return {
    waiting: jobs.filter((j) => j.status === "waiting").sort(newest),
    running: jobs.filter((j) => active(j.status)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    finished: jobs.filter((j) => j.status === "done" || j.status === "error").sort(newest),
  };
}

export const hasActiveJobs = (jobs: readonly JobView[]) => jobs.some((j) => active(j.status));

/** A job that has been "running" this long was cut off (server restart): it counts as failed. */
export const JOB_STALE_MS = 15 * 60_000;
export function isStale(job: Pick<JobView, "status" | "startedAt" | "createdAt">, now: Date): boolean {
  if (!active(job.status)) return false;
  const since = Date.parse(job.startedAt ?? job.createdAt);
  return Number.isFinite(since) && now.getTime() - since > JOB_STALE_MS;
}

const NIGHT_WINDOW_MS = 18 * 3_600_000;

/**
 * "Über Nacht erledigt": what standing orders finished in the last 18 hours (done, or waiting for a
 * confirmation), newest first.
 */
export function overnightJobs(jobs: readonly JobView[], now: Date): JobView[] {
  return jobs
    .filter((j) => j.origin === "standing" && (j.status === "done" || j.status === "waiting") && !!j.finishedAt && now.getTime() - Date.parse(j.finishedAt) < NIGHT_WINDOW_MS)
    .sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""));
}

// --- Standing orders -----------------------------------------------------------------------------

const WEEKDAYS: Array<[number, RegExp]> = [
  [1, /^(montags?|mondays?)\b/i],
  [2, /^(dienstags?|tuesdays?)\b/i],
  [3, /^(mittwochs?|wednesdays?)\b/i],
  [4, /^(donnerstags?|thursdays?)\b/i],
  [5, /^(freitags?|fridays?)\b/i],
  [6, /^(samstags?|sonnabends?|saturdays?)\b/i],
  [7, /^(sonntags?|sundays?)\b/i],
];
const EVERY = /^(jeden|jede|jedes|every|on|am|an jedem)\s+/i;
const DAILY = /^(jeden tag|täglich|taeglich|every day|daily)\b/i;
const MORNING = /^(jeden morgen|morgens|every morning|in the morning)\b/i;
const EVENING = /^(jeden abend|abends|every evening|in the evening)\b/i;
const HOUR = /^(?:um|at|gegen)\s+(\d{1,2})(?:[:.](\d{2}))?\s*(uhr|am|pm|a\.m\.|p\.m\.|h)?/i;

export interface ParsedStandingOrder {
  cadence: "daily" | "weekly";
  hour: number;
  weekday: number | null;
  /** What the agent should do, without the schedule words. */
  prompt: string;
  /** The sentence as the user wrote it (shortened). */
  title: string;
  /** Set when the sentence names an entry instead of a time ("When a receipt arrives, …"). */
  trigger?: { type: string | null; tag: string | null };
}

const ITEM_TRIGGER =
  /^(?:(?:when(?:ever)?|wenn|sobald)\s+(?:a|an|ein|eine|einer|new|neuer?|neues?)\s+(.+?)\s+(?:arrives|comes in|is saved|is added|kommt|eingeht|ankommt|reinkommt|landet|gespeichert wird)|(?:for (?:every|each)|with every|bei jede[mnr]|für jede[nrs]?|mit jede[mnr])\s+(?:new\s+|neue[mnrs]?\s+)?(.+?))\s*[,:]\s*(.+)$/is;
const ANY_ENTRY = /(^|[^\p{L}])(entry|entries|item|items|capture|eintrag|eintrags|einträge|erfassung)($|[^\p{L}])/iu;
const TAG_IN = /#([\p{L}\p{N}_/-]+)|(?:^|\s)(?:tag|tags|schlagwort)\s+([\p{L}\p{N}_/-]+)/iu;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Type names in English and German, longest first ("Daily note" before "Note"). */
function typeNames(): Array<[string, string]> {
  const names: Array<[string, string]> = [];
  for (const type of REGISTERED_TYPES) {
    for (const locale of ["en", "de"] as const) {
      for (const name of withLocale(locale, () => typeLabel(type)).split("/")) if (name.trim()) names.push([type, name.trim().toLowerCase()]);
    }
    names.push([type, type.replace(/_/g, " ")]);
  }
  return names.sort((a, b) => b[1].length - a[1].length);
}

/**
 * Reads an item trigger: "When a receipt arrives, file it under Finance", "Wenn ein Beleg mit
 * #finanzen kommt: …", "Bei jedem Eintrag mit Tag projekt/x: …". Null when the sentence names no
 * entry, type or tag.
 */
export function parseItemTrigger(text: string): ParsedStandingOrder | null {
  const original = text.replace(/\s+/g, " ").trim();
  const m = original.match(ITEM_TRIGGER);
  if (!m) return null;
  const head = (m[1] ?? m[2] ?? "").toLowerCase();
  const body = (m[3] ?? "").replace(/^(bitte|please)\s+/i, "").trim();
  if (body.length < 3) return null;
  const tagMatch = head.match(TAG_IN);
  const tag = (tagMatch?.[1] ?? tagMatch?.[2] ?? "").replace(/^#/, "") || null;
  const rest = tagMatch ? head.replace(tagMatch[0], " ") : head;
  const type = typeNames().find(([, name]) => new RegExp(`(^|[^\\p{L}])${escapeRe(name)}(e|en|n|s|es)?($|[^\\p{L}])`, "iu").test(rest))?.[0] ?? null;
  if (!type && !tag && !ANY_ENTRY.test(rest)) return null;
  return {
    cadence: "daily",
    hour: 0,
    weekday: null,
    prompt: body.charAt(0).toUpperCase() + body.slice(1),
    title: jobTitle(original),
    trigger: { type, tag },
  };
}

/**
 * Reads a standing order from a sentence, in German or English: "Jeden Morgen um 6 Uhr den
 * Tagesstapel vorbereiten", "Sonntags um 18 Uhr Wochenrückblick entwerfen", "Every Friday summarize
 * my reading list". Null when the sentence names no schedule or nothing to do.
 */
export function parseStandingOrder(text: string): ParsedStandingOrder | null {
  const item = parseItemTrigger(text);
  if (item) return item;
  const original = text.replace(/\s+/g, " ").trim();
  let rest = original;
  let cadence: "daily" | "weekly" | null = null;
  let weekday: number | null = null;
  let hour: number | null = null;
  const eat = (re: RegExp) => {
    const m = rest.match(re);
    if (m) rest = rest.slice(m[0].length).replace(/^[\s,:]+/, "");
    return m;
  };
  if (eat(MORNING)) [cadence, hour] = ["daily", 6];
  else if (eat(EVENING)) [cadence, hour] = ["daily", 18];
  else if (eat(DAILY)) cadence = "daily";
  else {
    const before = rest;
    eat(EVERY);
    const day = WEEKDAYS.find(([, re]) => re.test(rest));
    if (day) {
      eat(day[1]);
      [cadence, weekday] = ["weekly", day[0]];
    } else rest = before;
  }
  if (!cadence) return null;
  // "… morgens", "… abends" after a weekday.
  if (eat(/^(morgens|morgen|früh|in the morning|mornings?)\b/i)) hour = 6;
  else if (eat(/^(abends|abend|in the evening|evenings?)\b/i)) hour = 18;
  const at = eat(HOUR);
  if (at) {
    let h = Number(at[1]);
    const suffix = (at[3] ?? "").toLowerCase().replace(/\./g, "");
    if (suffix === "pm" && h < 12) h += 12;
    if (suffix === "am" && h === 12) h = 0;
    if (h >= 0 && h <= 23) hour = h;
  }
  const prompt = rest.replace(/^(bitte|please)\s+/i, "").trim();
  if (prompt.length < 3) return null;
  return {
    cadence,
    hour: hour ?? 7,
    weekday,
    prompt: prompt.charAt(0).toUpperCase() + prompt.slice(1),
    title: jobTitle(original),
  };
}

/** "Täglich um 06:00" / "Sonntags um 18:00": when a standing order runs. */
export function scheduleLabel(order: Pick<StandingOrderView, "cadence" | "hour" | "weekday" | "trigger" | "triggerType" | "triggerTag">): string {
  if (order.trigger === "item") return triggerLabel(order);
  const hour = `${String(order.hour).padStart(2, "0")}:00`;
  if (order.cadence === "daily" || !order.weekday) return t("Daily at {hour}", { hour });
  // 2024-01-01 was a Monday.
  const weekday = new Intl.DateTimeFormat(intlLocale(), { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, order.weekday)));
  return t("Every {weekday} at {hour}", { weekday, hour });
}

/** "Bei neuem Eintrag: Beleg · #finanzen": what starts an item-triggered order. */
export function triggerLabel(order: Pick<StandingOrderView, "triggerType" | "triggerTag">): string {
  const what = [order.triggerType ? typeLabel(order.triggerType) : null, order.triggerTag ? `#${order.triggerTag}` : null].filter(Boolean).join(" · ");
  return what ? t("On a new entry: {what}", { what }) : t("On every new entry");
}

/** The local moment a cron run looks at. `weekday` is ISO (1 Monday to 7 Sunday). */
export interface LocalMoment {
  /** YYYY-MM-DD */
  date: string;
  /** 2026-W46 */
  week: string;
  weekday: number;
  hour: number;
}

/**
 * The period a standing order should run for now, or null. Daily: once per day from its hour on;
 * weekly: once per week, on its weekday from its hour on. A period that already ran (`lastPeriod`)
 * does not run again.
 */
export function duePeriod(order: Pick<StandingOrderView, "cadence" | "hour" | "weekday" | "enabled" | "lastPeriod" | "trigger">, at: LocalMoment): string | null {
  if (order.trigger === "item" || !order.enabled || at.hour < order.hour) return null;
  if (order.cadence === "weekly" && order.weekday !== at.weekday) return null;
  const period = order.cadence === "daily" ? at.date : at.week;
  return order.lastPeriod === period ? null : period;
}

/** Kind of a proposed change ("note_create", "note_edit", "dossier_update", "task_create"), for its icon; null if unknown. */
export function proposalKind(action: unknown): string | null {
  const kind = action && typeof action === "object" ? (action as { kind?: unknown }).kind : undefined;
  return typeof kind === "string" ? kind : null;
}

/** Jobs finished on the given day (local time) and the older ones, each newest first. */
export function splitFinished(finished: readonly JobView[], now: Date): { today: JobView[]; earlier: JobView[] } {
  const day = now.toDateString();
  const isToday = (j: JobView) => new Date(j.finishedAt ?? j.createdAt).toDateString() === day;
  return { today: finished.filter(isToday), earlier: finished.filter((j) => !isToday(j)) };
}

/** Share of a running job in percent (0 to 100), or null when the job reports no progress. */
export function jobPercent(job: Pick<JobView, "status" | "result">): number | null {
  const p = job.result?.progress;
  if (!p || !(p.total > 0) || (job.status !== "running" && job.status !== "queued")) return null;
  return Math.max(0, Math.min(100, Math.round((p.done / p.total) * 100)));
}

export type LabelPart = { kind: "text" | "strong" | "link"; text: string };

/** Splits a step or change label into plain text, **entities** and [[Wiki-Links]] for the job page. */
export function labelParts(label: string): LabelPart[] {
  const out: LabelPart[] = [];
  const re = /\*\*([^*]+)\*\*|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  let at = 0;
  for (let m = re.exec(label); m; m = re.exec(label)) {
    if (m.index > at) out.push({ kind: "text", text: label.slice(at, m.index) });
    if (m[1] !== undefined) out.push({ kind: "strong", text: m[1] });
    else out.push({ kind: "link", text: (m[3] ?? m[2]!).trim() });
    at = m.index + m[0].length;
  }
  if (at < label.length) out.push({ kind: "text", text: label.slice(at) });
  return out;
}

const sentences = (md: string) => md.split(/(?<=[.!?])\s+/).filter((s) => /\p{L}/u.test(s)).length;

/**
 * Short fact on the right of a proposed change: the due day of a task, how much a dossier or note grows, a backlink.
 * Empty when there is nothing to say.
 */
export function proposalMeta(action: unknown): string {
  if (!action || typeof action !== "object") return "";
  const a = action as Record<string, unknown>;
  const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : "");
  switch (a.kind) {
    case "task_create": {
      const due = str("due_date");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return "";
      return new Date(`${due}T12:00:00Z`).toLocaleDateString(intlLocale(), { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" });
    }
    case "dossier_update": {
      const open = Array.isArray(a.open_points) ? a.open_points.length : 0;
      const n = sentences(str("state"));
      if (n) return tn(n, "+{n} sentence", "+{n} sentences");
      return open ? tn(open, "{n} open point", "{n} open points") : "";
    }
    case "note_edit": {
      const add = str("append_markdown").trim();
      if (add && /^(\[\[[^\]]+\]\][\s,.]*)+$/.test(add)) return t("Backlink");
      if (add) return tn(Math.max(1, sentences(add)), "+{n} sentence", "+{n} sentences");
      const r = Array.isArray(a.replacements) ? a.replacements.length : 0;
      if (r) return tn(r, "{n} change", "{n} changes");
      return str("new_title") ? t("New title") : "";
    }
    case "note_create":
      return str("folder_path") || t("New entry");
    default:
      return "";
  }
}
