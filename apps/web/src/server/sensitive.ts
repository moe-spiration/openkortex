import { SENSITIVE_COLUMN_KEY, forgetColumnMissing, isMissingColumn, isSensitive, loadSensitiveSets, type KortexClient, type SensitiveSets } from "@kortex/db";
import { t } from "@/i18n";
import { ensureFolderPath } from "./repo";

/*
 * Sensitive folders and tags on the server (packages/db/src/sensitive.ts has the rule). Every path
 * that sends an entry to a model asks here: ingest (no summary, OCR, tags or embeddings), the
 * copilot and agent context, briefing, radar and insights. The sets are cached per client object
 * (one request, one job) for a few seconds, because one answer asks several times.
 *
 * Fail closed: when the sets cannot be read (anything but a database without the columns), these
 * functions throw. Ingest then retries the entry, and the AI paths skip their work instead of
 * sending entries that might be sensitive. A failure is never cached.
 */

type Ctx = { client: KortexClient; userId: string };
const TTL_MS = 10_000;
let cache = new WeakMap<object, Map<string, { at: number; sets: Promise<SensitiveSets> }>>();

/** The user's sensitive folders and tags. Throws when they cannot be read (see above). */
export function sensitiveSets(ctx: Ctx, now = Date.now()): Promise<SensitiveSets> {
  let perClient = cache.get(ctx.client);
  if (!perClient) cache.set(ctx.client, (perClient = new Map()));
  const mine = perClient;
  const hit = mine.get(ctx.userId);
  if (hit && now - hit.at < TTL_MS) return hit.sets;
  const sets = loadSensitiveSets(ctx.client, ctx.userId);
  const entry = { at: now, sets };
  mine.set(ctx.userId, entry);
  sets.catch(() => {
    if (mine.get(ctx.userId) === entry) mine.delete(ctx.userId);
  });
  return sets;
}

/** Forget every cached set (after the user marked or unmarked a folder or tag). */
export const clearSensitiveCache = () => {
  cache = new WeakMap();
  forgetColumnMissing(SENSITIVE_COLUMN_KEY);
};

/** Drops the sensitive ones from a list of rows that carry folder_path (and tags when known). */
export async function withoutSensitive<T extends { folder_path?: string | null; tags?: readonly string[] | null }>(ctx: Ctx, rows: readonly T[]): Promise<T[]> {
  if (!rows.length) return [];
  const sets = await sensitiveSets(ctx);
  if (!sets.folders.length && !sets.tags.length) return [...rows];
  return rows.filter((r) => !isSensitive(r, sets));
}

/** Item ids among `ids` that are sensitive (looked up with their folder and tags). */
export async function sensitiveIds(ctx: Ctx, ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Set();
  const sets = await sensitiveSets(ctx);
  if (!sets.folders.length && !sets.tags.length) return new Set();
  const { data, error } = await ctx.client.from("knowledge_items").select("id,folder_path,tags").eq("user_id", ctx.userId).in("id", unique);
  if (error) throw new Error(`sensitive lookup: ${error.message}`);
  return new Set(((data ?? []) as { id: string; folder_path: string | null; tags: string[] | null }[]).filter((r) => isSensitive(r, sets)).map((r) => r.id));
}

export { isSensitive };

const missingColumn = isMissingColumn;
const notYet = () => new Error(t("Sensitive folders and tags work once the database is updated."));

/**
 * Drops the search vectors of the entries a new mark covers: they were made by a model call and
 * would let the copilot find the entry by meaning. The entries themselves, their text and the
 * user's own full-text search stay untouched.
 */
async function dropChunks(ctx: Ctx, sets: SensitiveSets): Promise<number> {
  const ids: string[] = [];
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await ctx.client.from("knowledge_items").select("id,folder_path,tags").eq("user_id", ctx.userId).order("id").range(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as { id: string; folder_path: string | null; tags: string[] | null }[];
    ids.push(...rows.filter((r) => isSensitive(r, sets)).map((r) => r.id));
    if (rows.length < 1000) break;
  }
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await ctx.client.from("item_chunks").delete().eq("user_id", ctx.userId).in("item_id", ids.slice(i, i + 200));
    if (error) throw new Error(error.message);
  }
  return ids.length;
}

/** Marks a folder (and its subfolders) sensitive or not. The folder row is created when missing. */
export async function setFolderSensitive(ctx: Ctx, path: string, on: boolean): Promise<{ path: string; affected: number }> {
  const folder = await ensureFolderPath(ctx.client, ctx.userId, path);
  const { error } = await ctx.client.from("folders").update({ is_sensitive: on }).eq("user_id", ctx.userId).eq("folder_path", folder.folder_path);
  if (missingColumn(error)) throw notYet();
  if (error) throw new Error(error.message);
  clearSensitiveCache();
  const affected = on ? await dropChunks(ctx, { folders: [folder.folder_path], tags: [] }) : 0;
  return { path: folder.folder_path, affected };
}

/** Marks a tag (and its subtags) sensitive or not. The tag row is created when missing. */
export async function setTagSensitive(ctx: Ctx, name: string, on: boolean): Promise<{ name: string; affected: number }> {
  const tag = name.trim().replace(/^#/, "");
  if (!tag) throw new Error(t("Tag not found"));
  const { error } = await ctx.client.from("tags").upsert({ user_id: ctx.userId, name: tag, is_sensitive: on }, { onConflict: "user_id,name" });
  if (missingColumn(error)) throw notYet();
  if (error) throw new Error(error.message);
  clearSensitiveCache();
  const affected = on ? await dropChunks(ctx, { folders: [], tags: [tag.toLowerCase()] }) : 0;
  return { name: tag, affected };
}
