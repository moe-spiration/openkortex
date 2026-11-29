/*
 * Long id lists in `.in("user_id", ids)` become one URL; with hundreds of users it grows past what
 * PostgREST and proxies accept. `inChunks` runs the query per slice and joins the rows.
 */

/** Ids per `.in(...)` request. */
export const ID_CHUNK = 200;

/** Unique ids in slices of `size`. */
export function idChunks<T>(ids: readonly T[], size = ID_CHUNK): T[][] {
  const unique = [...new Set(ids)];
  const out: T[][] = [];
  for (let i = 0; i < unique.length; i += size) out.push(unique.slice(i, i + size));
  return out;
}

/**
 * Runs `query` for every slice and returns all rows; the first error wins (as `error`). `limit`
 * caps the joined rows, so a capped query keeps its cap over all slices.
 */
export async function inChunks<R>(
  ids: readonly string[],
  query: (slice: string[]) => PromiseLike<{ data: R[] | null; error: { message: string } | null }>,
  limit = Infinity,
): Promise<{ data: R[]; error: { message: string } | null }> {
  const data: R[] = [];
  for (const slice of idChunks(ids)) {
    if (data.length >= limit) break;
    const r = await query(slice);
    if (r.error) return { data, error: r.error };
    data.push(...(r.data ?? []));
  }
  return { data: data.slice(0, limit), error: null };
}
