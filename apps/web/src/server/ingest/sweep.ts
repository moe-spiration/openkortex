import type { AuthContext } from "../auth";
import type { ServerDeps } from "../deps";
import { budgetStatus } from "../limits/usage";
import { mergeJson, updateItem } from "../repo";
import type { IngestQueue } from "./queue";

/*
 * Items saved by an agent over MCP (brain_save_item, brain_log_agent_memory) land with status
 * `inbox` and no ingest job: the remote MCP server runs no organizer. Without this sweep they stay
 * "In Bearbeitung" forever. The web worker picks them up here and runs the normal pipeline in
 * `enrichOnly` mode (summary, tags, chunks; the agent's Markdown, title, type and a manual folder
 * stay). Skipped for users whose daily AI budget is used up; the next sweep tries again.
 */

/** Never-queued agent saves (no metadata.ingest). md-sync and the web routes queue their own. */
const SWEEP_PLATFORMS = ["mcp"];

export interface SweepOptions {
  /** Grace period after the save (an MCP organizer, if switched on, gets there first). */
  minAgeMs?: number;
  limit?: number;
}

interface OrphanRow {
  id: string;
  user_id: string;
  type: string;
  content_md: string | null;
  tags: string[] | null;
  folder_id: string | null;
  folder_path: string | null;
  is_manual_placement: boolean | null;
  metadata: unknown;
}

const hasIngest = (m: unknown) => !!m && typeof m === "object" && "ingest" in m && !!(m as { ingest?: unknown }).ingest;

/** Queues orphaned agent saves; returns how many were queued. */
export async function sweepOrphanItems(
  deps: Pick<ServerDeps, "clients" | "env" | "log" | "now">,
  queue: IngestQueue,
  o: SweepOptions = {},
): Promise<number> {
  const service = deps.clients.service();
  const cutoff = new Date(deps.now().getTime() - (o.minAgeMs ?? 2 * 60_000)).toISOString();
  const { data, error } = await service
    .from("knowledge_items")
    .select("id, user_id, type, content_md, tags, folder_id, folder_path, is_manual_placement, metadata")
    .eq("status", "inbox")
    .in("source_platform", SWEEP_PLATFORMS)
    .lt("created_at", cutoff)
    .order("created_at", { ascending: true })
    .limit(o.limit ?? 50);
  if (error) throw new Error(`sweep: ${error.message}`);
  const rows = ((data ?? []) as unknown as OrphanRow[]).filter((r) => !hasIngest(r.metadata) && r.content_md?.trim());

  const overBudget = new Map<string, boolean>();
  let queued = 0;
  for (const r of rows) {
    if (!overBudget.has(r.user_id)) {
      const b = await budgetStatus(deps, r.user_id).catch(() => null);
      overBudget.set(r.user_id, !!b?.exceeded);
    }
    if (overBudget.get(r.user_id)) continue;
    const ctx: AuthContext = { userId: r.user_id, mode: "api_token", client: service };
    // Marked first: the next sweep skips it even while the job waits in the queue.
    await updateItem(service, r.user_id, r.id, {
      metadata: mergeJson(r.metadata as never, { ingest: { state: "queued", source: "sweep" } }),
    });
    const manual = !!r.is_manual_placement && !!r.folder_id;
    await queue.enqueue(ctx, {
      itemId: r.id,
      kind: "enrich",
      input: {
        rawText: r.content_md ?? "",
        typeHint: r.type as never,
        manualTags: r.tags ?? [],
        ...(manual ? { targetFolderId: r.folder_id!, targetFolderPath: r.folder_path ?? undefined } : {}),
      },
      options: { enrichOnly: true },
    });
    queued++;
  }
  return queued;
}

/**
 * Entries left in "processing" (or a queued "inbox") whose job is gone or finished without a
 * result: a crash between job and item update, a pruned job. They get the error state, so the
 * Inbox offers "Retry processing" instead of a progress bar that never ends. Meetings are left
 * alone (a live meeting stays "processing" while it runs).
 */
export async function sweepStuckItems(
  deps: Pick<ServerDeps, "clients" | "log" | "now">,
  o: { minAgeMs?: number; limit?: number } = {},
): Promise<number> {
  const service = deps.clients.service();
  const cutoff = new Date(deps.now().getTime() - (o.minAgeMs ?? 3 * 3_600_000)).toISOString();
  const { data, error } = await service
    .from("knowledge_items")
    .select("id, user_id, status, metadata")
    .in("status", ["processing", "inbox"])
    .neq("type", "meeting")
    .lt("updated_at", cutoff)
    .order("updated_at", { ascending: true })
    .limit(o.limit ?? 50);
  if (error) throw new Error(`stuck sweep: ${error.message}`);
  const rows = (data ?? []) as unknown as { id: string; user_id: string; status: string; metadata: unknown }[];
  // Only entries that still wait for a result; a plain capture or a finished one is left as it is.
  const pending = (m: unknown) => {
    const s = (m as { ingest?: { state?: unknown } } | null)?.ingest?.state;
    return s === "queued" || s === "processing" || s === "retrying";
  };
  const candidates = rows.filter((r) => pending(r.metadata));
  if (!candidates.length) return 0;
  const { data: jobs } = await service
    .from("ingest_jobs")
    .select("item_id")
    .in("item_id", candidates.map((r) => r.id))
    .in("status", ["queued", "running"]);
  const live = new Set(((jobs ?? []) as { item_id: string | null }[]).map((j) => j.item_id));
  let n = 0;
  for (const r of candidates) {
    if (live.has(r.id)) continue;
    await updateItem(service, r.user_id, r.id, {
      status: "error",
      metadata: mergeJson(r.metadata as never, {
        ingest: { state: "error", error: "Processing stopped without a result", failed_at: deps.now().toISOString() },
      }),
    });
    n++;
  }
  return n;
}
