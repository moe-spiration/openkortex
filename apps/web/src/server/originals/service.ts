import { t } from "@/i18n";
import {
  keptDuplicates,
  originalOf,
  originalStorageLocation,
  planDisplayCache,
  recentFilings,
  refFileName,
  vaultOptionsOf,
  withDuplicateDeleteRequest,
  withFilingRequest,
  type CachedOriginal,
  type FilingRecord,
  type Json,
  type KortexClient,
} from "@kortex/db";
import { ensureFolderPath } from "../repo";
import { folderOfRef, proposalRef } from "@/lib/originals/filing-view";

/*
 * Originals in the folder, web side ("Ein Ordner, eine Wahrheit", docs/dropzone.md):
 * - open an original (signed URL from the display cache, or ask the PC for it when Storage pruned it),
 * - the filing requests md-sync carries out ("Rückgängig", "Wohin?" answered, delete a kept copy),
 * - "Heute": what was filed recently and which copies wait for a decision,
 * - the display cache job (hourly with the digest cron): prunes confirmed originals from Storage.
 * Every path tolerates a database without kortex.original_cache / vault_options (migration
 * 20261128100000 not applied yet): then nothing is tracked and nothing is pruned.
 */

export interface Ctx {
  client: KortexClient;
  userId: string;
}

export const ORIGINAL_URL_SECONDS = 15 * 60;

export type OriginalLink =
  | { state: "ready"; url: string; name: string; mimeType: string | null; expiresAt: string }
  /** Storage pruned it (or it only lives on the PC): md-sync uploads it on the next sync. */
  | { state: "requested"; name: string }
  | { state: "none" };

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Asks the md-sync daemons of the user for a sync now (best effort: no daemon is fine). */
async function pokeSync(ctx: Ctx, now: Date): Promise<void> {
  await ctx.client.from("sync_status").update({ sync_requested_at: now.toISOString() }).eq("user_id", ctx.userId);
}

export async function openOriginal(ctx: Ctx, itemId: string, now: Date): Promise<OriginalLink> {
  const { data: row, error } = await ctx.client
    .from("knowledge_items")
    .select("id,title,file_storage_path,file_mime_type,metadata")
    .eq("user_id", ctx.userId)
    .eq("id", itemId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) throw new Error(t("Entry not found"));
  const meta = obj(row.metadata);
  const original = originalOf(meta);
  const name =
    (original && refFileName(original.ref)) ||
    (typeof meta.original_file_name === "string" ? meta.original_file_name : null) ||
    (row.file_storage_path ? row.file_storage_path.split("/").pop() ?? row.title : row.title);
  if (!row.file_storage_path && !original) return { state: "none" };

  const cache = await ctx.client.from("original_cache").select("state").eq("user_id", ctx.userId).eq("item_id", itemId).maybeSingle();
  const tracked = !cache.error;
  const pruned = cache.data?.state === "pruned" || cache.data?.state === "requested";
  const loc = originalStorageLocation(row.file_storage_path, row.file_mime_type);
  if (loc && !loc.key.startsWith(`${ctx.userId}/`)) throw new Error(t("File does not belong to this account"));

  if (loc && !pruned) {
    const signed = await ctx.client.storage.from(loc.bucket).createSignedUrl(loc.key, ORIGINAL_URL_SECONDS);
    if (!signed.error && signed.data?.signedUrl) {
      if (tracked)
        await ctx.client
          .from("original_cache")
          .upsert({ item_id: itemId, user_id: ctx.userId, state: "cached", opened_at: now.toISOString(), updated_at: now.toISOString() }, { onConflict: "item_id" });
      return {
        state: "ready",
        url: signed.data.signedUrl,
        name,
        mimeType: row.file_mime_type,
        expiresAt: new Date(now.getTime() + ORIGINAL_URL_SECONDS * 1000).toISOString(),
      };
    }
  }
  // Not in Storage (pruned, or never uploaded): only a PC with the folder can bring it back.
  if (!tracked || !original?.confirmed_at) return { state: "none" };
  const { error: reqError } = await ctx.client
    .from("original_cache")
    // Opened now: once it is back, the display cache keeps it as recently used.
    .upsert(
      { item_id: itemId, user_id: ctx.userId, state: "requested", requested_at: now.toISOString(), opened_at: now.toISOString(), updated_at: now.toISOString() },
      { onConflict: "item_id" },
    );
  if (reqError) return { state: "none" };
  await pokeSync(ctx, now);
  return { state: "requested", name };
}

export type FilingAction = "undo" | "place";

/** "Rückgängig" or "Hier ablegen" (answer to "Wohin?", optionally into another folder). md-sync does the move. */
export async function requestFiling(ctx: Ctx, itemId: string, action: FilingAction, now: Date, folderPath?: string, target?: "vault" | "source"): Promise<void> {
  const { data: row, error } = await ctx.client.from("knowledge_items").select("metadata").eq("user_id", ctx.userId).eq("id", itemId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) throw new Error(t("Entry not found"));
  const metadata = withFilingRequest(row.metadata, action, now, target);
  if (!metadata) throw new Error(action === "undo" ? t("There is nothing to undo") : t("This file is not waiting for a folder"));
  const patch: { metadata: Json; is_manual_placement?: boolean; folder_id?: string; folder_path?: string } = { metadata: metadata as Json };
  // Next to the related files in a source folder: the entry itself stays where it is.
  if (action === "place" && target !== "source") {
    patch.is_manual_placement = true;
    if (folderPath) {
      const folder = await ensureFolderPath(ctx.client, ctx.userId, folderPath);
      patch.folder_id = folder.id;
      patch.folder_path = folder.folder_path;
    }
  }
  const { error: saveError } = await ctx.client.from("knowledge_items").update(patch).eq("user_id", ctx.userId).eq("id", itemId);
  if (saveError) throw new Error(saveError.message);
  await pokeSync(ctx, now);
}

/** "Löschen" on a kept copy in "Heute": md-sync moves it into `.kortex/trash/` (recoverable). */
export async function requestDuplicateDeletion(ctx: Ctx, itemId: string, ref: string, now: Date): Promise<void> {
  const { data: row, error } = await ctx.client.from("knowledge_items").select("metadata").eq("user_id", ctx.userId).eq("id", itemId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) throw new Error(t("Entry not found"));
  const metadata = withDuplicateDeleteRequest(row.metadata, ref);
  if (!metadata) throw new Error(t("This copy is gone already"));
  const { error: saveError } = await ctx.client.from("knowledge_items").update({ metadata: metadata as Json }).eq("user_id", ctx.userId).eq("id", itemId);
  if (saveError) throw new Error(saveError.message);
  await pokeSync(ctx, now);
}

export interface FiledEntry {
  id: string;
  title: string;
  folderPath: string;
  state: FilingRecord["state"];
  by: FilingRecord["by"];
  at: string;
  /** File names (no path) for "abgelegt von … nach …". */
  fromName: string | null;
  toName: string | null;
  toFolder: string | null;
  requested: FilingAction | null;
  /** File memory: the source folder "Wohin?" offers next to the vault. */
  proposal: string | null;
}

export interface KeptCopy {
  id: string;
  title: string;
  ref: string;
  name: string;
  at: string;
}

export interface FiledToday {
  filings: FiledEntry[];
  copies: KeptCopy[];
}


/** "Heute": filings of the last `days` days, newest first, plus the kept copies awaiting a decision. */
export async function loadFiledToday(ctx: Ctx, now: Date, days = 7): Promise<FiledToday> {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const { data, error } = await ctx.client
    .from("knowledge_items")
    .select("id,title,folder_path,metadata")
    .eq("user_id", ctx.userId)
    .neq("status", "archived")
    .or("metadata->filing.not.is.null,metadata->duplicates.not.is.null")
    .gte("updated_at", since)
    .order("updated_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  return {
    filings: recentFilings(rows, now, days)
      .slice(0, 30)
      .map((r) => ({
        id: r.id,
        title: r.title,
        folderPath: r.folder_path,
        state: r.filing.state,
        by: r.filing.by,
        at: r.filing.at,
        fromName: refFileName(r.filing.from),
        toName: refFileName(r.filing.to),
        toFolder: folderOfRef(r.filing.to),
        requested: r.filing.request?.action ?? null,
        proposal: proposalRef(r.filing.proposal),
      })),
    copies: keptDuplicates(rows)
      .slice(0, 30)
      .map((r) => ({ id: r.id, title: r.title, ref: r.copy.ref, name: r.copy.name, at: r.copy.at })),
  };
}

// --- display cache job --------------------------------------------------------------------------

export interface PruneResult {
  users: number;
  pruned: number;
  skipped?: string;
}

const PAGE = 1000;
const MAX_PRUNE_PER_RUN = 500;

/**
 * Removes confirmed originals from Storage that the display cache no longer keeps (vault_options.display_cache,
 * planDisplayCache). Service role, all users. Never runs without kortex.original_cache (without it a pruned file
 * could not be asked for). A copy goes only when md-sync confirmed the original, found the same bytes in the
 * folder within the last days and checked that Storage holds them too (`prunable`): it is never the only copy.
 */
export async function pruneDisplayCache(svc: KortexClient, now: Date): Promise<PruneResult> {
  const settings = await svc.from("user_settings").select("user_id,vault_options");
  if (settings.error) return { users: 0, pruned: 0, skipped: "vault_options missing" };
  const probe = await svc.from("original_cache").select("item_id").limit(1);
  if (probe.error) return { users: 0, pruned: 0, skipped: "original_cache missing" };
  let pruned = 0;
  let users = 0;
  for (const s of settings.data ?? []) {
    const options = vaultOptionsOf(s.vault_options).display_cache;
    if (!options.enabled || pruned >= MAX_PRUNE_PER_RUN) continue;
    users++;
    const items: (CachedOriginal & { path: string; mime: string | null })[] = [];
    const cache = new Map<
      string,
      { state: string; opened_at: string | null; verified_at: string | null; verified_hash: string | null; storage_hash: string | null }
    >();
    const rows = await svc.from("original_cache").select("item_id,state,opened_at,verified_at,verified_hash,storage_hash").eq("user_id", s.user_id);
    if (rows.error) continue;
    for (const r of rows.data ?? []) cache.set(r.item_id, r);
    for (let from = 0; ; from += PAGE) {
      const page = await svc
        .from("knowledge_items")
        .select("id,created_at,file_storage_path,file_mime_type,file_size_bytes,metadata")
        .eq("user_id", s.user_id)
        .not("file_storage_path", "is", null)
        .order("id")
        .range(from, from + PAGE - 1);
      if (page.error) break;
      for (const r of page.data ?? []) {
        const c = cache.get(r.id);
        const o = originalOf(r.metadata);
        items.push({
          id: r.id,
          path: r.file_storage_path ?? "",
          mime: r.file_mime_type ?? null,
          created_at: r.created_at,
          size_bytes: r.file_size_bytes ?? 0,
          confirmed_at: o?.confirmed_at ?? null,
          original_hash: o?.hash ?? null,
          storage_hash: c?.storage_hash ?? null,
          verified_hash: c?.verified_hash ?? null,
          verified_at: c?.verified_at ?? null,
          opened_at: c?.opened_at ?? null,
          pruned: c?.state === "pruned" || c?.state === "requested",
        });
      }
      if ((page.data?.length ?? 0) < PAGE) break;
    }
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const id of planDisplayCache(items, options, now)) {
      if (pruned >= MAX_PRUNE_PER_RUN) break;
      const item = byId.get(id);
      const loc = item ? originalStorageLocation(item.path, item.mime) : null;
      if (!item || !loc || !loc.key.startsWith(`${s.user_id}/`)) continue;
      // Mark first: a crash in between leaves a "pruned" row for a file that is still there (harmless:
      // opening it asks the PC once), never a removed file that nobody can ask for.
      const mark = await svc
        .from("original_cache")
        .upsert(
          { item_id: id, user_id: s.user_id, state: "pruned", size_bytes: item.size_bytes, pruned_at: now.toISOString(), updated_at: now.toISOString() },
          { onConflict: "item_id" },
        );
      if (mark.error) continue;
      const removed = await svc.storage.from(loc.bucket).remove([loc.key]);
      // Not removed (or not found in that bucket): the copy is still there, so the row says so again.
      if (removed.error || !(removed.data ?? []).length) {
        await svc
          .from("original_cache")
          .update({ state: "cached", pruned_at: null, updated_at: now.toISOString() })
          .eq("item_id", id)
          .eq("user_id", s.user_id);
        continue;
      }
      pruned++;
    }
  }
  return { users, pruned };
}
