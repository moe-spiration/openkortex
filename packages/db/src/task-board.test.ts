import { describe, expect, it } from "vitest";
import {
  DEFAULT_TASK_COLUMNS,
  addColumn,
  columnDrop,
  columnLabel,
  externalCards,
  laneCounts,
  laneOf,
  moveColumn,
  parseTaskColumns,
  removeColumn,
  renameColumn,
  type BoardTask,
} from "./task-board";

const today = "2026-11-28"; // Saturday
const cols = parseTaskColumns(undefined);
const task = (p: Partial<BoardTask> = {}): BoardTask => ({ done: false, ai: false, ...p });

describe("task columns", () => {
  it("falls back to Open, Today, Done when nothing (or something broken) is stored", () => {
    expect(cols.map((c) => c.id)).toEqual(["open", "today", "done"]);
    expect(parseTaskColumns(null)).toEqual(DEFAULT_TASK_COLUMNS);
    expect(parseTaskColumns([{ id: "done", kind: "done" }])).toEqual(DEFAULT_TASK_COLUMNS);
    expect(parseTaskColumns([{ id: "a", kind: "open" }, { id: "a", kind: "done" }])).toEqual(DEFAULT_TASK_COLUMNS);
    expect(parseTaskColumns("nope")).toEqual(DEFAULT_TASK_COLUMNS);
  });

  it("adds, renames, sorts and removes own columns", () => {
    const added = addColumn(cols, "  Waiting  for ", "c1");
    expect(added.map((c) => c.id)).toEqual(["open", "today", "c1", "done"]);
    expect(columnLabel(added[2]!)).toBe("Waiting for");
    expect(addColumn(added, "Later", "c2").map((c) => c.id)).toEqual(["open", "today", "c1", "c2", "done"]);
    const renamed = renameColumn(added, "open", "Backlog");
    expect(columnLabel(renamed[0]!)).toBe("Backlog");
    expect(moveColumn(renamed, "c1", -1).map((c) => c.id)).toEqual(["open", "c1", "today", "done"]);
    expect(moveColumn(renamed, "open", -1).map((c) => c.id)).toEqual(["open", "today", "c1", "done"]);
    expect(removeColumn(renamed, "today").map((c) => c.id)).toEqual(["open", "c1", "done"]);
    expect(() => removeColumn(cols, "done")).toThrow();
    expect(() => renameColumn(cols, "open", "   ")).toThrow();
  });

  it("never reuses the id of a removed column", () => {
    const a = addColumn(cols, "Waiting");
    const id = a[2]!.id;
    expect(id).toMatch(/^c[0-9a-f]{16}$/);
    const again = addColumn(removeColumn(a, id), "Waiting");
    expect(again[2]!.id).not.toBe(id);
    expect(parseTaskColumns(again)).toEqual(again);
    expect(() => addColumn(a, "Twice", id)).toThrow();
  });
});

describe("lanes", () => {
  it("puts tasks without a column where the old four columns had them (no task is lost)", () => {
    expect(laneOf(task({ due: "2026-11-28" }), cols, today)).toEqual({ lane: "column", column: "today" });
    expect(laneOf(task({ due: "2026-11-20" }), cols, today)).toEqual({ lane: "column", column: "today" });
    expect(laneOf(task({ due: "2026-12-03" }), cols, today)).toEqual({ lane: "column", column: "open" });
    expect(laneOf(task(), cols, today)).toEqual({ lane: "column", column: "open" });
    expect(laneOf(task({ done: true }), cols, today)).toEqual({ lane: "column", column: "done" });
    // "In Arbeit" (the agent) is the agent lane now.
    expect(laneOf(task({ assignee: "Agent" }), cols, today)).toEqual({ lane: "agent" });
    expect(laneOf(task({ ai: true }), cols, today)).toEqual({ lane: "suggested" });
    expect(laneOf(task({ ai: true, accepted: true }), cols, today)).toEqual({ lane: "column", column: "open" });
    expect(laneOf(task({ exportedAt: "2026-11-01" }), cols, today)).toEqual({ lane: "external" });
  });

  it("keeps a stored column while it exists and fits", () => {
    const own = addColumn(cols, "Waiting", "c1");
    expect(laneOf(task({ columnId: "c1", due: "2026-11-28" }), own, today)).toEqual({ lane: "column", column: "c1" });
    // removed column → back to the derived place
    expect(laneOf(task({ columnId: "c9" }), own, today)).toEqual({ lane: "column", column: "open" });
    // an open task in a done column, a done task in an open column: derived
    expect(laneOf(task({ columnId: "done" }), own, today)).toEqual({ lane: "column", column: "open" });
    expect(laneOf(task({ columnId: "c1", done: true }), own, today)).toEqual({ lane: "column", column: "done" });
  });

  it("works with custom columns only besides done", () => {
    const own = [{ id: "c1", kind: "custom" as const, label: "Now" }, { id: "d", kind: "done" as const }];
    expect(laneOf(task({ due: today }), own, today)).toEqual({ lane: "column", column: "c1" });
  });

  it("counts per lane", () => {
    const c = laneCounts([task(), task({ done: true }), task({ ai: true }), task({ exportedAt: "x" })], cols, today);
    expect(c).toMatchObject({ open: 1, done: 1, today: 0, suggested: 1, external: 1, agent: 0 });
  });
});

describe("drops", () => {
  it("stores the column and changes what the column means", () => {
    expect(columnDrop(task(), cols[2]!, today)).toEqual({ column_id: "done", done: true });
    expect(columnDrop(task({ done: true }), cols[0]!, today)).toEqual({ column_id: "open", done: false });
    expect(columnDrop(task({ due: "2026-12-10" }), cols[1]!, today)).toEqual({ column_id: "today", due: today });
    expect(columnDrop(task({ due: today }), cols[0]!, today)).toEqual({ column_id: "open", due: "2026-11-29" });
    expect(columnDrop(task({ ai: true }), cols[0]!, today)).toEqual({ column_id: "open", accepted: true });
    expect(columnDrop(task({ assignee: "Agent" }), cols[0]!, today)).toEqual({ column_id: "open", agent: false });
    const own = addColumn(cols, "Waiting", "c1");
    expect(columnDrop(task({ due: today }), own[2]!, today)).toEqual({ column_id: "c1" });
  });

  it("refuses to move a task that lives in the task tool", () => {
    expect(columnDrop(task({ exportedAt: "2026-11-01" }), cols[0]!, today)).toBeNull();
  });
});

describe("task tool lane", () => {
  it("shows the live title and state, the stored title when the tool cannot be read", () => {
    const refs = [
      { id: "a", title: "old title", external_ref: "griply:1" },
      { id: "b", title: "kept", external_ref: "griply:2", due: "2026-12-01" },
      { id: "c", title: "no ref", external_ref: null },
    ];
    const live = new Map([["griply:1", { title: "Renamed in Griply", done: true }]]);
    expect(externalCards(refs, live)).toEqual([
      { id: "a", ref: "griply:1", title: "Renamed in Griply", done: true, due: null, url: null, live: true },
      { id: "b", ref: "griply:2", title: "kept", done: false, due: "2026-12-01", url: null, live: false },
    ]);
  });
});
