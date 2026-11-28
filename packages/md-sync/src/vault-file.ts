/**
 * `@kortex/md-sync/vault-file`: how one entry looks as a file of the folder, without the daemon (no
 * watcher, no fs). The web export ("Als Ordner exportieren") and the move test use it, so a zip and a
 * synced vault have the same paths and the same Markdown.
 */
import { extensionOf, fileNameOf, nextFreeStem, originalOf, vaultPathOf } from "@kortex/db";
import { canonicalFolderPath, canonicalFromItem, checksumOf, renderMarkdown } from "./frontmatter";
import { joinRel, localFolderPath, sanitizeName } from "./paths";
import type { SyncItem } from "./types";

/** Exports land on Windows too: names that differ only in case collide. */
const pathKey = (rel: string) => rel.toLowerCase();

export { canonicalFromItem, checksumOf, renderMarkdown } from "./frontmatter";
export { localFolderPath, sanitizeName } from "./paths";
export { SETTINGS_FILE, settingsSnapshot, type SettingsFile } from "./settings-mirror";

export interface VaultFile {
  id: string;
  /** Vault-relative path of the `.md`. */
  path: string;
  text: string;
  /** Where the original goes (vault-relative), when the entry has one. */
  originalPath: string | null;
}

/**
 * Paths for a set of entries like md-sync would choose them (`<folder>/<slug or title>.md`, `-<id8>` on a
 * collision). The original keeps the path its reference names; else it gets the `.md`'s stem.
 */
export function vaultFiles(items: readonly SyncItem[], originalName?: (item: SyncItem) => string | null): VaultFile[] {
  const taken = new Set<string>();
  const out: VaultFile[] = [];
  for (const item of [...items].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))) {
    const folder = localFolderPath(canonicalFolderPath(item.folder_path));
    const base = sanitizeName(item.slug || item.title);
    let stem = base;
    if (taken.has(pathKey(joinRel(folder, `${stem}.md`)))) stem = `${base}-${item.id.slice(0, 8)}`;
    if (taken.has(pathKey(joinRel(folder, `${stem}.md`)))) stem = nextFreeStem(stem, (s) => taken.has(pathKey(joinRel(folder, `${s}.md`))));
    const path = joinRel(folder, `${stem}.md`);
    taken.add(pathKey(path));
    const doc = canonicalFromItem(item);
    const text = renderMarkdown(doc, item.updated_at, checksumOf(doc));
    let originalPath = vaultPathOf(originalOf(item.metadata)?.ref);
    if (!originalPath) {
      const name = originalName?.(item) ?? null;
      const ext = name ? extensionOf(name) : "";
      originalPath = name && ext ? joinRel(folder, fileNameOf(stem, ext)) : null;
    }
    if (originalPath) {
      if (taken.has(pathKey(originalPath))) originalPath = null;
      else taken.add(pathKey(originalPath));
    }
    out.push({ id: item.id, path, text, originalPath });
  }
  return out;
}
