import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import { FILE_HASH_PREFIX } from "@kortex/db";
import { readTextIfExists, statIfExists, writeFileAtomic } from "./fs-utils";
import { pathKey } from "./paths";
import { KORTEX_DIR } from "./vault-layout";

/*
 * `<vault>/.kortex/originals.json`: what md-sync knows about the originals in the folder.
 *   items    item id -> where its original lies, its hash and the size + mtime it had when hashed.
 *            A binary is re-hashed only when size or mtime changed ("prüft Binärdateien über Größe und
 *            Datum statt bei jedem Start über den vollen Hash").
 *   pending  item id -> a file in the dropzone that is handed over and waits for its entry
 *            (state `pending`) or for the user's answer to "Wohin?" (state `ask`). Such a file is
 *            never handed over twice.
 * Lives in the vault like state.json: a fresh folder starts fresh. Losing it is harmless: originals are
 * found again through `metadata.original` and the file hash.
 */

export interface OriginalEntry {
  /** Vault-relative posix path. */
  rel: string;
  /** `file:<sha256>` */
  hash: string;
  size: number;
  mtimeMs: number;
  /** When md-sync last found the file at `rel` with `hash` (ms). A lost file is only looked for among files that changed after it. */
  verifiedAt?: number;
  /** `vault:` reference the entry's record was last written and confirmed with (skips re-reading the entry on each sweep). */
  recorded?: string;
}

export interface PendingEntry {
  rel: string;
  hash: string;
  name: string;
  size: number;
  /** ISO time of the hand-over. */
  at: string;
  state: "pending" | "ask";
}

interface IndexFile {
  version: 1;
  userId: string;
  items: Record<string, OriginalEntry>;
  pending: Record<string, PendingEntry>;
}

export const ORIGINALS_FILE = `${KORTEX_DIR}/originals.json`;

/** `file:<sha256>` of a file, streamed (originals can be large). Same value as @kortex/db fileHash. */
export async function hashFile(absPath: string): Promise<string> {
  const h = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    createReadStream(absPath)
      .on("data", (chunk) => h.update(chunk))
      .on("end", () => resolve())
      .on("error", reject);
  });
  return FILE_HASH_PREFIX + h.digest("hex");
}

export class OriginalsIndex {
  private items = new Map<string, OriginalEntry>();
  private pending = new Map<string, PendingEntry>();
  private dirty = false;

  private constructor(
    private readonly file: string,
    readonly userId: string,
  ) {}

  static async load(vaultPath: string, userId: string): Promise<OriginalsIndex> {
    const file = path.join(vaultPath, ...ORIGINALS_FILE.split("/"));
    const index = new OriginalsIndex(file, userId);
    const text = await readTextIfExists(file);
    if (text) {
      try {
        const data = JSON.parse(text) as IndexFile;
        if (data.version === 1 && data.userId === userId) {
          for (const [id, e] of Object.entries(data.items ?? {})) index.items.set(id, e);
          for (const [id, p] of Object.entries(data.pending ?? {})) index.pending.set(id, p);
        }
      } catch {
        // corrupt: start over, everything is found again through the entries' metadata
      }
    }
    return index;
  }

  get(id: string): OriginalEntry | undefined {
    return this.items.get(id);
  }
  set(id: string, e: OriginalEntry): void {
    const next = { ...e };
    // A new place means the entry's record has to be written again.
    if (this.items.get(id)?.rel !== e.rel && next.recorded && next.recorded !== `vault:${e.rel}`) delete next.recorded;
    this.items.set(id, next);
    this.dirty = true;
  }
  delete(id: string): void {
    if (this.items.delete(id)) this.dirty = true;
  }
  entries(): [string, OriginalEntry][] {
    return [...this.items.entries()];
  }
  /** Item whose original lies at `rel`. */
  idAt(rel: string): string | undefined {
    for (const [id, e] of this.items) if (pathKey(e.rel) === pathKey(rel)) return id;
    return undefined;
  }

  getPending(id: string): PendingEntry | undefined {
    return this.pending.get(id);
  }
  setPending(id: string, p: PendingEntry): void {
    this.pending.set(id, { ...p });
    this.dirty = true;
  }
  deletePending(id: string): void {
    if (this.pending.delete(id)) this.dirty = true;
  }
  pendingEntries(): [string, PendingEntry][] {
    return [...this.pending.entries()];
  }
  /** A handed-over dropzone file with these bytes (it must not be handed over again). */
  pendingByHash(hash: string): [string, PendingEntry] | undefined {
    for (const e of this.pending) if (e[1].hash === hash) return e;
    return undefined;
  }

  async save(): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    const data: IndexFile = {
      version: 1,
      userId: this.userId,
      items: Object.fromEntries(this.items),
      pending: Object.fromEntries(this.pending),
    };
    await writeFileAtomic(this.file, `${JSON.stringify(data, null, 2)}\n`);
  }

  /**
   * Current hash of an indexed original without reading it when size and mtime are unchanged.
   * null = the file is gone. Updates the entry when it had to re-hash.
   */
  async verify(vaultPath: string, id: string): Promise<{ hash: string; changed: boolean } | null> {
    const e = this.items.get(id);
    if (!e) return null;
    const abs = path.join(vaultPath, ...e.rel.split("/"));
    const st = await statIfExists(abs);
    if (!st || !st.isFile()) return null;
    const verifiedAt = Date.now();
    if (st.size === e.size && Math.round(st.mtimeMs) === Math.round(e.mtimeMs)) {
      this.items.set(id, { ...e, verifiedAt });
      this.dirty = true;
      return { hash: e.hash, changed: false };
    }
    const hash = await hashFile(abs);
    this.set(id, { ...e, hash, size: st.size, mtimeMs: st.mtimeMs, verifiedAt });
    return { hash, changed: hash !== e.hash };
  }
}
