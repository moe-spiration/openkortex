import { columnDrop, columnLabel, laneOf, type BoardTask, type ColumnDrop, type TaskColumn } from "@kortex/db/task-board";
import { feature, t } from "../i18n";
import type { TaskRow } from "./live";

/*
 * The tasks board on Android, same rules as the web (@kortex/db/task-board): Suggestions | own columns |
 * With the agent | In Griply. Pure helpers; the screen keeps the state.
 */

const MANUAL_TASK_MARK = "manual";

export const toBoardTask = (task: TaskRow, placed: Readonly<Record<string, string>>): BoardTask => ({
  done: task.status === "done",
  ai: !!task.source_item_id && task.description !== MANUAL_TASK_MARK,
  accepted: task.status === "in_progress",
  assignee: task.assignee ?? null,
  exportedAt: task.exported_at ?? null,
  due: task.due_date ? task.due_date.slice(0, 10) : null,
  columnId: placed[task.id] ?? null,
});

/** The lane key of a task: "suggested", "agent", "external" or an own column id. */
export function laneKeyOf(task: TaskRow, cols: readonly TaskColumn[], placed: Readonly<Record<string, string>>, today: string): string {
  const l = laneOf(toBoardTask(task, placed), cols, today);
  return l.lane === "column" ? l.column : l.lane;
}

export interface LaneInfo {
  key: string;
  label: string;
  column?: TaskColumn;
}

/** Every lane in board order. */
export function lanesOf(cols: readonly TaskColumn[]): LaneInfo[] {
  return [
    { key: "suggested", label: t("Suggestions") },
    ...cols.map((c) => ({ key: c.id, label: columnLabel(c), column: c })),
    { key: "agent", label: t("With the agent") },
    { key: "external", label: feature("griply") ? t("In Griply") : t("Handed over") },
  ];
}

/** What moving a task into an own column changes (null: it is in Griply now). */
export const dropInto = (task: TaskRow, col: TaskColumn, placed: Readonly<Record<string, string>>, today: string): ColumnDrop | null =>
  columnDrop(toBoardTask(task, placed), col, today);
