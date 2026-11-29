"use server";

import { t } from "@/i18n";
import { runAction, type ActionResult } from "@/server/settings/run";
import {
  loadFiledToday,
  openOriginal,
  requestDuplicateDeletion,
  requestFiling,
  type FiledToday,
  type OriginalLink,
} from "@/server/originals/service";

/* Server actions for originals in the folder: open, "Rückgängig", "Wohin?", kept copies, "Heute". */

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const checkId = (id: string) => {
  if (!isUuid(id)) throw new Error(t("Invalid ID"));
};

export async function getOriginalLink(itemId: string): Promise<ActionResult<OriginalLink>> {
  return runAction("getOriginalLink", (ctx) => {
    checkId(itemId);
    return openOriginal(ctx, itemId, new Date());
  });
}

export async function undoFiling(itemId: string): Promise<ActionResult<null>> {
  return runAction("undoFiling", async (ctx) => {
    checkId(itemId);
    await requestFiling(ctx, itemId, "undo", new Date());
    return null;
  });
}

/** Answer to "Wohin?": file it in `folderPath` (or where the entry is now), or next to the related files (`source`). */
export async function placeFiling(itemId: string, folderPath?: string, target?: "vault" | "source"): Promise<ActionResult<null>> {
  return runAction("placeFiling", async (ctx) => {
    checkId(itemId);
    const folder = folderPath?.trim();
    if (folder && folder.length > 300) throw new Error(t("Folder path is too long"));
    if (target !== undefined && target !== "vault" && target !== "source") throw new Error(t("Invalid request"));
    await requestFiling(ctx, itemId, "place", new Date(), folder || undefined, target);
    return null;
  });
}

export async function deleteKeptCopy(itemId: string, ref: string): Promise<ActionResult<null>> {
  return runAction("deleteKeptCopy", async (ctx) => {
    checkId(itemId);
    if (typeof ref !== "string" || ref.length > 600) throw new Error(t("Invalid reference"));
    await requestDuplicateDeletion(ctx, itemId, ref, new Date());
    return null;
  });
}

export async function getFiledToday(): Promise<ActionResult<FiledToday>> {
  return runAction("getFiledToday", (ctx) => loadFiledToday(ctx, new Date()));
}
