import {
  embedSourceFileChunks,
  evaluateSourceFile,
  saveFileEvaluation,
  usdPerEurOf,
  usdToEur,
  type ModelRouter,
  type UsageLedger,
} from "@kortex/ai-core";
import type { KortexClient } from "@kortex/db";

/*
 * The AI part of the file memory (embeddings of tier 2, evaluation of tier 3). In token mode the PC
 * holds no provider keys: md-sync hands the work to the server (POST /api/sync/files), which meters
 * it against the daily budget and the plugin's share. In service mode it runs here with the vault
 * pipeline's models and the same usage ledger. Either way a used-up budget stops the phase, never
 * the scanner.
 */

export const FILE_MEMORY_PLUGIN = "file-memory";

export interface EvaluateInput {
  text?: string | null;
  image?: { bytes: Uint8Array; mimeType: string } | null;
}

export type EvaluateOutcome =
  | { status: "done"; kind: string; description: string }
  | { status: "budget" }
  | { status: "unavailable"; reason: string };

export interface FileAi {
  /** Embeds the stored chunks of these files that have no vector yet. */
  embed(fileIds: readonly string[], share: number): Promise<{ embedded: number; budget: boolean }>;
  /** OCR / kind / description; the result is stored with the file. */
  evaluate(file: { id: string; name: string }, input: EvaluateInput, share: number): Promise<EvaluateOutcome>;
}

/** Images sent to the server for OCR (larger ones wait for a smaller copy or are skipped). */
export const MAX_EVALUATE_IMAGE_BYTES = 8 * 1024 * 1024;

const LATER = new Set([401, 403, 408, 425, 500, 502, 503, 504]);

/** Token mode: the server does the AI work under the user's budget. */
export class ApiFileAi implements FileAi {
  constructor(
    private readonly apiUrl: string,
    private readonly token: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async post(body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> | null } | null> {
    try {
      const res = await this.fetchFn(`${this.apiUrl.replace(/\/+$/, "")}/api/sync/files`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
    } catch {
      return null;
    }
  }

  async embed(fileIds: readonly string[]): Promise<{ embedded: number; budget: boolean }> {
    if (!fileIds.length) return { embedded: 0, budget: false };
    const res = await this.post({ op: "embed", file_ids: fileIds.slice(0, 200) });
    if (!res) return { embedded: 0, budget: false };
    if (res.status === 402 || res.status === 429) return { embedded: 0, budget: true };
    return { embedded: Number(res.json?.embedded) || 0, budget: res.json?.budget === true };
  }

  async evaluate(file: { id: string; name: string }, input: EvaluateInput): Promise<EvaluateOutcome> {
    if (input.image && input.image.bytes.byteLength > MAX_EVALUATE_IMAGE_BYTES) return { status: "unavailable", reason: "image too large" };
    const res = await this.post({
      op: "evaluate",
      file_id: file.id,
      text: input.text ?? null,
      image: input.image ? { base64: Buffer.from(input.image.bytes).toString("base64"), mime_type: input.image.mimeType } : null,
    });
    if (!res) return { status: "unavailable", reason: "offline" };
    if (res.status === 402 || res.status === 429) return { status: "budget" };
    if (res.status === 404 && !res.json?.error) return { status: "unavailable", reason: "server without file memory" };
    if (LATER.has(res.status) || res.status >= 400) {
      const err = res.json?.error;
      const msg = typeof err === "string" ? err : ((err as { message?: string } | undefined)?.message ?? `HTTP ${res.status}`);
      return { status: "unavailable", reason: msg };
    }
    return { status: "done", kind: String(res.json?.kind ?? "other"), description: String(res.json?.description ?? "") };
  }
}

/**
 * Service mode: daily budget hard limit plus the plugin's share of it (its usage is tagged
 * `<task>@file-memory`, like the web server's plugin calls). Unknown spend never blocks.
 */
export async function localPluginBudgetExceeded(
  ledger: UsageLedger,
  client: KortexClient,
  userId: string,
  env: Record<string, string | undefined>,
  share: number,
): Promise<boolean> {
  const status = await ledger.status().catch(() => null);
  if (!status) return false;
  if (status.exceeded) return true;
  if (share >= 1) return false;
  if (share <= 0) return true;
  const { data, error } = await client
    .from("ai_usage")
    .select("cost_usd")
    .eq("user_id", userId)
    .eq("day", status.day)
    .like("task", `%@${FILE_MEMORY_PLUGIN}`)
    .limit(20_000);
  if (error) return false;
  const usd = (data ?? []).reduce((s, r) => s + (Number((r as { cost_usd: unknown }).cost_usd) || 0), 0);
  return usdToEur(usd, usdPerEurOf(env)) >= status.budgetEur * share;
}

/** Service mode: AI work on this PC with the user's routing (models metered as `@file-memory`). */
export class LocalFileAi implements FileAi {
  constructor(
    private readonly opts: {
      client: KortexClient;
      userId: string;
      models: () => ModelRouter;
      budgetExceeded: (share: number) => Promise<boolean>;
    },
  ) {}

  async embed(fileIds: readonly string[], share: number): Promise<{ embedded: number; budget: boolean }> {
    let embedded = 0;
    for (let round = 0; round < 8; round++) {
      if (await this.opts.budgetExceeded(share)) return { embedded, budget: true };
      const n = await embedSourceFileChunks(this.opts.client, this.opts.userId, this.opts.models(), fileIds, { maxChunks: 128 });
      embedded += n;
      if (n === 0) break;
    }
    return { embedded, budget: false };
  }

  async evaluate(file: { id: string; name: string }, input: EvaluateInput, share: number): Promise<EvaluateOutcome> {
    if (await this.opts.budgetExceeded(share)) return { status: "budget" };
    const ev = await evaluateSourceFile(this.opts.models(), { name: file.name, text: input.text ?? null, image: input.image ?? null });
    await saveFileEvaluation(this.opts.client, this.opts.userId, file.id, file.name, ev);
    if (ev.ocr_text) await embedSourceFileChunks(this.opts.client, this.opts.userId, this.opts.models(), [file.id]).catch(() => 0);
    return { status: "done", kind: ev.kind, description: ev.description };
  }
}
