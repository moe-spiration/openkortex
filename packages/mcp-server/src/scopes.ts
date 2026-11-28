import { isReceiptKind } from "@kortex/db";
import { BrainError } from "./util";

/*
 * MCP scopes (plan 2026-11-25, section 7). The server keeps exactly six tools; a scope decides what a
 * caller may do with them, per tool and action:
 *
 *   read      brain_search, brain_get_item, brain_manage_tasks list
 *   write     brain_save_item (create/update), brain_organize, brain_log_agent_memory, brain_manage_tasks create/update/complete
 *   sections  brain_save_item with `section` (a managed section of a note or daily note); `write` covers it too
 *   receipts  brain_search and brain_get_item limited to receipts and cases; brain_save_item of a receipt or case
 *   twin      entries under 40_AI_Memories/Twin (the digital twin); only ever granted explicitly
 *
 * Old tokens keep what they had: the OAuth scope "kortex", the static bearer token, a Supabase user
 * token and stdio get every scope except twin. A personal token (kx_...) carries "mcp:<scope>".
 */

export const MCP_SCOPES = ["read", "write", "sections", "receipts", "twin"] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

/** What a token that predates scopes may do: everything except the twin. */
export const LEGACY_SCOPES: readonly McpScope[] = ["read", "write", "sections", "receipts"];

/** The OAuth scope of tokens issued before scopes existed. */
export const LEGACY_OAUTH_SCOPE = "kortex";

/** The types the `receipts` scope may see and save. */
export const RECEIPT_SCOPE_TYPES = ["receipt", "case"] as const;

/** Folder of the digital twin's pages (phase 5); needs `twin`. */
export const TWIN_FOLDER = "40_AI_Memories/Twin";

const isScope = (s: string): s is McpScope => (MCP_SCOPES as readonly string[]).includes(s);

/**
 * Scopes of a caller from the strings its token carries. OAuth: "read write ..." (or "kortex" = legacy);
 * personal tokens: "mcp:read" etc. Unknown strings are ignored; "kortex" adds the legacy set.
 */
export function scopesFromToken(granted: readonly string[]): Set<McpScope> {
  const out = new Set<McpScope>();
  for (const raw of granted) {
    const s = raw.startsWith("mcp:") ? raw.slice(4) : raw;
    if (s === LEGACY_OAUTH_SCOPE) for (const l of LEGACY_SCOPES) out.add(l);
    else if (isScope(s)) out.add(s);
  }
  return out;
}

/** The caller's scopes; undefined (stdio, tests, local bearer) = the legacy set. */
export class ScopeGuard {
  readonly scopes: ReadonlySet<McpScope>;
  constructor(scopes?: ReadonlySet<McpScope>) {
    this.scopes = scopes ?? new Set(LEGACY_SCOPES);
  }
  has(s: McpScope): boolean {
    return this.scopes.has(s);
  }
  /** True when the caller may only see receipts and cases (receipts without read). */
  get receiptsOnly(): boolean {
    return !this.has("read") && this.has("receipts");
  }
  /** Throws a tool error unless one of the scopes is granted. */
  need(tool: string, ...any: McpScope[]): void {
    if (any.some((s) => this.has(s))) return;
    throw new BrainError(`${tool} needs the MCP scope ${any.map((s) => `"${s}"`).join(" or ")}; this token does not have it.`);
  }
  /** Reading needs read, or receipts for a receipt or case. */
  canRead(type: string): boolean {
    return this.has("read") || (this.has("receipts") && (RECEIPT_SCOPE_TYPES as readonly string[]).includes(type));
  }
  canWriteType(type: string): boolean {
    return this.has("write") || (this.has("receipts") && (RECEIPT_SCOPE_TYPES as readonly string[]).includes(type));
  }
  /** Twin pages need twin. */
  canSeeFolder(folderPath: string | null | undefined): boolean {
    if (this.has("twin")) return true;
    const p = (folderPath ?? "").replace(/^\/+|\/+$/g, "");
    return !(p === TWIN_FOLDER || p.startsWith(`${TWIN_FOLDER}/`));
  }
  canSee(item: { type: string; folder_path?: string | null }): boolean {
    return this.canRead(item.type) && this.canSeeFolder(item.folder_path);
  }
  /** File memory hits need read; a receipts-only token sees just files evaluated as a receipt or case. */
  canSeeFile(file: { kind: string | null }): boolean {
    // A receipt or invoice file (it becomes a receipt entry), or a case.
    return this.has("read") || (this.has("receipts") && !!file.kind && (isReceiptKind(file.kind) || (RECEIPT_SCOPE_TYPES as readonly string[]).includes(file.kind)));
  }
}
