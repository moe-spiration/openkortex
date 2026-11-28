import type { KortexClient } from "./client";
import { columnMissing, isMissingColumn, markColumnMissing } from "./missing-column";

/*
 * Sensitive folders and tags (plan 2026-11-25, section 3 point 5). An entry is sensitive when its
 * folder is marked (or lies below a marked folder) or one of its tags is marked (or lies below a
 * marked tag: "health" covers "health/doctor"). Sensitive entries get no embeddings and no model
 * call (summary, OCR, tags) and stay out of the agent's context, briefings, radar and insights.
 * The pure check is shared. The loader fails closed: only a database without the columns
 * (migration 20261128140000 not applied yet, error 42703/PGRST204) means "nothing is sensitive";
 * any other error throws, so the caller retries (ingest) or skips the AI work.
 */

export interface SensitiveSets {
  /** Folder paths marked sensitive. */
  folders: readonly string[];
  /** Tag names marked sensitive (lowercase). */
  tags: readonly string[];
}

export const NO_SENSITIVE: SensitiveSets = { folders: [], tags: [] };

const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** True when an entry with this folder and these tags is sensitive. */
export function isSensitive(item: { folder_path?: string | null; tags?: readonly string[] | null }, sets: SensitiveSets): boolean {
  if (!sets.folders.length && !sets.tags.length) return false;
  const folder = (item.folder_path ?? "").replace(/^\/+|\/+$/g, "");
  if (folder && sets.folders.some((f) => under(folder, f))) return true;
  const tags = (item.tags ?? []).map((t) => t.trim().toLowerCase().replace(/^#/, ""));
  return tags.some((t) => sets.tags.some((s) => under(t, s)));
}

/** True when this folder path is marked or lies below a marked folder. */
export const isSensitiveFolder = (folderPath: string, sets: SensitiveSets): boolean => isSensitive({ folder_path: folderPath }, sets);

/** Key of the negative cache (packages/db/src/missing-column.ts) for the two columns. */
export const SENSITIVE_COLUMN_KEY = "is_sensitive";

/**
 * The marked folders and tags of one user. A database without the columns has none; any other
 * error throws (fail closed).
 */
export async function loadSensitiveSets(client: KortexClient, userId: string): Promise<SensitiveSets> {
  if (columnMissing(SENSITIVE_COLUMN_KEY)) return NO_SENSITIVE;
  const [folders, tags] = await Promise.all([
    client.from("folders").select("folder_path").eq("user_id", userId).eq("is_sensitive", true).limit(500),
    client.from("tags").select("name").eq("user_id", userId).eq("is_sensitive", true).limit(500),
  ]);
  if (folders.error && !isMissingColumn(folders.error)) throw new Error(`load sensitive folders: ${folders.error.message}`);
  if (tags.error && !isMissingColumn(tags.error)) throw new Error(`load sensitive tags: ${tags.error.message}`);
  if (folders.error && tags.error) markColumnMissing(SENSITIVE_COLUMN_KEY);
  return {
    folders: ((folders.error ? [] : folders.data) ?? []).map((r) => String((r as { folder_path: string }).folder_path).replace(/^\/+|\/+$/g, "")).filter(Boolean),
    tags: ((tags.error ? [] : tags.data) ?? []).map((r) => String((r as { name: string }).name).trim().toLowerCase().replace(/^#/, "")).filter(Boolean),
  };
}
