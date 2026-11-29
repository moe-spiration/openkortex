import { constants } from "node:fs";
import { copyFile, readdir, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import {
  hashFile,
} from "../originals-index";
import {
  isSensitiveSourceFolder,
  matchSourceFiles,
  placementQuery,
  proposeSourceFolder,
  type KortexClient,
  type SourceFileHit,
  type SourcePlacement,
} from "@kortex/db";
import { localFoldersSettings, parsePluginsState, resolveOne } from "@kortex/plugins";
import { exists } from "../fs-utils";

/*
 * Dropzone filing next to related files (file memory, plan bullet 6): which source folder of the PC holds the
 * files most like a dropped one, and the move into it. The original keeper (originals.ts) asks it once the
 * entry is ready: at or above `auto_place_threshold` the file goes there, below Kortex asks "Wohin?" with the
 * vault type folder and this folder. Only the dropped file is ever moved: existing files in a source folder
 * are never renamed, moved or overwritten (a taken name gets " (2)"). Undo moves it back to the dropzone.
 */

export interface SourcePlacer {
  /** The proposed folder for an entry, or null (plugin off, no source reachable, no related files). */
  propose(item: { title: string; metadata: unknown }, kind: string | null): Promise<SourcePlacement | null>;
  /** Absolute folder on this PC, or null when the source is not set up here. */
  folderAbs(source: string, folder: string): string | null;
}

export type PlacementSearch = (query: string) => Promise<Pick<SourceFileHit, "source" | "path" | "kind" | "score" | "sensitive">[]>;

export interface PlacerOptions {
  /** Source id -> root folder on this PC (KORTEX_SOURCES). */
  roots: Record<string, string>;
  /** user_settings row (plugins). */
  settings: () => Promise<Record<string, unknown> | null>;
  /** Full-text search over the file memory (no embedding, no AI cost). */
  search: PlacementSearch;
}

/** Folder of `rel` inside `root`, refusing anything that would leave the root. */
export function insideRoot(root: string, rel: string): string | null {
  const abs = path.resolve(root, ...rel.split("/").filter(Boolean));
  const r = path.resolve(root);
  return abs === r || abs.startsWith(r + path.sep) ? abs : null;
}

export class FileMemoryPlacer implements SourcePlacer {
  constructor(private readonly o: PlacerOptions) {}

  async propose(item: { title: string; metadata: unknown }, kind: string | null): Promise<SourcePlacement | null> {
    const state = parsePluginsState((await this.o.settings())?.plugins);
    const memory = resolveOne("file-memory", state);
    const folders = resolveOne("local-folders", state);
    if (!memory?.enabled || !folders?.enabled) return null;
    const lf = localFoldersSettings(folders.settings);
    const listed = lf.sources.map((s) => s.id);
    const sources = (listed.length ? listed : Object.keys(this.o.roots)).filter((id) => this.o.roots[id]);
    if (!sources.length) return null;
    const query = placementQuery(item);
    if (!query) return null;
    const hits = await this.o.search(query);
    const p = proposeSourceFolder(hits, { kind, sources });
    if (!p || isSensitiveSourceFolder(lf.sensitive, p.source, p.folder)) return null;
    return p;
  }

  folderAbs(source: string, folder: string): string | null {
    const root = this.o.roots[source];
    return root ? insideRoot(root, folder) : null;
  }
}

/** The search of the placer on the database (match_source_files, full text only). */
export const supabasePlacementSearch =
  (client: KortexClient, userId: string): PlacementSearch =>
  async (query) =>
    matchSourceFiles(client, userId, { queryText: query, matchCount: 30 }).catch(() => []);

/** File names in `dirAbs` (lower case), empty when it does not exist yet. */
export async function namesIn(dirAbs: string): Promise<Set<string>> {
  try {
    return new Set((await readdir(dirAbs)).map((n) => n.toLowerCase()));
  } catch {
    return new Set();
  }
}

/**
 * Moves one file to `toAbs`, never overwriting: a rename on the same volume, else copy (exclusive) +
 * hash check + remove the source (OneDrive and NAS often live on another drive than the vault).
 */
export async function moveNoOverwrite(fromAbs: string, toAbs: string): Promise<void> {
  if (await exists(toAbs)) throw new Error(`target exists: ${toAbs}`);
  try {
    await rename(fromAbs, toAbs);
    return;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
  }
  await copyFile(fromAbs, toAbs, constants.COPYFILE_EXCL);
  const [a, b] = await Promise.all([hashFile(fromAbs), hashFile(toAbs)]);
  const [sa, sb] = await Promise.all([stat(fromAbs), stat(toAbs)]);
  if (a !== b || sa.size !== sb.size) {
    await unlink(toAbs).catch(() => {});
    throw new Error(`copy differs: ${toAbs}`);
  }
  await unlink(fromAbs);
}
