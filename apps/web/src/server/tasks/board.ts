import { t } from "@/i18n";
import { isMissingColumn, type Json, type KortexClient } from "@kortex/db";
import { caseDeadlineProposals, type CaseDeadlineProposal } from "@kortex/db/possessions";
import { TaskColumnsSchema, parseTaskColumns, type TaskColumn } from "@kortex/db/task-board";

/*
 * The tasks board on the server (plan 2026-11-25, decision 2): the user's own columns
 * (user_settings.task_columns), the column a task was put in (action_items.column_id) and the deadline
 * proposals of open cases. Every read tolerates a database without migration 20261128400100: the board
 * then shows the default columns and places tasks by state and due date, as before.
 */

export interface BoardState {
  columns: TaskColumn[];
  /** Task id → stored column id (only tasks that have one). */
  placed: Record<string, string>;
  /** False on a database without the new columns: the column editor is hidden, drops change only state and date. */
  supported: boolean;
}

type Ctx = { client: KortexClient; userId: string };

export async function loadBoardState({ client, userId }: Ctx): Promise<BoardState> {
  const settings = await client.from("user_settings").select("task_columns").eq("user_id", userId).maybeSingle();
  if (settings.error && !isMissingColumn(settings.error)) throw new Error(settings.error.message);
  const supported = !settings.error;
  const columns = parseTaskColumns(supported ? settings.data?.task_columns : null);
  const placed: Record<string, string> = {};
  if (supported) {
    const rows = await client.from("action_items").select("id,column_id").eq("user_id", userId).not("column_id", "is", null).limit(3000);
    if (rows.error && !isMissingColumn(rows.error)) throw new Error(rows.error.message);
    for (const r of rows.data ?? []) if (r.column_id) placed[r.id] = r.column_id;
    if (rows.error) return { columns, placed: {}, supported: false };
  }
  return { columns, placed, supported };
}

export async function saveTaskColumns({ client, userId }: Ctx, raw: unknown): Promise<TaskColumn[]> {
  const parsed = TaskColumnsSchema.safeParse(raw);
  if (!parsed.success) throw new Error(t("The board needs one done column and one more."));
  const { error } = await client
    .from("user_settings")
    .update({ task_columns: parsed.data as unknown as Json })
    .eq("user_id", userId);
  if (error) throw new Error(isMissingColumn(error) ? t("Own columns need a database update first.") : error.message);
  return parsed.data;
}

const COLUMN_ID = /^[a-z0-9_-]{1,40}$/;

/** Stores the column a task was put in (null takes it out). False on a database without the column: the drop still changed state and date. */
export async function setTaskColumn({ client, userId }: Ctx, id: string, columnId: string | null): Promise<boolean> {
  if (columnId !== null && !COLUMN_ID.test(columnId)) throw new Error(t("Unknown column"));
  const { error } = await client.from("action_items").update({ column_id: columnId }).eq("user_id", userId).eq("id", id);
  if (error && isMissingColumn(error)) return false;
  if (error) throw new Error(error.message);
  return true;
}

/** Deadline proposals of open cases that have no task yet (computed on read; nothing is stored). */
export async function loadCaseProposals({ client, userId }: Ctx): Promise<CaseDeadlineProposal[]> {
  const cases = await client.from("knowledge_items").select("id,title,metadata").eq("user_id", userId).eq("type", "case").neq("status", "archived").limit(500);
  if (cases.error) return []; // a database without the type: no proposals, never an error on the board
  const rows = cases.data ?? [];
  if (!rows.length) return [];
  // The id list goes into the URL: in chunks, so 500 cases never make a request too long.
  const linked: { source_item_id: string | null }[] = [];
  for (let i = 0; i < rows.length; i += IN_CHUNK) {
    const tasks = await client.from("action_items").select("source_item_id").eq("user_id", userId).in("source_item_id", rows.slice(i, i + IN_CHUNK).map((r) => r.id));
    if (tasks.error) return [];
    linked.push(...(tasks.data ?? []));
  }
  return caseDeadlineProposals(
    rows.map((r) => ({ id: r.id, title: r.title, metadata: (r.metadata && typeof r.metadata === "object" && !Array.isArray(r.metadata) ? r.metadata : {}) as Record<string, unknown> })),
    linked,
  );
}

const IN_CHUNK = 200;

/** Tasks that come from a case, oldest first (ties by id), so every caller sees the same first one. */
async function tasksOfCase({ client, userId }: Ctx, caseId: string): Promise<{ id: string; status: string }[]> {
  const { data, error } = await client
    .from("action_items")
    .select("id,status,created_at")
    .eq("user_id", userId)
    .eq("source_item_id", caseId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(20);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({ id: r.id, status: r.status }));
}

/**
 * Answers a case deadline proposal. Taking it over creates the task (from the case, due on the deadline);
 * dismissing stores a cancelled one, so the proposal does not come back. Nothing leaves Kortex.
 * Two answers at once (two tabs, a double click) leave one task: the case is checked again right
 * before the insert, and after it the oldest task of the case wins; a younger one of ours is removed.
 */
export async function answerCaseProposal({ client, userId }: Ctx, caseId: string, take: boolean): Promise<{ id: string } | null> {
  const proposals = await loadCaseProposals({ client, userId });
  const p = proposals.find((x) => x.caseId === caseId);
  if (!p) throw new Error(t("This proposal is no longer open."));
  if ((await tasksOfCase({ client, userId }, caseId)).length) throw new Error(t("This proposal is no longer open."));
  const { data, error } = await client
    .from("action_items")
    .insert({
      user_id: userId,
      title: p.title,
      description: "manual",
      priority: "medium",
      due_date: `${p.due}T00:00:00Z`,
      source_item_id: caseId,
      status: take ? "open" : "cancelled",
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(error?.message ?? "insert failed");
  const first = (await tasksOfCase({ client, userId }, caseId))[0];
  if (first && first.id !== data.id) {
    // Another answer was faster: keep its task, drop ours.
    await client.from("action_items").delete().eq("user_id", userId).eq("id", data.id);
    return first.status === "cancelled" ? null : { id: first.id };
  }
  return take ? { id: data.id } : null;
}
