import { describe, expect, it } from "vitest";
import { DEFAULT_TASK_COLUMNS } from "@kortex/db/task-board";
import { answerCaseProposal, loadBoardState, loadCaseProposals, saveTaskColumns, setTaskColumn } from "../tasks/board";
import { FakeSupabase } from "./fake-supabase";
import { USER_ID } from "./helpers";

/* The tasks board on the server: own columns, the stored column, case deadline proposals; tolerant without the migration. */

const TASK = "22222222-2222-4222-8222-222222222222";
const CASE = "33333333-3333-4333-8333-333333333333";

function make(missing: string[] = []) {
  const db = new FakeSupabase({
    user_settings: [{ user_id: USER_ID, task_columns: null }],
    action_items: [{ id: TASK, user_id: USER_ID, title: "Call", status: "open", column_id: null, source_item_id: null }],
    knowledge_items: [{ id: CASE, user_id: USER_ID, type: "case", title: "Insurance claim", status: "processed", metadata: { status: "open", deadline: "2026-12-15" } }],
  });
  for (const c of missing) db.missingColumns.add(c);
  return { db, ctx: { client: db.client, userId: USER_ID } };
}

describe("tasks board on the server", () => {
  it("saves own columns and the column of a task", async () => {
    const { db, ctx } = make();
    expect(await loadBoardState(ctx)).toEqual({ columns: DEFAULT_TASK_COLUMNS, placed: {}, supported: true });
    const cols = [...DEFAULT_TASK_COLUMNS.slice(0, 2), { id: "c1", kind: "custom" as const, label: "Waiting" }, DEFAULT_TASK_COLUMNS[2]!];
    await saveTaskColumns(ctx, cols);
    expect(await setTaskColumn(ctx, TASK, "c1")).toBe(true);
    expect(await loadBoardState(ctx)).toEqual({ columns: cols, placed: { [TASK]: "c1" }, supported: true });
    await expect(saveTaskColumns(ctx, [{ id: "done", kind: "done" }])).rejects.toThrow();
    await expect(setTaskColumn(ctx, TASK, "Bad Id")).rejects.toThrow();
    expect(db.tables.user_settings![0]!.task_columns).toEqual(cols);
  });

  it("falls back to the default columns on a database without the migration", async () => {
    const { ctx } = make(["task_columns", "column_id"]);
    expect(await loadBoardState(ctx)).toEqual({ columns: DEFAULT_TASK_COLUMNS, placed: {}, supported: false });
    expect(await setTaskColumn(ctx, TASK, "today")).toBe(false);
    await expect(saveTaskColumns(ctx, DEFAULT_TASK_COLUMNS)).rejects.toThrow();
  });

  it("proposes a case deadline once; taking it over or dismissing it ends the proposal", async () => {
    const { db, ctx } = make();
    expect(await loadCaseProposals(ctx)).toEqual([{ id: `case:${CASE}`, caseId: CASE, title: "Frist: Insurance claim", due: "2026-12-15" }]);
    expect(await answerCaseProposal(ctx, CASE, false)).toBeNull();
    expect(db.tables.action_items!.find((r) => r.source_item_id === CASE)).toMatchObject({ status: "cancelled", due_date: "2026-12-15T00:00:00Z" });
    expect(await loadCaseProposals(ctx)).toEqual([]);
    await expect(answerCaseProposal(ctx, CASE, true)).rejects.toThrow();
  });

  it("leaves one task when a proposal is answered twice at once", async () => {
    const { db, ctx } = make();
    const answers = await Promise.allSettled([answerCaseProposal(ctx, CASE, true), answerCaseProposal(ctx, CASE, true)]);
    expect(answers.some((a) => a.status === "fulfilled")).toBe(true);
    const tasks = db.tables.action_items!.filter((r) => r.source_item_id === CASE);
    expect(tasks).toHaveLength(1);
    for (const a of answers) if (a.status === "fulfilled") expect(a.value).toEqual({ id: tasks[0]!.id });
  });

  it("reads the tasks of many cases in chunks", async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `44444444-4444-4444-8444-${String(i).padStart(12, "0")}`);
    const db = new FakeSupabase({
      action_items: [{ id: TASK, user_id: USER_ID, title: "Call", status: "open", source_item_id: ids[420] }],
      knowledge_items: ids.map((id) => ({ id, user_id: USER_ID, type: "case", title: `Case ${id.slice(-3)}`, status: "processed", metadata: { status: "open", deadline: "2026-12-15" } })),
    });
    const proposals = await loadCaseProposals({ client: db.client, userId: USER_ID });
    expect(proposals).toHaveLength(449);
    expect(proposals.some((p) => p.caseId === ids[420])).toBe(false);
  });
});
