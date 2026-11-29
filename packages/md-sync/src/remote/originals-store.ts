import type { Json, UserSettings } from "@kortex/db";
import type { FolderWrite, SyncFolder } from "../types";

/** An entry as the original keeper needs it (knowledge_items incl. the Storage columns). */
export interface OriginalRow {
  id: string;
  type: string;
  title: string;
  slug: string;
  folder_id: string | null;
  folder_path: string;
  content_md: string | null;
  metadata: Json;
  status: string;
  created_at: string;
  is_manual_placement: boolean | null;
  file_storage_path: string | null;
  file_mime_type: string | null;
  file_size_bytes: number | null;
}

export const ORIGINAL_ROW_COLUMNS =
  "id,type,title,slug,folder_id,folder_path,content_md,metadata,status,created_at,is_manual_placement,file_storage_path,file_mime_type,file_size_bytes";

/** Fields the keeper writes back after filing / following a rename (a normal item update). */
export interface ItemPatch {
  slug?: string;
  content_md?: string;
  metadata?: { [key: string]: Json | undefined };
  folder_id?: string | null;
  folder_path?: string;
  is_manual_placement?: boolean;
  /** Set when md-sync uploads an original that had no Storage copy yet. */
  file_storage_path?: string;
}

/**
 * The cloud side of "Originale im Ordner" (originals.ts). `SupabaseRemoteStore` implements it on
 * kortex.* + Storage (kortex-documents), `InMemoryRemoteStore` in the tests. Every method is scoped to
 * one user; methods on kortex.original_cache must tolerate a database without that table (migration
 * not applied yet): reads return nothing, writes are skipped.
 */
export interface OriginalsRemote {
  readonly userId: string;
  /** Entries with an original: a Storage copy, a `metadata.original`, or dropped copies to look after. */
  listOriginalRows(): Promise<OriginalRow[]>;
  getOriginalRow(id: string): Promise<OriginalRow | null>;
  patchItem(id: string, patch: ItemPatch): Promise<void>;
  createFolder(folder: FolderWrite): Promise<SyncFolder>;
  /**
   * Bytes of a Storage object (`file_storage_path`), null when it is not (any more) there. The bucket is
   * the one the path names (`kortex-media/...`), else the one the mime type goes to (@kortex/db
   * originalStorageLocation: image/* kortex-media, audio/* kortex-audio, else kortex-documents).
   */
  downloadOriginal(storagePath: string, mimeType: string | null): Promise<Uint8Array | null>;
  uploadOriginal(storagePath: string, bytes: Uint8Array, mimeType: string): Promise<void>;
  /** Item ids someone opened while the Storage copy was pruned (original_cache.state = 'requested'). */
  listOriginalRequests(): Promise<string[]>;
  /**
   * The Storage copy is there (again) and has the bytes `storageHash` (md-sync downloaded or uploaded them
   * itself). Counts as opened now, so a copy just brought back is not pruned at once.
   */
  markOriginalCached(itemId: string, sizeBytes: number, storageHash: string): Promise<void>;
  /** md-sync found these bytes in the folder just now (original_cache.verified_at / verified_hash). Best effort. */
  markOriginalsVerified(rows: readonly { itemId: string; hash: string }[]): Promise<void>;
  getUserSettings(): Promise<UserSettings | null>;
}

/** Shared with the web (the reader, the display cache): @kortex/db. */
export { splitStoragePath } from "@kortex/db";
