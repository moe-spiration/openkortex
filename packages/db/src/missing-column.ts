/*
 * A database without a newer column (a migration not applied yet). Only the two codes count:
 * 42703 from Postgres (a filter or select names an unknown column) and PGRST204 from PostgREST (a
 * write names one). Every other error is a real failure and must not be read as "the feature is not
 * there yet", or a sensitive entry would reach a model because a query timed out.
 *
 * Once a column is known to be missing, `columnMissing` answers true for a while (module level, per
 * process), so a request does not pay two failing queries every time; after RECHECK_MS it is asked
 * again, so applying the migration takes effect without a restart.
 */

export const isMissingColumn = (err: { code?: string | null } | null | undefined): boolean =>
  !!err && (err.code === "42703" || err.code === "PGRST204");

const RECHECK_MS = 10 * 60_000;
const missingSince = new Map<string, number>();

/** True while `key` (e.g. "folders.is_sensitive") was seen missing less than RECHECK_MS ago. */
export function columnMissing(key: string, now = Date.now()): boolean {
  const at = missingSince.get(key);
  if (at === undefined) return false;
  if (now - at < RECHECK_MS) return true;
  missingSince.delete(key);
  return false;
}

/** Remember that `key` is missing (call it only after `isMissingColumn` said so). */
export const markColumnMissing = (key: string, now = Date.now()): void => {
  missingSince.set(key, now);
};

/** Forget one remembered column (after a write proved it exists). */
export const forgetColumnMissing = (key: string): void => {
  missingSince.delete(key);
};

/** Forget every remembered column (tests). */
export const resetMissingColumns = (): void => missingSince.clear();
