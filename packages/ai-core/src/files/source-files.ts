import { isMissingFileMemory, toPgVector, type Json, type KortexClient } from "@kortex/db";
import { chunkDocument, type DocumentChunk } from "../enrichment/chunker";
import { embedTexts } from "../enrichment/embeddings";
import { embeddingModelKeyFor, type ModelRouter } from "../router/model-router";
import type { FileEvaluation } from "./evaluate";
import type { LocalText } from "./local-text";

/*
 * Writes of the file memory that the web server and md-sync (service mode) share: chunks of a
 * file's local text, their embeddings, and a tier-3 evaluation. All scoped to one user; a database
 * without the file memory makes every function a no-op (0 / false), never an error.
 */

/** Chunks of a file's local text (tier 2) or OCR text (tier 3), page labels kept. */
export function sourceFileChunks(name: string, text: LocalText): DocumentChunk[] {
  return chunkDocument({
    title: name,
    type: "file",
    contentMd: text.text,
    structuralChunks: text.parts.length > 1 ? text.parts.map((p) => ({ ...(p.label ? { pageOrTimestamp: p.label } : {}), text: p.text })) : undefined,
  });
}

/** Chunk rows for kortex.source_file_chunks (without embeddings). */
export const chunkRows = (chunks: readonly DocumentChunk[]) =>
  chunks.map((c) => ({
    chunk_index: c.index,
    page_or_timestamp: c.pageOrTimestamp,
    chunk_text: c.text,
    metadata: { token_estimate: c.tokenEstimate } as Json,
  }));

/**
 * Embeds the chunks of these files that have no vector yet, at most `maxChunks` per call. Returns
 * how many were embedded. Throws on model errors (the caller retries on the next pass).
 */
export async function embedSourceFileChunks(
  client: KortexClient,
  userId: string,
  models: ModelRouter,
  fileIds: readonly string[],
  opts: { maxChunks?: number } = {},
): Promise<number> {
  if (!fileIds.length) return 0;
  const { data, error } = await client
    .from("source_file_chunks")
    .select("id,chunk_text,metadata")
    .eq("user_id", userId)
    .in("file_id", fileIds.slice(0, 500))
    .is("embedding", null)
    .order("chunk_index", { ascending: true })
    .limit(opts.maxChunks ?? 256);
  if (error) {
    if (isMissingFileMemory(error)) return 0;
    throw new Error(`read file chunks: ${error.message}`);
  }
  const rows = (data ?? []) as Array<{ id: string; chunk_text: string; metadata: Json }>;
  if (!rows.length) return 0;
  const vectors = await embedTexts(
    rows.map((r) => r.chunk_text),
    { model: models.embedding() },
  );
  const key = embeddingModelKeyFor(models);
  let done = 0;
  for (let i = 0; i < rows.length; i++) {
    const v = vectors[i];
    if (!v) continue;
    const meta = rows[i]!.metadata && typeof rows[i]!.metadata === "object" && !Array.isArray(rows[i]!.metadata) ? (rows[i]!.metadata as Record<string, Json>) : {};
    const { error: upd } = await client
      .from("source_file_chunks")
      .update({ embedding: toPgVector(v), metadata: { ...meta, ...(key ? { embedding_model: key } : {}) } })
      .eq("user_id", userId)
      .eq("id", rows[i]!.id);
    if (upd) throw new Error(`store file embedding: ${upd.message}`);
    done++;
  }
  return done;
}

/**
 * Stores a tier-3 evaluation: kind, description, tier 3, the request cleared; OCR text (images)
 * becomes the file's chunks (embedded on the next embed call). False when the file is not indexed.
 */
export async function saveFileEvaluation(
  client: KortexClient,
  userId: string,
  fileId: string,
  name: string,
  ev: FileEvaluation,
  now: Date = new Date(),
): Promise<boolean> {
  const { data, error } = await client
    .from("source_files")
    .update({ kind: ev.kind, description: ev.description || null, tier: 3, evaluate_requested_at: null, indexed_at: now.toISOString() })
    .eq("user_id", userId)
    .eq("id", fileId)
    .select("id");
  if (error) {
    if (isMissingFileMemory(error)) return false;
    throw new Error(`store file evaluation: ${error.message}`);
  }
  if (!data?.length) return false;
  if (ev.ocr_text) {
    const chunks = chunkRows(sourceFileChunks(name, { text: ev.ocr_text, parts: [{ label: "OCR", text: ev.ocr_text }] }));
    const del = await client.from("source_file_chunks").delete().eq("user_id", userId).eq("file_id", fileId);
    if (del.error) throw new Error(`replace file chunks: ${del.error.message}`);
    if (chunks.length) {
      const ins = await client.from("source_file_chunks").insert(chunks.map((c) => ({ ...c, file_id: fileId, user_id: userId })));
      if (ins.error) throw new Error(`store file chunks: ${ins.error.message}`);
    }
    await client.from("source_files").update({ text_indexed_at: now.toISOString() }).eq("user_id", userId).eq("id", fileId);
  }
  return true;
}
