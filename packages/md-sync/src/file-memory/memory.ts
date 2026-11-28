import { randomUUID } from "node:crypto";
import type { SourceFileRecord } from "@kortex/db";
import { FileMemoryMissingError, type CardRef, type CardRow, type FileChunk, type FileIndexRemote, type FilePatch, type IndexedFile, type NewCard } from "./store";

/** In-memory file index for tests (and a dry run): same contract as SupabaseFileIndexStore. */
export class InMemoryFileIndexStore implements FileIndexRemote {
  readonly files = new Map<string, IndexedFile & { source: string }>();
  readonly chunks = new Map<string, FileChunk[]>();
  readonly cards = new Map<string, CardRow & NewCard>();
  readonly folders = new Map<string, string>();
  /** Chunks without a vector yet (file ids); `embed` in the tests clears them. */
  readonly unembedded = new Set<string>();
  /** original.ref of promoted entries (tests). */
  readonly originalRefs = new Map<string, string>();
  /** Paths whose upsert fails (tests of the row-by-row retry). */
  readonly badPaths = new Set<string>();
  lastSkipped: { path: string; error: string }[] = [];
  settings: Record<string, unknown> | null = null;
  /** Simulates a database without the file memory migration. */
  missing = false;
  upserts = 0;

  constructor(readonly userId = "11111111-2222-4333-8444-555555555555") {}

  private check() {
    if (this.missing) throw new FileMemoryMissingError("file memory missing in the database (test)");
  }

  async listFiles(source: string): Promise<IndexedFile[]> {
    this.check();
    return [...this.files.values()].filter((f) => f.source === source).sort((a, b) => a.path.localeCompare(b.path)).map((f) => ({ ...f }));
  }

  async upsertFiles(rows: readonly SourceFileRecord[]): Promise<Map<string, string>> {
    this.check();
    const ids = new Map<string, string>();
    this.lastSkipped = [];
    for (const r of rows) {
      if (this.badPaths.has(r.path)) {
        this.lastSkipped.push({ path: r.path, error: "bad row" });
        continue;
      }
      this.upserts++;
      const old = [...this.files.values()].find((f) => f.source === r.source && f.path === r.path);
      const id = old?.id ?? randomUUID();
      this.files.set(id, {
        folder_card_item_id: null,
        evaluate_requested_at: null,
        tidy: null,
        ...old,
        ...r,
        kind: r.kind ?? null,
        description: r.description ?? null,
        text_indexed_at: r.text_indexed_at ?? null,
        id,
      });
      ids.set(r.path, id);
    }
    return ids;
  }

  async patchFile(id: string, patch: FilePatch): Promise<void> {
    this.check();
    const f = this.files.get(id);
    if (f) this.files.set(id, { ...f, ...patch } as IndexedFile & { source: string });
  }

  async deleteFiles(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      this.files.delete(id);
      this.chunks.delete(id);
    }
  }

  async replaceChunks(fileId: string, chunks: readonly FileChunk[]): Promise<void> {
    this.chunks.set(fileId, [...chunks]);
    if (chunks.length) this.unembedded.add(fileId);
    else this.unembedded.delete(fileId);
  }

  async chunkText(fileId: string): Promise<string> {
    return (this.chunks.get(fileId) ?? []).map((c) => c.chunk_text).join("\n\n");
  }

  async findCard(folderRef: string): Promise<CardRow | null> {
    const c = [...this.cards.values()].find((x) => x.metadata.folder_ref === folderRef);
    return c ? { id: c.id, content_md: c.content_md, status: c.status } : null;
  }

  async insertCard(card: NewCard): Promise<string> {
    const id = randomUUID();
    this.cards.set(id, { ...card, id, status: "processed" });
    return id;
  }

  async updateCard(id: string, contentMd: string): Promise<void> {
    const c = this.cards.get(id);
    if (c) c.content_md = contentMd;
  }

  async setFolderCard(fileIds: readonly string[], cardId: string): Promise<void> {
    for (const id of fileIds) {
      const f = this.files.get(id);
      if (f) f.folder_card_item_id = cardId;
    }
  }

  async ensureFolder(folderPath: string): Promise<string | null> {
    if (!this.folders.has(folderPath)) this.folders.set(folderPath, randomUUID());
    return this.folders.get(folderPath)!;
  }

  async getUserSettings(): Promise<Record<string, unknown> | null> {
    return this.settings;
  }

  async listCards(): Promise<CardRef[]> {
    return [...this.cards.values()].map((c) => ({ id: c.id, status: c.status, folder_ref: typeof c.metadata.folder_ref === "string" ? c.metadata.folder_ref : null }));
  }

  async archiveCard(id: string): Promise<void> {
    const c = this.cards.get(id);
    if (c) c.status = "archived";
  }

  async filesWithoutEmbeddings(limit: number): Promise<string[]> {
    return [...this.unembedded].slice(0, limit);
  }

  async setOriginalRef(itemId: string, ref: string): Promise<void> {
    this.originalRefs.set(itemId, ref);
  }

  /** A file by its source-relative path. */
  byPath(path: string) {
    return [...this.files.values()].find((f) => f.path === path);
  }
}
