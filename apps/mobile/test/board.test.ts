import { describe, expect, it } from "vitest";
import { DEFAULT_TASK_COLUMNS } from "@kortex/db/task-board";
import type { TaskRow } from "../src/data/live";
import { dropInto, laneKeyOf, lanesOf } from "../src/data/board";

/* The tasks board on Android: same lanes as the web, the stored column wins, Griply tasks cannot be dropped. */

const base: TaskRow = { id: "t1", title: "Call", status: "open", priority: "medium", due_date: null, source_item_id: null, created_at: "2026-11-20T10:00:00Z" };
const cols = [...DEFAULT_TASK_COLUMNS.slice(0, 2), { id: "c1", kind: "custom" as const, label: "Waiting" }, DEFAULT_TASK_COLUMNS[2]!];
const today = "2026-11-28";

describe("android board", () => {
  it("places tasks by lane", () => {
    expect(laneKeyOf(base, cols, {}, today)).toBe("open");
    expect(laneKeyOf({ ...base, due_date: "2026-11-28T00:00:00Z" }, cols, {}, today)).toBe("today");
    expect(laneKeyOf(base, cols, { t1: "c1" }, today)).toBe("c1");
    expect(laneKeyOf({ ...base, source_item_id: "s1", description: null }, cols, {}, today)).toBe("suggested");
    expect(laneKeyOf({ ...base, assignee: "Agent" }, cols, {}, today)).toBe("agent");
    expect(laneKeyOf({ ...base, exported_at: "2026-11-27T10:00:00Z" }, cols, {}, today)).toBe("external");
    expect(laneKeyOf({ ...base, status: "done" }, cols, { t1: "c1" }, today)).toBe("done");
    // The chip "All open" uses "all"; it must never share a key with a lane.
    expect(lanesOf(cols).some((l) => l.key === "all")).toBe(false);
    expect(lanesOf(cols).map((l) => l.key)).toEqual(["suggested", "open", "today", "c1", "done", "agent", "external"]);
  });

  it("moves into a column like the web", () => {
    expect(dropInto(base, cols[1]!, {}, today)).toEqual({ column_id: "today", due: today });
    expect(dropInto({ ...base, status: "done" }, cols[2]!, {}, today)).toEqual({ column_id: "c1", done: false });
    expect(dropInto({ ...base, exported_at: "2026-11-27T10:00:00Z" }, cols[0]!, {}, today)).toBeNull();
  });
});
