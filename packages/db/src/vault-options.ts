/*
 * Folder settings of an account (`kortex.user_settings.vault_options`, migration 20261128100000):
 * the filing template of the dropzone and the display cache of originals in Storage. Pure and
 * client-safe. A missing column or a broken value always falls back to the defaults (production may run
 * this code before the migration is applied).
 *
 * Display cache (plan 2026-11-25 section 4): once md-sync has confirmed an original in the folder
 * (`metadata.original.confirmed_at`), Storage only keeps it for display: everything that arrived in the
 * last `days` days plus what was opened most recently, up to `max_mb`. Older ones are fetched from the PC
 * when someone opens them (kortex.original_cache.state = 'requested'). Switched off, Storage keeps every
 * original, as before.
 */

import { DEFAULT_FILING_TEMPLATE, filingTemplateOf } from "./filing";

export interface DisplayCacheOptions {
  enabled: boolean;
  days: number;
  max_mb: number;
}

export interface VaultOptions {
  filing_template: string;
  display_cache: DisplayCacheOptions;
}

export const DEFAULT_DISPLAY_CACHE: Readonly<DisplayCacheOptions> = { enabled: true, days: 30, max_mb: 2048 };

export const DEFAULT_VAULT_OPTIONS: Readonly<VaultOptions> = {
  filing_template: DEFAULT_FILING_TEMPLATE,
  display_cache: DEFAULT_DISPLAY_CACHE,
};

const clampInt = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

/** user_settings.vault_options (any shape, also undefined) -> complete options. */
export function vaultOptionsOf(raw: unknown): VaultOptions {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const c = o.display_cache && typeof o.display_cache === "object" ? (o.display_cache as Record<string, unknown>) : {};
  return {
    filing_template: filingTemplateOf(o.filing_template),
    display_cache: {
      enabled: typeof c.enabled === "boolean" ? c.enabled : DEFAULT_DISPLAY_CACHE.enabled,
      days: clampInt(c.days, 1, 3650, DEFAULT_DISPLAY_CACHE.days),
      max_mb: clampInt(c.max_mb, 50, 1_000_000, DEFAULT_DISPLAY_CACHE.max_mb),
    },
  };
}

/** One original in Storage as the cache planner needs it. */
export interface CachedOriginal {
  id: string;
  /** Arrival of the item (created_at). */
  created_at: string;
  size_bytes: number;
  /** When md-sync confirmed the file in the folder (`metadata.original.confirmed_at`); null = never pruned. */
  confirmed_at: string | null;
  /** `metadata.original.hash`: the bytes the entry records. */
  original_hash: string | null;
  /** Hash of the Storage object as md-sync checked it (kortex.original_cache.storage_hash). */
  storage_hash: string | null;
  /** Hash md-sync last found in the folder, and when (kortex.original_cache.verified_hash / verified_at). */
  verified_hash: string | null;
  verified_at: string | null;
  /** Last time someone opened it in the web or the app (kortex.original_cache.opened_at). */
  opened_at: string | null;
  /** Already removed from Storage. */
  pruned: boolean;
}

/** md-sync must have seen the file in the folder this recently, or Storage keeps its copy. */
export const PRUNE_VERIFY_MAX_AGE_DAYS = 3;

/**
 * The Storage copy may go: md-sync confirmed the original, the folder held the same bytes recently
 * (verified within PRUNE_VERIFY_MAX_AGE_DAYS) and the Storage object has exactly these bytes too.
 * Any doubt (a missing hash, an old check, an edit in the folder) keeps the copy.
 */
export function prunable(i: CachedOriginal, now: Date): boolean {
  if (i.pruned || !i.confirmed_at || !i.original_hash) return false;
  if (i.storage_hash !== i.original_hash || i.verified_hash !== i.original_hash) return false;
  const verified = i.verified_at ? Date.parse(i.verified_at) : NaN;
  return Number.isFinite(verified) && verified >= now.getTime() - PRUNE_VERIFY_MAX_AGE_DAYS * 86_400_000 && verified <= now.getTime() + 60_000;
}

/** The later of arrival and confirmation: the `days` window counts from when the folder got the file. */
const keptSince = (i: CachedOriginal): number => Math.max(Date.parse(i.created_at) || 0, i.confirmed_at ? Date.parse(i.confirmed_at) || 0 : 0);

/**
 * Which originals to remove from Storage now. Kept: everything not `prunable` (unconfirmed, not verified
 * recently, other bytes in Storage or the folder), everything that arrived or was confirmed in the last
 * `days` days, and the most recently opened ones while they fit into `max_mb` (the kept ones count against
 * the limit first). Off = nothing is removed.
 */
export function planDisplayCache(
  items: readonly CachedOriginal[],
  options: DisplayCacheOptions,
  now: Date,
): string[] {
  if (!options.enabled) return [];
  const since = now.getTime() - options.days * 86_400_000;
  let budget = options.max_mb * 1024 * 1024;
  const live = items.filter((i) => !i.pruned);
  const candidate = (i: CachedOriginal) => prunable(i, now) && keptSince(i) < since;
  for (const i of live) if (!candidate(i)) budget -= i.size_bytes;
  const candidates = live.filter(candidate).sort((a, b) => lastUse(b) - lastUse(a));
  const prune: string[] = [];
  for (const i of candidates) {
    const opened = i.opened_at ? Date.parse(i.opened_at) : NaN;
    if (Number.isFinite(opened) && i.size_bytes <= budget) {
      budget -= i.size_bytes;
      continue;
    }
    prune.push(i.id);
  }
  return prune;
}

const lastUse = (i: CachedOriginal): number => {
  const o = i.opened_at ? Date.parse(i.opened_at) : NaN;
  return Number.isFinite(o) ? o : Date.parse(i.created_at) || 0;
};

/** States of kortex.original_cache. */
export const ORIGINAL_CACHE_STATES = ["cached", "pruned", "requested"] as const;
export type OriginalCacheState = (typeof ORIGINAL_CACHE_STATES)[number];
