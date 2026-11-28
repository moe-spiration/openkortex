import { t } from "@/i18n";
import type { AuthContext } from "../auth";
import type { ServerDeps } from "../deps";
import { badRequest, notFound } from "../api-error";
import { getItem, mergeJson, updateItem } from "../repo";
import type { JobPayload } from "./jobs";
import type { IngestJobSpec } from "./queue";

/*
 * "Retry processing" (POST /api/ingest/retry): an entry that ended in error, or that hangs in
 * "processing" without a live job, goes through the pipeline again. The last job's input is reused
 * (its staged upload too, failed jobs keep it); without one (pruned, agent save) the entry is rebuilt
 * from its URL or its own Markdown. Runs as the user (RLS on knowledge_items); the job table is read
 * with the service role, filtered by user_id.
 */

/** A running job with a heartbeat younger than this still owns the entry. */
const LIVE_JOB_MS = 2 * 60_000;

interface LastJob {
  id: string;
  kind: string;
  status: string;
  payload: JobPayload | null;
  locked_at: string | null;
}

export interface RetryResult {
  item_id: string;
  status: "inbox";
  queued: true;
}

export async function retryIngest(deps: ServerDeps, ctx: AuthContext, itemId: string): Promise<RetryResult> {
  const { client: c, userId } = ctx;
  const item = await getItem(c, userId, itemId, [
    "id",
    "status",
    "type",
    "title",
    "content_md",
    "source_url",
    "tags",
    "folder_id",
    "folder_path",
    "is_manual_placement",
    "metadata",
  ]);
  if (!item) throw notFound(t("Entry not found"));
  if (item.status !== "error" && item.status !== "processing" && item.status !== "inbox")
    throw badRequest(t("This entry is already processed"));

  const service = deps.clients.service();
  const { data } = await service
    .from("ingest_jobs")
    .select("id, kind, status, payload, locked_at")
    .eq("user_id", userId)
    .eq("item_id", itemId)
    .order("created_at", { ascending: false })
    .limit(1);
  const last = ((data ?? []) as unknown as LastJob[])[0];
  if (last?.status === "queued") return { item_id: itemId, status: "inbox", queued: true };
  if (last?.status === "running" && last.locked_at && deps.now().getTime() - new Date(last.locked_at).getTime() < LIVE_JOB_MS)
    return { item_id: itemId, status: "inbox", queued: true };

  const manual = !!item.is_manual_placement && !!item.folder_id;
  const placement = manual ? { targetFolderId: item.folder_id!, targetFolderPath: item.folder_path ?? undefined } : {};
  let spec: IngestJobSpec | null = null;
  const prev = last?.payload;
  if (prev?.input && Object.keys(prev.input).length) {
    let fileBuffer: Uint8Array | undefined;
    if (prev.file) {
      const { data: blob } = await service.storage.from(prev.file.bucket).download(prev.file.path);
      if (blob) fileBuffer = new Uint8Array(await blob.arrayBuffer());
    }
    if (!prev.file || fileBuffer)
      spec = {
        itemId,
        kind: last!.kind,
        input: {
          ...prev.input,
          ...(prev.file && fileBuffer
            ? { fileBuffer, fileName: prev.file.name, ...(prev.file.mimeType ? { mimeType: prev.file.mimeType } : {}) }
            : {}),
        },
        options: prev.options ?? {},
      };
  }
  if (!spec && item.source_url) {
    spec = {
      itemId,
      kind: "retry",
      input: {
        url: item.source_url,
        title: item.title,
        typeHint: item.type as never,
        manualTags: item.tags ?? [],
        clientHint: { title: item.title },
        ...placement,
      },
      options: { sourceUrl: item.source_url, ...(item.content_md?.trim() ? { fallbackText: item.content_md } : {}) },
    };
  }
  if (!spec && item.content_md?.trim()) {
    spec = {
      itemId,
      kind: "retry",
      input: { rawText: item.content_md, typeHint: item.type as never, manualTags: item.tags ?? [], ...placement },
      options: { enrichOnly: true },
    };
  }
  if (!spec) throw badRequest(t("Nothing left to process again: the original file is no longer stored."));

  await updateItem(c, userId, itemId, {
    status: "inbox",
    metadata: mergeJson(item.metadata, {
      ingest: { state: "queued", error: null, source: "retry", retried_at: deps.now().toISOString() },
    }),
  });
  await deps.queue.enqueue(ctx, spec);
  // The new job staged its own copy of the upload.
  if (prev?.file && spec.input.fileBuffer)
    await service.storage.from(prev.file.bucket).remove([prev.file.path]).catch(() => {});
  return { item_id: itemId, status: "inbox", queued: true };
}
