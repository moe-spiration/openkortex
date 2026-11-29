import { isMissingFileMemory, type Json, type KortexClient, type SourceFileRecord } from "@kortex/db";

/*
 * The cloud side of the file memory (scanner.ts): kortex.source_files and source_file_chunks, plus
 * the folder cards (knowledge_items of type folder_card). Every call is scoped to one user. A
 * database without the file memory (migration 20261128400400 not applied yet) raises
 * FileMemoryMissingError, so the scanner pauses instead of failing every pass.
 */

export class FileMemoryMissingError extends Error {
  override name = "FileMemoryMissingError";
}

/** A row of the index as the scanner compares it. */
export interface IndexedFile {
  id: string;
  path: string;
  folder: string;
  name: string;
  ext: string;
  size_bytes: number;
  mtime: string | null;
  tier: number;
  hash: string | null;
  kind: string | null;
  description: string | null;
  online_only: boolean;
  sensitive: boolean;
  text_indexed_at: string | null;
  folder_card_item_id: string | null;
  evaluate_requested_at: string | null;
  tidy: Json | null;
  /** The entry this file became (its `original.ref` follows a confirmed rename). */
  promoted_item_id?: string | null;
}

export const INDEXED_FILE_COLUMNS =
  "id,path,folder,name,ext,size_bytes,mtime,tier,hash,kind,description,online_only,sensitive,text_indexed_at,folder_card_item_id,evaluate_requested_at,tidy,promoted_item_id";

export interface FileChunk {
  chunk_index: number;
  page_or_timestamp: string | null;
  chunk_text: string;
}

export interface FilePatch {
  path?: string;
  folder?: string;
  name?: string;
  ext?: string;
  hash?: string | null;
  tier?: number;
  kind?: string | null;
  description?: string | null;
  text_indexed_at?: string | null;
  folder_card_item_id?: string | null;
  evaluate_requested_at?: string | null;
  tidy?: Json | null;
  indexed_at?: string;
}

export interface CardRow {
  id: string;
  content_md: string;
  status: string;
}

/** A folder card as the cleanup sees it. */
export interface CardRef {
  id: string;
  folder_ref: string | null;
  status: string;
}

export interface NewCard {
  title: string;
  folder_path: string;
  folder_id: string | null;
  content_md: string;
  metadata: { [key: string]: Json };
}

export interface FileIndexRemote {
  readonly userId: string;
  /** Rows of the last upsert that failed one by one and were skipped. */
  readonly lastSkipped?: readonly { path: string; error: string }[];
  /** Every indexed file of one source (paged; tens of thousands are fine). */
  listFiles(source: string): Promise<IndexedFile[]>;
  /** Inserts or updates by (source, path); returns the ids by path. */
  upsertFiles(rows: readonly SourceFileRecord[]): Promise<Map<string, string>>;
  patchFile(id: string, patch: FilePatch): Promise<void>;
  /** Index rows only (a derived cache): the files themselves are never touched. */
  deleteFiles(ids: readonly string[]): Promise<void>;
  replaceChunks(fileId: string, chunks: readonly FileChunk[]): Promise<void>;
  /** Text of a file's chunks in order (tier 3 reads it instead of the file). */
  chunkText(fileId: string): Promise<string>;
  findCard(folderRef: string): Promise<CardRow | null>;
  insertCard(card: NewCard): Promise<string>;
  updateCard(id: string, contentMd: string): Promise<void>;
  setFolderCard(fileIds: readonly string[], cardId: string): Promise<void>;
  ensureFolder(folderPath: string): Promise<string | null>;
  getUserSettings(): Promise<Record<string, unknown> | null>;
  /** Every folder card (not deleted) with its folder reference. */
  listCards(): Promise<CardRef[]>;
  /** A card whose folder is gone or no longer qualifies: archived (the user's notes stay). */
  archiveCard(id: string): Promise<void>;
  /** Files whose chunks still wait for a vector (a re-queue after a failed or partial embedding). */
  filesWithoutEmbeddings(limit: number): Promise<string[]>;
  /** The promoted entry follows a confirmed rename of its file: `metadata.original.ref`. */
  setOriginalRef(itemId: string, ref: string): Promise<void>;
}

/** Rows that failed even one by one in an upsert (logged by the caller, skipped). */
export interface UpsertResult {
  ids: Map<string, string>;
  skipped: { path: string; error: string }[];
}

const PAGE = 1000;
const BATCH = 500;
/** Ids per `.in(...)` filter: the list goes into the URL, so it stays short. */
const IN_CHUNK = 100;

const fail = (what: string, error: { code?: string; message?: string } | null): never => {
  if (isMissingFileMemory(error)) throw new FileMemoryMissingError(`file memory missing in the database (${what})`);
  throw new Error(`${what}: ${error?.message ?? "unknown error"}`);
};

/** kortex.* with the user's JWT (token mode, RLS) or the service role (filtered by user_id). */
export class SupabaseFileIndexStore implements FileIndexRemote {
  constructor(
    private readonly client: KortexClient,
    readonly userId: string,
  ) {}

  async listFiles(source: string): Promise<IndexedFile[]> {
    const out: IndexedFile[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.client
        .from("source_files")
        .select(INDEXED_FILE_COLUMNS)
        .eq("user_id", this.userId)
        .eq("source", source)
        .order("path", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) fail("list source files", error);
      const rows = (data ?? []) as unknown as IndexedFile[];
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
  }

  /** Last upsert's rows that failed one by one (the scanner logs and skips them). */
  lastSkipped: { path: string; error: string }[] = [];

  async upsertFiles(rows: readonly SourceFileRecord[]): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    const now = new Date().toISOString();
    this.lastSkipped = [];
    const put = async (batch: Record<string, unknown>[]) =>
      this.client.from("source_files").upsert(batch as never, { onConflict: "user_id,source,path" }).select("id,path");
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH).map((r) => ({ ...r, exif: r.exif as Json, user_id: this.userId, indexed_at: now }));
      const { data, error } = await put(batch);
      if (error) {
        if (isMissingFileMemory(error)) fail("upsert source files", error);
        // One bad row (an odd name, a value out of range) must not stop the whole walk: row by row, skip the bad ones.
        for (const row of batch) {
          const one = await put([row]);
          if (one.error) {
            if (isMissingFileMemory(one.error)) fail("upsert source files", one.error);
            this.lastSkipped.push({ path: String(row.path).slice(0, 200), error: one.error.message });
            continue;
          }
          for (const r of (one.data ?? []) as Array<{ id: string; path: string }>) ids.set(r.path, r.id);
        }
        continue;
      }
      for (const r of (data ?? []) as Array<{ id: string; path: string }>) ids.set(r.path, r.id);
    }
    return ids;
  }

  async patchFile(id: string, patch: FilePatch): Promise<void> {
    const { error } = await this.client.from("source_files").update(patch).eq("user_id", this.userId).eq("id", id);
    if (error) fail("update source file", error);
  }

  async deleteFiles(ids: readonly string[]): Promise<void> {
    for (let i = 0; i < ids.length; i += IN_CHUNK) {
      const { error } = await this.client.from("source_files").delete().eq("user_id", this.userId).in("id", ids.slice(i, i + IN_CHUNK));
      if (error) fail("delete source files", error);
    }
  }

  async replaceChunks(fileId: string, chunks: readonly FileChunk[]): Promise<void> {
    const del = await this.client.from("source_file_chunks").delete().eq("user_id", this.userId).eq("file_id", fileId);
    if (del.error) fail("delete chunks", del.error);
    for (let i = 0; i < chunks.length; i += 100) {
      const { error } = await this.client
        .from("source_file_chunks")
        .insert(chunks.slice(i, i + 100).map((c) => ({ ...c, file_id: fileId, user_id: this.userId })));
      if (error) fail("insert chunks", error);
    }
  }

  async chunkText(fileId: string): Promise<string> {
    const { data, error } = await this.client
      .from("source_file_chunks")
      .select("chunk_text")
      .eq("user_id", this.userId)
      .eq("file_id", fileId)
      .order("chunk_index", { ascending: true })
      .limit(200);
    if (error) fail("read chunks", error);
    return ((data ?? []) as Array<{ chunk_text: string }>).map((c) => c.chunk_text).join("\n\n");
  }

  async findCard(folderRef: string): Promise<CardRow | null> {
    const { data, error } = await this.client
      .from("knowledge_items")
      .select("id,content_md,status")
      .eq("user_id", this.userId)
      .eq("type", "folder_card")
      .contains("metadata", { folder_ref: folderRef } as never)
      .order("created_at", { ascending: true })
      .limit(1);
    if (error) fail("find folder card", error);
    const row = (data ?? [])[0] as CardRow | undefined;
    return row ?? null;
  }

  async insertCard(card: NewCard): Promise<string> {
    const { data, error } = await this.client
      .from("knowledge_items")
      .insert({
        user_id: this.userId,
        type: "folder_card",
        title: card.title,
        slug: card.title,
        content_md: card.content_md,
        folder_path: card.folder_path,
        folder_id: card.folder_id,
        source_platform: "file-memory",
        status: "processed",
        is_manual_placement: true,
        metadata: card.metadata,
      })
      .select("id")
      .single();
    if (error) fail("insert folder card", error);
    return (data as { id: string }).id;
  }

  async updateCard(id: string, contentMd: string): Promise<void> {
    const { error } = await this.client.from("knowledge_items").update({ content_md: contentMd }).eq("user_id", this.userId).eq("id", id);
    if (error) fail("update folder card", error);
  }

  async setFolderCard(fileIds: readonly string[], cardId: string): Promise<void> {
    for (let i = 0; i < fileIds.length; i += IN_CHUNK) {
      const { error } = await this.client
        .from("source_files")
        .update({ folder_card_item_id: cardId })
        .eq("user_id", this.userId)
        .in("id", fileIds.slice(i, i + IN_CHUNK));
      if (error) fail("link folder card", error);
    }
  }

  async ensureFolder(folderPath: string): Promise<string | null> {
    let parentId: string | null = null;
    let current = "";
    for (const segment of folderPath.split("/").filter(Boolean)) {
      current = current ? `${current}/${segment}` : segment;
      const found = await this.client.from("folders").select("id").eq("user_id", this.userId).eq("folder_path", current).maybeSingle();
      if (found.error) throw new Error(`folder lookup: ${found.error.message}`);
      if (found.data) {
        parentId = (found.data as { id: string }).id;
        continue;
      }
      const slug = segment.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "folder";
      const { data, error } = await this.client
        .from("folders")
        .insert({ user_id: this.userId, parent_id: parentId, name: segment, slug, folder_path: current, icon: "folder" })
        .select("id")
        .single();
      if (error?.code === "23505") {
        const raced = await this.client.from("folders").select("id").eq("user_id", this.userId).eq("folder_path", current).maybeSingle();
        parentId = (raced.data as { id: string } | null)?.id ?? null;
        continue;
      }
      if (error) throw new Error(`create folder: ${error.message}`);
      parentId = (data as { id: string }).id;
    }
    return parentId;
  }

  async getUserSettings(): Promise<Record<string, unknown> | null> {
    const { data, error } = await this.client.from("user_settings").select("*").eq("user_id", this.userId).maybeSingle();
    if (error) return null;
    return (data as Record<string, unknown> | null) ?? null;
  }

  async listCards(): Promise<CardRef[]> {
    const out: CardRef[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.client
        .from("knowledge_items")
        .select("id,status,metadata")
        .eq("user_id", this.userId)
        .eq("type", "folder_card")
        .order("created_at", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) fail("list folder cards", error);
      const rows = (data ?? []) as Array<{ id: string; status: string; metadata: { folder_ref?: unknown } | null }>;
      for (const r of rows) out.push({ id: r.id, status: r.status, folder_ref: typeof r.metadata?.folder_ref === "string" ? r.metadata.folder_ref : null });
      if (rows.length < PAGE) return out;
    }
  }

  async archiveCard(id: string): Promise<void> {
    const { error } = await this.client.from("knowledge_items").update({ status: "archived" }).eq("user_id", this.userId).eq("id", id).eq("type", "folder_card");
    if (error) fail("archive folder card", error);
  }

  async filesWithoutEmbeddings(limit: number): Promise<string[]> {
    const { data, error } = await this.client.from("source_file_chunks").select("file_id").eq("user_id", this.userId).is("embedding", null).limit(Math.max(1, limit * 4));
    if (error) fail("chunks without vectors", error);
    return [...new Set(((data ?? []) as Array<{ file_id: string }>).map((r) => r.file_id))].slice(0, limit);
  }

  async setOriginalRef(itemId: string, ref: string): Promise<void> {
    const { data, error } = await this.client.from("knowledge_items").select("metadata").eq("user_id", this.userId).eq("id", itemId).maybeSingle();
    if (error || !data) return;
    const meta = ((data as { metadata: unknown }).metadata ?? {}) as Record<string, Json>;
    const original = (meta.original && typeof meta.original === "object" && !Array.isArray(meta.original) ? meta.original : {}) as Record<string, Json>;
    await this.client.from("knowledge_items").update({ metadata: { ...meta, original: { ...original, ref } } }).eq("user_id", this.userId).eq("id", itemId);
  }
}
