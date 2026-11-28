import { createKortexClient } from "@kortex/db";
import { mintUserJwt } from "../jwt";

type Env = Record<string, string | undefined>;

/** Nobody's id: the lookup runs as role authenticated without being any user (the function is security definer). */
const LOOKUP_SUB = "00000000-0000-4000-8000-000000000000";
const CACHE_MS = 60_000;
const MISS_CACHE_MS = 5_000;

export type PersonalTokenLookup = (raw: string) => Promise<{ userId: string; tokenId: string; scopes: string[] } | null>;

/**
 * Personal API tokens at the MCP server: kortex.mcp_token_auth(raw) answers owner and "mcp:" scopes
 * (migration 20261128400200_mcp_scopes.sql). Answers are cached a minute per token, so a revoked token
 * stops working within a minute; an unknown token is remembered for 5 seconds only. Without SUPABASE_JWT_SECRET (no remote mode) there is no lookup.
 * A database without the function answers nothing: personal tokens are then simply not accepted.
 */
export function createPersonalTokenLookup(env: Env, opts: { now?: () => number; rpc?: (raw: string) => Promise<unknown> } = {}): PersonalTokenLookup | undefined {
  const now = opts.now ?? Date.now;
  let rpc = opts.rpc;
  if (!rpc) {
    const url = env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = env.SUPABASE_ANON_KEY ?? env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const secret = env.SUPABASE_JWT_SECRET;
    if (!url || !anon || !secret) return undefined;
    const client = createKortexClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
      accessToken: async () => mintUserJwt(secret, LOOKUP_SUB, 120).token,
    });
    rpc = async (raw) => {
      // The function is new (phase 4); the generated types do not know it yet.
      const { data, error } = await (client.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)("mcp_token_auth", { p_token: raw });
      if (error) return null;
      return data;
    };
  }
  const cache = new Map<string, { at: number; hit: Awaited<ReturnType<PersonalTokenLookup>> }>();
  return async (raw) => {
    const c = cache.get(raw);
    // A miss is kept only briefly, so a token created a moment ago works right away.
    if (c && now() - c.at < (c.hit ? CACHE_MS : MISS_CACHE_MS)) return c.hit;
    const rows = await rpc!(raw).catch(() => null);
    const row = Array.isArray(rows) ? (rows[0] as { token_id?: unknown; user_id?: unknown; scopes?: unknown } | undefined) : undefined;
    const hit =
      row && typeof row.user_id === "string" && typeof row.token_id === "string" && Array.isArray(row.scopes)
        ? { userId: row.user_id, tokenId: row.token_id, scopes: row.scopes.filter((s): s is string => typeof s === "string") }
        : null;
    if (cache.size > 500) cache.clear();
    cache.set(raw, { at: now(), hit });
    return hit;
  };
}
