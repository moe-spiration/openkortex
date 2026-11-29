/*
 * The tasks board (plan 2026-11-25, decision 2), shared by web and Android. Pure, no I/O.
 *
 *   Suggestions | own columns | With the agent | In the task tool
 *
 * Own columns are the user's (default Open, Today, Done; free to add, rename, sort and remove), stored in
 * `user_settings.task_columns`; a task carries the column it was put in (`action_items.column_id`).
 * A task without a column (or whose column was removed, or on a database without the column) falls into
 * a column by its state and due date, exactly like the four fixed columns before: done → the first done
 * column, due today or overdue → the first "today" column, the rest → the first open column. So no task
 * is ever lost and the old board is the fallback.
 *
 * A task handed to the task tool (Griply) is not in Kortex any more: only the reference stays here, the
 * card shows what the tool says (read live). A task never sits in an own column and there at once.
 */

import { t, tx } from "@kortex/i18n";
import { z } from "zod";
import "./i18n";

const DAY = 864e5;
const dayNum = (iso: string) => Math.floor(new Date(iso.slice(0, 10) + "T12:00:00Z").getTime() / DAY);
const isoOf = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const weekSundayNum = (iso: string) => {
  const n = dayNum(iso);
  const dow = (new Date(iso.slice(0, 10) + "T12:00:00Z").getUTCDay() + 6) % 7;
  return n - dow + 6;
};

export const COLUMN_KINDS = ["open", "today", "done", "custom"] as const;
export type ColumnKind = (typeof COLUMN_KINDS)[number];

export interface TaskColumn {
  /** Stored in action_items.column_id: [a-z0-9_-], at most 40 characters. */
  id: string;
  kind: ColumnKind;
  /** The user's name; missing = the default name of the kind ("Open", "Today", "Done"). */
  label?: string;
}

export const MAX_TASK_COLUMNS = 12;
export const COLUMN_LABEL_MAX = 40;
const COLUMN_ID = /^[a-z0-9_-]{1,40}$/;

export const DEFAULT_TASK_COLUMNS: readonly TaskColumn[] = [
  { id: "open", kind: "open" },
  { id: "today", kind: "today" },
  { id: "done", kind: "done" },
];

export const TaskColumnSchema = z.strictObject({
  id: z.string().regex(COLUMN_ID),
  kind: z.enum(COLUMN_KINDS),
  label: z.string().trim().min(1).max(COLUMN_LABEL_MAX).optional(),
});

/** Valid column lists: 1 to 12 columns, unique ids, at least one done column and one that is not done. */
export const TaskColumnsSchema = z
  .array(TaskColumnSchema)
  .min(2)
  .max(MAX_TASK_COLUMNS)
  .refine((cols) => new Set(cols.map((c) => c.id)).size === cols.length, "column ids must be unique")
  .refine((cols) => cols.some((c) => c.kind === "done") && cols.some((c) => c.kind !== "done"), "needs a done column and one more");

/** The stored list, or the defaults when it is missing or broken (a missing column on an old database is "missing"). */
export function parseTaskColumns(raw: unknown): TaskColumn[] {
  const parsed = TaskColumnsSchema.safeParse(raw);
  return parsed.success ? parsed.data.map((c) => ({ ...c })) : DEFAULT_TASK_COLUMNS.map((c) => ({ ...c }));
}

export function columnLabel(c: TaskColumn): string {
  if (c.label) return c.label;
  if (c.kind === "today") return t("Today");
  if (c.kind === "done") return t("Done");
  if (c.kind === "open") return tx("status", "Open");
  return t("Column");
}

// --- editing the columns -----------------------------------------------------------------------

const cleanLabel = (label: string): string => {
  const s = label.replace(/\s+/g, " ").trim().slice(0, COLUMN_LABEL_MAX);
  if (!s) throw new Error(t("A column needs a name."));
  return s;
};

/**
 * Id of a new own column: random, never derived from the columns there are now. A removed column's id
 * stays on its tasks (action_items.column_id) and must not come back, or those tasks would land in the
 * new column.
 */
export function newColumnId(): string {
  const bytes = new Uint8Array(8);
  const crypto = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return `c${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** A new own column at the end before the done columns (`id` only for tests). */
export function addColumn(cols: readonly TaskColumn[], label: string, id: string = newColumnId()): TaskColumn[] {
  if (cols.length >= MAX_TASK_COLUMNS) throw new Error(t("At most {max} columns.", { max: MAX_TASK_COLUMNS }));
  if (!COLUMN_ID.test(id) || cols.some((c) => c.id === id)) throw new Error("column id taken");
  const col: TaskColumn = { id, kind: "custom", label: cleanLabel(label) };
  const firstDone = cols.findIndex((c) => c.kind === "done");
  const at = firstDone < 0 ? cols.length : firstDone;
  return [...cols.slice(0, at), col, ...cols.slice(at)];
}

export function renameColumn(cols: readonly TaskColumn[], id: string, label: string): TaskColumn[] {
  const name = cleanLabel(label);
  return cols.map((c) => (c.id === id ? { ...c, label: name } : c));
}

/** Moves a column one place left (-1) or right (+1). */
export function moveColumn(cols: readonly TaskColumn[], id: string, by: -1 | 1): TaskColumn[] {
  const i = cols.findIndex((c) => c.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= cols.length) return [...cols];
  const out = [...cols];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/**
 * Removes a column. Its tasks are not touched: they fall back into a column by state and due date.
 * The last done column and the last other column cannot be removed.
 */
export function removeColumn(cols: readonly TaskColumn[], id: string): TaskColumn[] {
  const out = cols.filter((c) => c.id !== id);
  const ok = TaskColumnsSchema.safeParse(out);
  if (!ok.success) throw new Error(t("The board needs one done column and one more."));
  return out;
}

// --- where a task is ---------------------------------------------------------------------------

export const AGENT_ASSIGNEE = "Agent";

export interface BoardTask {
  done: boolean;
  /** Found by the AI (not typed by hand). */
  ai: boolean;
  /** Taken over (status in_progress). */
  accepted?: boolean;
  assignee?: string | null;
  /** Handed over to the task tool. */
  exportedAt?: string | null;
  due?: string | null;
  columnId?: string | null;
}

export type Lane = { lane: "suggested" } | { lane: "agent" } | { lane: "external" } | { lane: "column"; column: string };

const overdueOrToday = (due: string | null | undefined, today: string) => !!due && dayNum(due) <= dayNum(today);

function derivedColumn(task: BoardTask, cols: readonly TaskColumn[], today: string): TaskColumn {
  if (task.done) return cols.find((c) => c.kind === "done")!;
  const notDone = cols.filter((c) => c.kind !== "done");
  if (overdueOrToday(task.due, today)) {
    const col = notDone.find((c) => c.kind === "today");
    if (col) return col;
  }
  return notDone.find((c) => c.kind === "open") ?? notDone.find((c) => c.kind === "custom") ?? notDone[0]!;
}

/** The lane of a task on the board. */
export function laneOf(task: BoardTask, cols: readonly TaskColumn[], today: string): Lane {
  if (!task.done && task.exportedAt) return { lane: "external" };
  if (!task.done && task.assignee === AGENT_ASSIGNEE) return { lane: "agent" };
  if (!task.done && task.ai && !task.accepted) return { lane: "suggested" };
  const own = task.columnId ? cols.find((c) => c.id === task.columnId) : undefined;
  // A stored column only counts while it fits the state (a done column for a done task and the other way round).
  if (own && (own.kind === "done") === task.done) return { lane: "column", column: own.id };
  return { lane: "column", column: derivedColumn(task, cols, today).id };
}

export interface ColumnDrop {
  /** The column to store (always set: the drop is the user's placement). */
  column_id: string;
  done?: boolean;
  /** New due date, only when it changes (keeps the old board's behaviour where no column is stored). */
  due?: string;
  /** Take a suggestion over / take a task back from the agent. */
  accepted?: boolean;
  agent?: boolean;
}

/**
 * What a drop into an own column changes. Done column: done. Leaving done: open again. Today: due today
 * unless already due today or overdue. Open: a task due today or overdue moves to tomorrow. A custom
 * column changes no date. A suggestion is taken over, a task with the agent comes back. A task in the
 * task tool cannot be dropped (null): it lives there now.
 */
export function columnDrop(task: BoardTask, col: TaskColumn, today: string): ColumnDrop | null {
  if (task.exportedAt && !task.done) return null;
  const out: ColumnDrop = { column_id: col.id };
  if (col.kind === "done") {
    if (!task.done) out.done = true;
  } else if (task.done) out.done = false;
  if (task.ai && !task.accepted && col.kind !== "done") out.accepted = true;
  if (task.assignee === AGENT_ASSIGNEE) out.agent = false;
  if (col.kind === "today" && !overdueOrToday(task.due, today)) out.due = today;
  if (col.kind === "open" && overdueOrToday(task.due, today)) out.due = isoOf(dayNum(today) + 1);
  return out;
}

/** Tasks per lane (key "suggested", "agent", "external" or a column id). */
export function laneCounts(tasks: readonly BoardTask[], cols: readonly TaskColumn[], today: string): Record<string, number> {
  const out: Record<string, number> = { suggested: 0, agent: 0, external: 0 };
  for (const c of cols) out[c.id] = 0;
  for (const task of tasks) {
    const l = laneOf(task, cols, today);
    const key = l.lane === "column" ? l.column : l.lane;
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

/** Due this week (for the old head line); exported for tests of the fallback. */
export const dueThisWeek = (due: string | null | undefined, today: string) => !!due && dayNum(due) > dayNum(today) && dayNum(due) <= weekSundayNum(today);

// --- the task tool lane (Griply) ---------------------------------------------------------------

/** A task as the task tool reports it (read live; nothing of it is stored in Kortex). */
export interface ExternalTask {
  /** Kortex action_items.id of the reference. */
  id: string;
  /** "griply:<id>". */
  ref: string;
  title: string;
  done: boolean;
  due?: string | null;
  url?: string | null;
  /** False when the tool could not be read: the card shows the last known title. */
  live: boolean;
}

/** Card data of the task tool lane: the live answer where there is one, else the stored title. */
export function externalCards(
  refs: readonly { id: string; title: string; external_ref: string | null; due?: string | null }[],
  live: ReadonlyMap<string, { title: string; done: boolean; due?: string | null; url?: string | null }>,
): ExternalTask[] {
  return refs
    .filter((r) => !!r.external_ref)
    .map((r) => {
      const hit = live.get(r.external_ref!);
      return hit
        ? { id: r.id, ref: r.external_ref!, title: hit.title, done: hit.done, due: hit.due ?? null, url: hit.url ?? null, live: true }
        : { id: r.id, ref: r.external_ref!, title: r.title, done: false, due: r.due ?? null, url: null, live: false };
    });
}
