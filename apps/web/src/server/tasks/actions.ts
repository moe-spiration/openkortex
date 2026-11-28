"use server";

import type { CaseDeadlineProposal } from "@kortex/db/possessions";
import type { TaskColumn } from "@kortex/db/task-board";
import { runAction, type ActionResult } from "@/server/settings/run";
import { answerCaseProposal, loadBoardState, loadCaseProposals, saveTaskColumns, setTaskColumn, type BoardState } from "./board";

/* Server actions of the tasks board: own columns, the column of a task, case deadline proposals. */

const isUuid = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export async function getBoardState(): Promise<ActionResult<BoardState>> {
  return runAction("board state", (ctx) => loadBoardState(ctx));
}

export async function updateTaskColumns(columns: TaskColumn[]): Promise<ActionResult<TaskColumn[]>> {
  return runAction("board columns", (ctx) => saveTaskColumns(ctx, columns));
}

export async function putTaskInColumn(id: string, columnId: string | null): Promise<ActionResult<boolean>> {
  return runAction("board column", async (ctx) => (isUuid(id) ? setTaskColumn(ctx, id, columnId) : false));
}

export async function getCaseProposals(): Promise<ActionResult<CaseDeadlineProposal[]>> {
  return runAction("case proposals", (ctx) => loadCaseProposals(ctx));
}

export async function answerCaseDeadline(caseId: string, take: boolean): Promise<ActionResult<{ id: string } | null>> {
  return runAction("case proposal", async (ctx) => {
    if (!isUuid(caseId)) throw new Error("bad id");
    return answerCaseProposal(ctx, caseId, take === true);
  });
}
