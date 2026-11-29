import { t } from "@/i18n";
import {
  DEFAULT_FOLDER_BY_TYPE,
  fileCandidate,
  formatBytes,
  insertOrMerge,
  isMissingFileMemory,
  matchSourceFiles,
  PROMOTE_AFTER_CITES,
  promotionType,
  sourceFileRef,
  type Json,
  type KortexClient,
  type SourceFileHit,
  type SourceFileSearchParams,
} from "@kortex/db";
import { badRequest, forbidden, notFound } from "../api-error";
import type { ServerDeps } from "../deps";
import { pluginsFor } from "../plugins/state";
import { ensureFolderPath, replaceChunks } from "../repo";

/*
 * The file memory on the server (docs/file-memory.md): search over kortex.source_files (the index
 * md-sync writes from the PC's source folders), promotion of a file to a normal entry when it is
 * touched (opened, pinned, cited repeatedly, referenced), and the evaluation request. The files stay
 * where they are: an entry only points at them (`metadata.original.ref`, e.g. `onedrive:Dokumente/a.pdf`).
 * A database without the file memory answers like an empty index, never with a 500.
 */

export const FILE_MEMORY_PLUGIN = "file-memory";

type Ctx = { client: KortexClient; userId: string };

/** True when the account runs the file memory (plugin file-memory with its connector local-folders). */
export async function fileMemoryOn(ctx: Ctx, now?: Date): Promise<boolean> {
  try {
    return (await pluginsFor(ctx, now)).enabled(FILE_MEMORY_PLUGIN);
  } catch {
    return false;
  }
}

/** A file hit as the APIs return it (search, copilot sources, MCP). */
export interface FileSearchResult {
  file_id: string;
  /** `onedrive:Dokumente/Police.pdf` */
  ref: string;
  source: string;
  path: string;
  name: string;
  ext: string;
  kind: string | null;
  description: string | null;
  size_bytes: number;
  mtime: string | null;
  tier: number;
  online_only: boolean;
  /** In a sensitive source folder: only name and date are known, and it never reaches a model. */
  sensitive: boolean;
  /** The entry this file became (promotion), else null. */
  item_id: string | null;
  folder_card_id: string | null;
  snippet: string;
  page_or_timestamp: string | null;
  score: number;
}

const oneLine = (s: string | null | undefined, max = 280) => {
  const plain = (s ?? "")
    .replace(/^(Dokument|Document|Typ|Type|Abschnitt|Section|Position|Location):.*$/gim, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
};

export function toFileResult(h: SourceFileHit): FileSearchResult {
  return {
    file_id: h.file_id,
    ref: h.ref,
    source: h.source,
    path: h.path,
    name: h.name,
    ext: h.ext,
    kind: h.kind,
    description: h.description,
    size_bytes: h.size_bytes,
    mtime: h.mtime,
    tier: h.tier,
    online_only: h.online_only,
    sensitive: h.sensitive,
    item_id: h.promoted_item_id,
    folder_card_id: h.folder_card_item_id,
    snippet: oneLine(h.chunk_text) || oneLine(h.description),
    page_or_timestamp: h.page_or_timestamp,
    score: h.score,
  };
}

/**
 * File hits for a query. Empty while the plugin is off or the database has no file memory; files
 * that already became an entry are left out when `skipPromoted` (the entry is found on its own).
 */
export async function searchSourceFiles(
  ctx: Ctx,
  p: SourceFileSearchParams & { skipPromoted?: boolean },
): Promise<FileSearchResult[]> {
  if (!(await fileMemoryOn(ctx))) return [];
  const hits = await matchSourceFiles(ctx.client, ctx.userId, p).catch(() => [] as SourceFileHit[]);
  return hits.filter((h) => !(p.skipPromoted && h.promoted_item_id)).map(toFileResult);
}

interface FileRow {
  id: string;
  source: string;
  path: string;
  name: string;
  ext: string;
  size_bytes: number;
  mtime: string | null;
  hash: string | null;
  kind: string | null;
  description: string | null;
  sensitive: boolean;
  promoted_item_id: string | null;
  cite_count: number;
}

const FILE_COLS = "id,source,path,name,ext,size_bytes,mtime,hash,kind,description,sensitive,promoted_item_id,cite_count";

async function loadFile(ctx: Ctx, fileId: string): Promise<FileRow | null> {
  const { data, error } = await ctx.client.from("source_files").select(FILE_COLS).eq("user_id", ctx.userId).eq("id", fileId).maybeSingle();
  if (error) {
    if (isMissingFileMemory(error)) return null;
    throw new Error(`load source file: ${error.message}`);
  }
  return (data as FileRow | null) ?? null;
}

/** Copilot citations of a file use this id (an entry has its uuid). */
export const FILE_SOURCE_PREFIX = "file:";
export const fileSourceId = (fileId: string) => `${FILE_SOURCE_PREFIX}${fileId}`;
/** The file id of a `file:<uuid>` source id, else null. */
export const fileIdOfSource = (id: string | null | undefined): string | null =>
  id && id.startsWith(FILE_SOURCE_PREFIX) ? id.slice(FILE_SOURCE_PREFIX.length) : null;

/** A file as a copilot source: where it lies, what it is, the best passage. */
export function fileContextText(f: FileSearchResult): string {
  const head = [`${t("File")}: \`${f.ref}\``, [f.kind, f.description].filter(Boolean).join(": "), f.mtime ? f.mtime.slice(0, 10) : null]
    .filter(Boolean)
    .join("\n");
  return [head, f.snippet && f.snippet !== f.description ? f.snippet : null].filter(Boolean).join("\n\n");
}

/** The text Kortex has of a file (its chunks), for the copilot's note_read. Never the file itself. */
export async function readSourceFileFor(ctx: Ctx, fileId: string): Promise<{ ok: true; title: string; content_md: string; ref: string } | { ok: false; error: string }> {
  const f = await loadFile(ctx, fileId).catch(() => null);
  if (!f) return { ok: false, error: t("File not found") };
  const ref = sourceFileRef(f.source, f.path) ?? `${f.source}:${f.path}`;
  if (f.sensitive) return { ok: false, error: t("This file lies in a sensitive folder and is not shared with the AI.") };
  const { data } = await ctx.client
    .from("source_file_chunks")
    .select("chunk_text")
    .eq("user_id", ctx.userId)
    .eq("file_id", fileId)
    .order("chunk_index", { ascending: true })
    .limit(200);
  const text = ((data ?? []) as Array<{ chunk_text: string }>).map((c) => c.chunk_text).join("\n\n").slice(0, 20_000);
  return { ok: true, title: f.name, ref, content_md: `${promotedMarkdown(f, ref)}${text ? `\n${text}\n` : ""}` };
}

export type PromotionReason = "opened" | "pinned" | "cited" | "referenced";

const stem = (name: string) => name.replace(/\.[^.]+$/, "") || name;

/** Clean Markdown of a promoted file: what it is and where the original lies. */
export function promotedMarkdown(f: Pick<FileRow, "name" | "ext" | "size_bytes" | "mtime" | "kind" | "description">, ref: string): string {
  const lines = [`# ${stem(f.name)}`, ""];
  if (f.description) lines.push(f.description.replace(/\s+/g, " ").trim(), "");
  lines.push(`- ${t("Original")}: \`${ref}\``);
  lines.push(`- ${[f.ext ? f.ext.toUpperCase() : null, formatBytes(f.size_bytes), f.mtime?.slice(0, 10) ?? null].filter(Boolean).join(" · ")}`);
  if (f.kind) lines.push(`- ${t("Kind")}: ${f.kind}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Makes a source file a normal typed entry (or finds the one it already is). The original stays in
 * its folder; the entry keeps the source-relative ref, and dedup.ts merges into an entry that already
 * has the same file (hash) or the same ref. The file's chunks (with their vectors) become the entry's.
 */
export async function promoteSourceFile(
  deps: Pick<ServerDeps, "now" | "uuid" | "log">,
  ctx: Ctx,
  fileId: string,
  reason: PromotionReason,
): Promise<{ item_id: string; created: boolean }> {
  const f = await loadFile(ctx, fileId);
  if (!f) throw notFound(t("File not found"));
  // Sensitive folders: only name and date are in Kortex, and no entry is made of them (an entry reaches the copilot).
  if (f.sensitive) throw forbidden(t("This file lies in a sensitive folder and is not shared with the AI."));
  if (f.promoted_item_id) {
    const { data } = await ctx.client.from("knowledge_items").select("id").eq("user_id", ctx.userId).eq("id", f.promoted_item_id).maybeSingle();
    if (data) return { item_id: f.promoted_item_id, created: false };
    // The entry was deleted: the file may become one again.
    await ctx.client.from("source_files").update({ promoted_item_id: null }).eq("user_id", ctx.userId).eq("id", f.id).eq("promoted_item_id", f.promoted_item_id);
  }
  const ref = sourceFileRef(f.source, f.path);
  if (!ref) throw badRequest(t("This file has no valid source reference"));
  const type = promotionType(f.ext, f.kind);
  const title = stem(f.name);
  const now = deps.now().toISOString();
  const folderPath = DEFAULT_FOLDER_BY_TYPE[type as keyof typeof DEFAULT_FOLDER_BY_TYPE] ?? "60_Documents";
  const folder = await ensureFolderPath(ctx.client, ctx.userId, folderPath).catch(() => null);
  const id = deps.uuid();
  const metadata = {
    original: { ref, hash: f.hash, size_bytes: f.size_bytes, mime_type: null, confirmed_at: null },
    original_name: f.name,
    file_memory: { file_id: f.id, promoted_at: now, reason },
    ...(f.kind ? { kind: f.kind } : {}),
  };
  const content = promotedMarkdown(f, ref);
  const res = await insertOrMerge(
    ctx.client,
    ctx.userId,
    {
      id,
      user_id: ctx.userId,
      type: type as never,
      title,
      slug: title.toLowerCase().replace(/[^a-z0-9äöüß]+/g, "-").replace(/^-+|-+$/g, "") || id,
      content_md: content,
      summary: f.description,
      source_platform: "file-memory",
      folder_path: folder?.folder_path ?? folderPath,
      folder_id: folder?.id ?? null,
      status: "processed",
      metadata: metadata as Json,
    },
    // Without a hash (tier 1: the bytes were never read) only the source path identifies the file.
    f.hash
      ? { ...fileCandidate({ type, title, hash: f.hash, sourceRef: ref, platform: "file-memory" }), appendContent: false }
      : { type, title, sourceRef: ref, platform: "file-memory", appendContent: false },
  );
  const created = !res.duplicate;
  // Claim the file for this entry, atomically: two touches at once (palette and citation) make one entry.
  const { data: claimed } = await ctx.client
    .from("source_files")
    .update({ promoted_item_id: res.id })
    .eq("user_id", ctx.userId)
    .eq("id", f.id)
    .is("promoted_item_id", null)
    .select("id");
  if (!claimed?.length) {
    const winner = (await loadFile(ctx, f.id))?.promoted_item_id ?? null;
    if (winner && winner !== res.id) {
      // Lost the race: our own new entry goes again, the winner's stays.
      if (created) await ctx.client.from("knowledge_items").delete().eq("user_id", ctx.userId).eq("id", res.id);
      return { item_id: winner, created: false };
    }
  }
  if (created) {
    const { data: chunks } = await ctx.client
      .from("source_file_chunks")
      .select("chunk_index,page_or_timestamp,chunk_text,embedding,metadata")
      .eq("user_id", ctx.userId)
      .eq("file_id", f.id)
      .order("chunk_index", { ascending: true })
      .limit(500);
    const rows = (chunks ?? []) as Array<{ chunk_index: number; page_or_timestamp: string | null; chunk_text: string; embedding: string | null; metadata: Json }>;
    if (rows.length)
      await replaceChunks(
        ctx.client,
        ctx.userId,
        id,
        rows.map((c) => ({
          item_id: id,
          user_id: ctx.userId,
          chunk_index: c.chunk_index,
          chunk_heading: null,
          page_or_timestamp: c.page_or_timestamp,
          chunk_text: c.chunk_text,
          embedding: c.embedding,
          metadata: c.metadata,
        })),
      ).catch((error: unknown) => deps.log.error("file memory: copying chunks failed", error));
  }
  return { item_id: res.id, created };
}

/** Asks md-sync to evaluate a file (tier 3) on its next pass, within the budget share. */
export async function requestFileEvaluation(ctx: Ctx, fileId: string, now: Date): Promise<boolean> {
  const { data, error } = await ctx.client
    .from("source_files")
    .update({ evaluate_requested_at: now.toISOString() })
    .eq("user_id", ctx.userId)
    .eq("id", fileId)
    .eq("sensitive", false)
    .select("id");
  if (error) {
    if (isMissingFileMemory(error)) return false;
    throw new Error(`request evaluation: ${error.message}`);
  }
  return (data ?? []).length > 0;
}

/**
 * Counts citations of files in copilot answers; a file cited PROMOTE_AFTER_CITES times becomes an
 * entry. Never throws (an answer is not held up by bookkeeping).
 */
export async function noteFileCitations(deps: Pick<ServerDeps, "now" | "uuid" | "log">, ctx: Ctx, fileIds: readonly string[]): Promise<string[]> {
  const promoted: string[] = [];
  for (const id of new Set(fileIds)) {
    try {
      const f = await loadFile(ctx, id);
      if (!f) continue;
      const count = (f.cite_count ?? 0) + 1;
      await ctx.client.from("source_files").update({ cite_count: count }).eq("user_id", ctx.userId).eq("id", id);
      if (count >= PROMOTE_AFTER_CITES && !f.promoted_item_id && !f.sensitive) {
        promoted.push((await promoteSourceFile(deps, ctx, id, "cited")).item_id);
      }
    } catch (error) {
      deps.log.error("file memory: citation bookkeeping failed", error);
    }
  }
  return promoted;
}
