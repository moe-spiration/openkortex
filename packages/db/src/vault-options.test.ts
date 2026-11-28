import { describe, expect, it } from "vitest";
import { originalStorageLocation } from "./domain";
import { DEFAULT_VAULT_OPTIONS, planDisplayCache, vaultOptionsOf, type CachedOriginal } from "./vault-options";

const NOW = new Date("2026-11-28T00:00:00Z");
const MB = 1024 * 1024;
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const H = "file:aaaa";
const item = (id: string, o: Partial<CachedOriginal>): CachedOriginal => ({
  id,
  created_at: day(60),
  size_bytes: 10 * MB,
  confirmed_at: day(59),
  original_hash: H,
  storage_hash: H,
  verified_hash: H,
  verified_at: day(1),
  opened_at: null,
  pruned: false,
  ...o,
});

describe("vaultOptionsOf", () => {
  it("fills defaults for a missing column or broken values", () => {
    expect(vaultOptionsOf(undefined)).toEqual(DEFAULT_VAULT_OPTIONS);
    expect(vaultOptionsOf({ filing_template: "{bad}", display_cache: { enabled: "yes", days: -4, max_mb: "100" } })).toEqual({
      filing_template: DEFAULT_VAULT_OPTIONS.filing_template,
      display_cache: { enabled: true, days: 1, max_mb: 100 },
    });
    expect(vaultOptionsOf({ filing_template: "{date} {subject}", display_cache: { enabled: false } }).display_cache.enabled).toBe(false);
  });
});

describe("planDisplayCache", () => {
  const opts = { enabled: true, days: 30, max_mb: 25 };

  it("never prunes unconfirmed or recent originals", () => {
    const list = [item("new", { created_at: day(3) }), item("unconfirmed", { confirmed_at: null }), item("old", {})];
    expect(planDisplayCache(list, opts, NOW)).toEqual(["old"]);
  });

  it("counts the window from the confirmation, not the arrival", () => {
    expect(planDisplayCache([item("old-but-just-confirmed", { confirmed_at: day(2) })], opts, NOW)).toEqual([]);
  });

  it("keeps the copy on any doubt about the bytes", () => {
    const list = [
      item("no-hash", { original_hash: null }),
      item("storage-differs", { storage_hash: "file:bbbb" }),
      item("storage-unchecked", { storage_hash: null }),
      item("edited-in-folder", { verified_hash: "file:cccc" }),
      item("not-seen-lately", { verified_at: day(10) }),
      item("never-verified", { verified_at: null }),
    ];
    expect(planDisplayCache(list, { ...opts, max_mb: 0 }, NOW)).toEqual([]);
  });

  it("keeps the most recently opened old originals while they fit", () => {
    const list = [
      item("recent", { created_at: day(5) }), // 10 MB of the 25 MB
      item("opened-1d", { opened_at: day(1) }), // fits (20 MB)
      item("opened-2d", { opened_at: day(2) }), // would be 30 MB: pruned
      item("never", {}),
    ];
    expect(planDisplayCache(list, opts, NOW).sort()).toEqual(["never", "opened-2d"]);
  });

  it("does nothing when switched off and skips pruned rows", () => {
    expect(planDisplayCache([item("old", {})], { ...opts, enabled: false }, NOW)).toEqual([]);
    expect(planDisplayCache([item("gone", { pruned: true })], opts, NOW)).toEqual([]);
  });
});

describe("originalStorageLocation", () => {
  it("takes the bucket from the path, else from the mime type", () => {
    expect(originalStorageLocation("u/a.jpg", "image/jpeg")).toEqual({ bucket: "kortex-media", key: "u/a.jpg" });
    expect(originalStorageLocation("u/a.m4a", "audio/mp4")).toEqual({ bucket: "kortex-audio", key: "u/a.m4a" });
    expect(originalStorageLocation("u/a.pdf", "application/pdf")).toEqual({ bucket: "kortex-documents", key: "u/a.pdf" });
    expect(originalStorageLocation("kortex-documents/u/a.jpg", "image/jpeg")).toEqual({ bucket: "kortex-documents", key: "u/a.jpg" });
    expect(originalStorageLocation(null, "image/jpeg")).toBeNull();
  });
});
