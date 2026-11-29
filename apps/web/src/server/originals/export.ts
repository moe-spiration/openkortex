import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { originalStorageLocation, type KortexClient } from "@kortex/db";
import { SETTINGS_FILE, settingsSnapshot, vaultFiles, type SettingsFile } from "@kortex/md-sync/vault-file";
import type { SyncItem } from "@kortex/md-sync";

/*
 * "Als Ordner exportieren": the account as a folder in a zip, exactly like md-sync writes it (same paths,
 * same Markdown with frontmatter) plus the originals from Storage next to their entries. The zip is the
 * folder, so a fresh Kortex can be built from it (move test, packages/md-sync/src/move-test.ts).
 *
 * Streamed: the zip is written while it is downloaded (fflate Zip -> ReadableStream, with backpressure), the
 * originals are fetched a few at a time, and at most EXPORT_MAX_ORIGINAL_BYTES of originals go in. What is
 * left out is listed with its reason in `.kortex/export.json` (the last file of the zip): over the size
 * budget, not in Storage (pruned from the display cache: it is in the folder on the PC), a name taken twice.
 */

export const EXPORT_MAX_ORIGINAL_BYTES = 100 * 1024 * 1024;
const DOWNLOADS_AT_ONCE = 3;
/** Bytes the stream may buffer ahead of the download before the export waits. */
const BUFFER_BYTES = 8 * 1024 * 1024;
const PAGE = 500;

export type ExportSkipReason = "size_budget" | "not_in_storage" | "name_taken" | "not_this_account";

export interface ExportSkip {
  path: string;
  reason: ExportSkipReason;
}

export interface ExportSummary {
  entries: number;
  originals: number;
  skipped: ExportSkip[];
}

export interface VaultExport {
  stream: ReadableStream<Uint8Array>;
  entries: number;
  /** Resolves when the zip is complete (or rejects when it failed / the download was cancelled). */
  done: Promise<ExportSummary>;
}

type ExportItem = SyncItem & { file_storage_path?: string | null; file_mime_type?: string | null; file_size_bytes?: number | null };

export async function buildVaultExport(
  ctx: { client: KortexClient; userId: string },
  now: Date,
  maxOriginalBytes = EXPORT_MAX_ORIGINAL_BYTES,
): Promise<VaultExport> {
  const items: ExportItem[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await ctx.client
      .from("knowledge_items")
      .select("*")
      .eq("user_id", ctx.userId)
      .neq("status", "archived")
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    items.push(...((data ?? []) as unknown as ExportItem[]));
    if ((data?.length ?? 0) < PAGE) break;
  }
  const byId = new Map(items.map((i) => [i.id, i]));
  const files = vaultFiles(items, (i) => {
    const m = (i.metadata ?? {}) as Record<string, unknown>;
    return typeof m.original_file_name === "string" ? m.original_file_name : (i.file_storage_path?.split("/").pop() ?? null);
  });
  const settings = await ctx.client.from("user_settings").select("*").eq("user_id", ctx.userId).maybeSingle();
  const enc = new TextEncoder();

  let cancelled = false;
  let resolveDone!: (s: ExportSummary) => void;
  let rejectDone!: (e: unknown) => void;
  const done = new Promise<ExportSummary>((res, rej) => {
    resolveDone = res;
    rejectDone = rej;
  });
  done.catch(() => undefined); // the route may not wait for it

  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const zip = new Zip((err, chunk, final) => {
          if (cancelled) return;
          if (err) {
            controller.error(err);
            rejectDone(err);
            return;
          }
          controller.enqueue(chunk);
          if (final) controller.close();
        });
        const put = (path: string, bytes: Uint8Array, compress: boolean) => {
          const f = compress ? new ZipDeflate(path, { level: 6 }) : new ZipPassThrough(path);
          zip.add(f);
          f.push(bytes, true);
        };
        const room = async () => {
          while (!cancelled && (controller.desiredSize ?? 1) <= 0) await new Promise((r) => setTimeout(r, 20));
        };

        void (async () => {
          const taken = new Set<string>();
          const skipped: ExportSkip[] = [];
          let budget = maxOriginalBytes;
          let originals = 0;
          const jobs: { path: string; bucket: string; key: string; size: number | null }[] = [];
          for (const f of files) {
            put(f.path, enc.encode(f.text), true);
            taken.add(f.path.toLowerCase());
          }
          for (const f of files) {
            if (!f.originalPath) continue;
            const item = byId.get(f.id);
            const loc = originalStorageLocation(item?.file_storage_path, item?.file_mime_type);
            if (!loc) continue;
            if (!loc.key.startsWith(`${ctx.userId}/`)) {
              skipped.push({ path: f.originalPath, reason: "not_this_account" });
              continue;
            }
            const key = f.originalPath.toLowerCase();
            if (taken.has(key)) {
              skipped.push({ path: f.originalPath, reason: "name_taken" });
              continue;
            }
            taken.add(key);
            jobs.push({ path: f.originalPath, bucket: loc.bucket, key: loc.key, size: item?.file_size_bytes ?? null });
          }
          let next = 0;
          const worker = async () => {
            while (!cancelled && next < jobs.length) {
              const job = jobs[next++]!;
              // Known size over the budget: not even downloaded.
              if (job.size !== null && job.size > budget) {
                skipped.push({ path: job.path, reason: "size_budget" });
                continue;
              }
              if (job.size !== null) budget -= job.size;
              await room();
              const { data, error } = await ctx.client.storage.from(job.bucket).download(job.key);
              if (cancelled) return;
              if (error || !data) {
                if (job.size !== null) budget += job.size;
                skipped.push({ path: job.path, reason: "not_in_storage" });
                continue;
              }
              const bytes = new Uint8Array(await data.arrayBuffer());
              if (job.size === null) {
                if (bytes.byteLength > budget) {
                  skipped.push({ path: job.path, reason: "size_budget" });
                  continue;
                }
                budget -= bytes.byteLength;
              }
              // Already compressed formats are stored, not deflated again.
              put(job.path, bytes, false);
              originals++;
            }
          };
          await Promise.all(Array.from({ length: Math.min(DOWNLOADS_AT_ONCE, jobs.length) }, worker));
          if (cancelled) return;
          if (!settings.error && settings.data) {
            const file: SettingsFile = { version: 1, exported_at: now.toISOString(), settings: settingsSnapshot(settings.data as Record<string, unknown>) };
            put(SETTINGS_FILE, enc.encode(`${JSON.stringify(file, null, 2)}\n`), true);
          }
          skipped.sort((a, b) => a.path.localeCompare(b.path));
          const summary: ExportSummary = { entries: files.length, originals, skipped };
          put(".kortex/export.json", enc.encode(`${JSON.stringify({ version: 1, exported_at: now.toISOString(), ...summary }, null, 2)}\n`), true);
          zip.end();
          resolveDone(summary);
        })().catch((e: unknown) => {
          if (cancelled) return;
          controller.error(e);
          rejectDone(e);
        });
      },
      cancel() {
        cancelled = true;
        rejectDone(new Error("export cancelled"));
      },
    },
    { highWaterMark: BUFFER_BYTES, size: (chunk) => chunk.byteLength },
  );
  return { stream, entries: files.length, done };
}
