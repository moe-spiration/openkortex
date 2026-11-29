import { readdir, readFile } from "node:fs/promises";
import { getLocale } from "@kortex/i18n";
import {
  DEFAULT_FOLDER_BY_TYPE,
  bucketForMime,
  duplicatesOf,
  extensionOf,
  fileHash,
  fileNameOf,
  filingDecision,
  filingFacts,
  filingHintOf,
  filingOf,
  formatSourceRef,
  parentOf,
  parseSourceRef,
  VAULT_SOURCE,
  type SourcePlacement,
  nextFreeStem,
  originalOf,
  placementOf,
  renderFilingStem,
  storagePath,
  thresholdOf,
  vaultOptionsOf,
  vaultPathOf,
  vaultRef,
  withOriginalEmbed,
  withoutOriginalEmbed,
  type FilingBy,
  type Json,
  type VaultOptions,
} from "@kortex/db";
import type { SyncEngine } from "./engine";
import { canonicalFolderPath } from "./frontmatter";
import {
  exists,
  listBinaries,
  moveFile,
  moveToTrash,
  statIfExists,
  writeBytesAtomic,
  type BinaryFile,
} from "./fs-utils";
import { silentLogger, type Logger } from "./logger";
import { hashFile, OriginalsIndex, type OriginalEntry, type PendingEntry } from "./originals-index";
import { moveNoOverwrite, namesIn, type SourcePlacer } from "./file-memory/placer";
import path from "node:path";
import {
  CASE_INSENSITIVE_FS,
  basenameRel,
  dirnameRel,
  joinRel,
  localFolderPath,
  pathKey,
  samePath,
  sanitizeName,
  slugify,
  stemOf,
  toAbs,
} from "./paths";
import { SerialQueue } from "./queue";
import { mimeForUpload } from "./remote/dropzone-store";
import type { ItemPatch, OriginalRow, OriginalsRemote } from "./remote/originals-store";
import { DROPZONE_DUPLICATES_DIRS, DROPZONE_FOLDER, DROPZONE_PROCESSED_DIR, INBOX_FOLDER, isInFolder } from "./vault-layout";

/*
 * Originals in the folder ("Ein Ordner, eine Wahrheit", plan 2026-11-25 section 4, docs/dropzone.md):
 * md-sync carries the originals (PDF, images, audio) next to their entry's `.md`:
 *
 *   60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.md    (the entry, embeds the original)
 *   60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.pdf   (the original)
 *
 * - Filing assistant: a file handed over from the dropzone waits there until its entry is ready, then it
 *   is renamed after the filing template and moved next to the `.md` (the entry gets the same name). Below
 *   `auto_place_threshold` it stays and Kortex asks "Wohin?". Never overwrites, never deletes.
 * - Originals that only exist in Storage (phone upload, web upload, mail) are fetched into the folder, for
 *   entries of the last `autoFetchDays` days; older ones only with the cleanup helper (`--backfill`). Such
 *   a fetch NEVER renames or moves the entry: the original is named after the entry's current `.md` and
 *   only `metadata.original` and the embed line are written. Renaming after the template and moving into a
 *   type folder happen only for files from the dropzone (filingDecision + auto_place_threshold).
 * - Pairs stay together: when the `.md` moves, an original Kortex placed follows (never a file the user put
 *   there); when the original is renamed or moved (found again by its hash among files that changed since
 *   it was last seen and that no other entry names), the entry follows it.
 * - Binaries are checked by size + mtime, re-hashed only when those changed (originals-index.ts).
 * - Storage keeps the original until md-sync confirmed it here (`metadata.original.confirmed_at`): md-sync
 *   confirms only after it compared the Storage object with the file (same hash). Each successful check
 *   of the file is reported (original_cache.verified_at); the web prunes a Storage copy only when that
 *   check is recent and every hash agrees. A confirmed original that disappears from the folder loses its
 *   confirmation at once, so Storage keeps the only copy. A pruned original someone opens is uploaded again.
 * - The sweeps run in the background (first one shortly after start, then at most once a minute), so the
 *   daemon, the dropzone and the heartbeat never wait for them.
 */

export interface OriginalKeeperOptions {
  vaultPath: string;
  remote: OriginalsRemote;
  engine: Pick<SyncEngine, "trackedPath" | "on" | "off">;
  /** Entries younger than this get their Storage original fetched automatically. Default 30 days. */
  autoFetchDays?: number;
  /** How often upload requests (pruned originals someone opened) are checked. Default 60 s, 0 = only on reconcile. */
  pollMs?: number;
  /** Delay before one entry is looked at after a sync event (coalesces bursts). Default 300 ms. */
  debounceMs?: number;
  /** Delay of the first sweep after `start` (it runs in the background). Default 5 s. */
  sweepDelayMs?: number;
  /** At most one background sweep per this interval; reconciles in between are coalesced. Default 60 s. */
  minSweepIntervalMs?: number;
  /** Tolerance between file time stamps and this clock when looking for a moved original. Default 2 s. */
  clockSlackMs?: number;
  now?: () => Date;
  logger?: Logger;
  /** File memory: files a dropped file next to related files in a source folder of this PC (placer.ts). */
  placer?: SourcePlacer | null;
}

export type KeeperAction =
  | "file" // dropzone file renamed and moved next to its entry
  | "file-source" // dropzone file renamed and moved next to related files in a source folder (file memory)
  | "ask" // left in the dropzone, Kortex asks "Wohin?"
  | "fetch" // original fetched from Storage into the folder
  | "adopt" // original found in the folder (other PC, OneDrive) and indexed
  | "follow-md" // original moved after its entry
  | "follow-original" // entry renamed/moved after its original
  | "undo" // filing undone, file back in the dropzone
  | "delete-duplicate" // dropped copy moved to .kortex/trash on the user's click
  | "upload" // pruned original uploaded to Storage again on request
  | "release"; // entry gone: dropzone file put aside into .processed

export interface KeeperStep {
  id: string;
  action: KeeperAction;
  from?: string | null;
  to?: string | null;
}

export interface SweepOptions {
  /** Cleanup helper: also fetch originals older than `autoFetchDays` (with the new naming scheme). */
  backfill?: boolean;
  /** Only report what would happen. Writes nothing (no file, no entry). */
  dryRun?: boolean;
}

export interface KeeperStats {
  filed: number;
  asked: number;
  fetched: number;
  followed: number;
  uploaded: number;
  duplicates: number;
}

export interface DroppedFile {
  /** Vault-relative path of the file in the dropzone. */
  rel: string;
  name: string;
  hash: string;
  size: number;
}

const DAY = 86_400_000;
/** A Storage copy that could not be compared is tried again after this long (no download on every sweep). */
const STORAGE_RECHECK_MS = 6 * 3_600_000;
/** File time stamps and our clock may differ a little (network drives, OneDrive). */
const CLOCK_SLACK_MS = 2_000;
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sameName = (a: string, b: string) => (CASE_INSENSITIVE_FS ? a.toLowerCase() === b.toLowerCase() : a === b);
const BUSY = new Set(["queued", "processing", "retrying"]);

/** The pipeline still works on the entry (its name parts and folder are not known yet). */
export function ingestBusy(row: Pick<OriginalRow, "metadata" | "status">): boolean {
  const state = obj(obj(row.metadata).ingest).state;
  if (typeof state === "string") return BUSY.has(state);
  return row.status === "processing";
}

/** Folder an original is filed into: the entry's folder; out of the inbox into the type folder. */
export function filingFolderOf(row: Pick<OriginalRow, "folder_path" | "type" | "is_manual_placement">): string {
  const fp = canonicalFolderPath(row.folder_path);
  if (row.is_manual_placement || !isInFolder(fp, INBOX_FOLDER)) return fp;
  return DEFAULT_FOLDER_BY_TYPE[row.type as keyof typeof DEFAULT_FOLDER_BY_TYPE] ?? fp;
}

const extFor = (name: string | null, storagePathOrNull: string | null, mime: string | null): string =>
  extensionOf(name ?? "") ||
  extensionOf(storagePathOrNull ?? "") ||
  (mime === "application/pdf" ? "pdf" : mime?.startsWith("image/") ? mime.slice(6).replace("jpeg", "jpg") : "bin");

export class OriginalKeeper {
  private index!: OriginalsIndex;
  private readonly log: Logger;
  private readonly now: () => Date;
  private readonly queue = new SerialQueue();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private poll: ReturnType<typeof setInterval> | undefined;
  private binaries: BinaryFile[] | null = null;
  private settingsCache: { at: number; threshold: number; vault: VaultOptions } | null = null;
  private stopped = false;
  private sweepTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSweepAt = 0;
  /** Storage copies that could not be compared (download failed, other bytes): item id -> last try. */
  private readonly storageTried = new Map<string, number>();
  /** Files found in the folder with these bytes during the current run, reported in one batch. */
  private readonly verifiedNow = new Map<string, string>();
  /** Vault paths any entry names as its original (last sweep): path key -> item id. */
  private refsInUse = new Map<string, string>();
  private readonly count: KeeperStats = { filed: 0, asked: 0, fetched: 0, followed: 0, uploaded: 0, duplicates: 0 };
  private readonly onSynced = ({ id }: { id: string }) => this.schedule(id);
  private readonly onReconciled = () => this.requestSweep();

  constructor(private readonly o: OriginalKeeperOptions) {
    this.log = o.logger ?? silentLogger;
    this.now = o.now ?? (() => new Date());
  }

  get stats(): KeeperStats {
    return { ...this.count };
  }

  /** Loads the index (no sweep). Used by the cleanup helper and by `start`. */
  async load(): Promise<this> {
    this.index ??= await OriginalsIndex.load(this.o.vaultPath, this.o.remote.userId);
    return this;
  }

  async start(): Promise<this> {
    await this.load();
    this.o.engine.on("pulled", this.onSynced);
    this.o.engine.on("pushed", this.onSynced);
    this.o.engine.on("reconciled", this.onReconciled);
    const pollMs = this.o.pollMs ?? 60_000;
    if (pollMs > 0) {
      this.poll = setInterval(() => void this.handleUploadRequests().catch((e) => this.log.warn("original requests failed", { error: errText(e) })), pollMs);
      this.poll.unref?.();
    }
    // In the background: the daemon, the dropzone and the heartbeat never wait for a sweep of every original.
    this.requestSweep(this.o.sweepDelayMs ?? 5_000);
    return this;
  }

  /** Background sweep, at most one per `minSweepIntervalMs` (bursts of reconciles are coalesced). */
  private requestSweep(delayMs = 0): void {
    if (this.stopped || this.sweepTimer) return;
    const wait = Math.max(delayMs, this.lastSweepAt + (this.o.minSweepIntervalMs ?? 60_000) - Date.now(), 0);
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = undefined;
      void this.sweep().catch((e) => this.log.warn("originals sweep failed", { error: errText(e) }));
    }, wait);
    this.sweepTimer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.sweepTimer);
    this.sweepTimer = undefined;
    clearInterval(this.poll);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.o.engine.off("pulled", this.onSynced);
    this.o.engine.off("pushed", this.onSynced);
    this.o.engine.off("reconciled", this.onReconciled);
    await this.queue.idle();
    await this.index?.save();
  }

  /** Resolves when all scheduled work is done (tests). */
  async idle(): Promise<void> {
    while (this.timers.size || this.sweepTimer) await new Promise((r) => setTimeout(r, 20));
    await this.queue.idle();
  }

  // ===========================================================================
  // dropzone hooks (dropzone.ts calls these instead of archiving the file)
  // ===========================================================================

  /** A file with these bytes was handed over already and waits for its entry: skip it. */
  isPending(hash: string): boolean {
    return !!this.index?.pendingByHash(hash);
  }

  /** The dropzone handed a new file over: it stays where it is until its entry is ready. */
  async handedOver(file: DroppedFile, itemId: string): Promise<void> {
    await this.load();
    this.index.setPending(itemId, { rel: file.rel, hash: file.hash, name: file.name, size: file.size, at: this.now().toISOString(), state: "pending" });
    await this.index.save();
    this.schedule(itemId);
  }

  /**
   * The server knows these bytes already (`itemId`). "adopt": the entry has no original in the folder
   * yet (e.g. it came from the phone), so this file becomes it. "duplicate": the folder has it already,
   * the dropped copy goes to `Doppelt/`.
   */
  async duplicateOf(file: DroppedFile, itemId: string): Promise<"adopt" | "duplicate"> {
    await this.load();
    if (this.index.get(itemId) || this.index.getPending(itemId)) return "duplicate";
    const row = await this.o.remote.getOriginalRow(itemId);
    if (!row || row.status === "archived") return "duplicate";
    const ref = vaultPathOf(originalOf(row.metadata)?.ref);
    if (ref && (await exists(this.abs(ref)))) return "duplicate";
    await this.handedOver(file, itemId);
    return "adopt";
  }

  /** The dropped copy now lies in `Doppelt/`: the entry lists it, "Heute" offers deleting it. */
  async keptDuplicate(itemId: string, rel: string, name: string): Promise<void> {
    this.count.duplicates++;
    const ref = vaultRef(rel);
    if (!ref) return;
    await this.patchFresh(itemId, (row) => {
      const meta = obj(row.metadata);
      const list = duplicatesOf(meta);
      if (list.some((d) => d.ref === ref)) return null;
      return { metadata: { ...meta, duplicates: [...list, { ref, name, at: this.now().toISOString(), state: "kept" }] as unknown as Json } };
    });
  }

  /** Sub-folder of the dropzone for dropped copies, in the account's language (`Doppelt` / `Duplicates`). */
  duplicatesDir(): string {
    return getLocale() === "en" ? DROPZONE_DUPLICATES_DIRS.en : DROPZONE_DUPLICATES_DIRS.de;
  }

  // ===========================================================================
  // sweep
  // ===========================================================================

  /** Looks at every entry with an original (start, each reconcile, cleanup helper). */
  sweep(opts: SweepOptions = {}): Promise<KeeperStep[]> {
    return this.queue.run(async () => {
      await this.load();
      this.lastSweepAt = Date.now();
      this.binaries = null;
      this.settingsCache = null;
      const steps: KeeperStep[] = [];
      const rows = await this.o.remote.listOriginalRows();
      this.refsInUse = new Map();
      for (const row of rows) {
        const rel = vaultPathOf(originalOf(row.metadata)?.ref);
        if (rel) this.refsInUse.set(pathKey(rel), row.id);
      }
      const seen = new Set<string>();
      for (const row of rows) {
        seen.add(row.id);
        try {
          await this.ensure(row, opts, steps);
        } catch (error) {
          this.log.warn("original not handled", { id: row.id, error: errText(error) });
        }
      }
      // Dropzone files whose entry has no Storage copy (text notes, still queued) or is gone.
      for (const [id, p] of this.index.pendingEntries()) {
        if (seen.has(id)) continue;
        const row = await this.o.remote.getOriginalRow(id).catch(() => undefined);
        if (row === undefined) continue; // unknown (offline): try again next time
        if (row) {
          await this.ensure(row, opts, steps).catch((error) => this.log.warn("original not handled", { id, error: errText(error) }));
          continue;
        }
        // Deleted in the app before it was filed.
        steps.push({ id, action: "release", from: p.rel });
        if (!opts.dryRun) await this.release(id, p);
      }
      if (!opts.dryRun) {
        await this.handleUploadRequestsNow(steps);
        await this.flushVerified();
        await this.index.save();
      }
      this.verifiedNow.clear();
      return steps;
    });
  }

  /** Reports the files found in the folder during this run (one request). */
  private async flushVerified(): Promise<void> {
    if (!this.verifiedNow.size) return;
    const rows = [...this.verifiedNow].map(([itemId, hash]) => ({ itemId, hash }));
    this.verifiedNow.clear();
    await this.o.remote.markOriginalsVerified(rows).catch((e) => this.log.warn("original checks not reported", { error: errText(e) }));
  }

  private schedule(id: string): void {
    if (this.stopped || !this.index) return;
    clearTimeout(this.timers.get(id));
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        void this.queue
          .run(async () => {
            const row = await this.o.remote.getOriginalRow(id);
            if (row) await this.ensure(row, {}, []);
            await this.flushVerified();
            await this.index.save();
          })
          .catch((e) => this.log.warn("original not handled", { id, error: errText(e) }));
      }, this.o.debounceMs ?? 300),
    );
  }

  private async ensure(row: OriginalRow, opts: SweepOptions, steps: KeeperStep[]): Promise<void> {
    const pending = this.index.getPending(row.id);
    if (row.status === "archived") {
      if (pending) {
        steps.push({ id: row.id, action: "release", from: pending.rel });
        if (!opts.dryRun) await this.release(row.id, pending);
      }
      return;
    }
    const meta = obj(row.metadata);
    const filing = filingOf(meta);

    if (!opts.dryRun) await this.deleteRequestedDuplicates(row, steps);

    // "Rückgängig" from the app.
    if (filing?.request?.action === "undo") {
      if (!opts.dryRun) await this.undo(row, steps);
      return;
    }

    // A dropzone file waiting for its entry.
    if (pending) {
      if (!(await exists(this.abs(pending.rel)))) {
        // The user took it out of the dropzone before it was filed: leave it where it went.
        if (!opts.dryRun) {
          this.index.deletePending(row.id);
          await this.patchFresh(row.id, (r) => ({ metadata: { ...obj(r.metadata), filing: { state: "undone", from: vaultRef(pending.rel), to: null, at: this.now().toISOString(), by: "dropzone" } } }));
        }
        return;
      }
      if (ingestBusy(row)) return;
      const settings = await this.settings();
      const placement = placementOf(meta);
      const placeRequested = filing?.request?.action === "place";
      const target = filing?.request?.action === "place" ? filing.request.target : undefined;
      // File memory: next to the related files in a source folder of this PC (an answer "File here" = the vault).
      if (this.o.placer && !row.is_manual_placement && !(placeRequested && target !== "source") && !(filing?.state === "undone" && !placeRequested)) {
        if (filing?.state === "ask" && filing.proposal && !placeRequested) return; // asked already, waits for the answer
        const proposal: SourcePlacement | null =
          target === "source" && filing?.proposal
            ? { ...filing.proposal, neighbours: 0 }
            : await this.o.placer.propose(row, filingHintOf(meta).kind ?? null).catch((e: unknown) => {
                this.log.warn("file memory proposal failed", { id: row.id, error: e instanceof Error ? e.message : String(e) });
                return null;
              });
        if (proposal) {
          const sure = target === "source" || (settings.threshold < 1 && !placement?.review && proposal.confidence >= settings.threshold);
          if (sure) {
            const done = await this.placeInSource(row, pending, proposal, opts, steps);
            if (done === "filed") return;
            if (done === "gone" && target === "source" && !opts.dryRun) {
              // The folder is gone meanwhile: ask again, without it (never creates the folder).
              await this.patchFresh(row.id, (r) => ({ metadata: { ...obj(r.metadata), filing: { ...obj(obj(r.metadata).filing), state: "ask", request: null, proposal: null } } }));
              return;
            }
            if (target === "source") return; // that source is not set up on this PC: another PC files it
          } else {
            steps.push({ id: row.id, action: "ask", from: pending.rel, to: formatSourceRef(proposal.source, proposal.folder || ".") });
            if (filing?.state !== "ask") this.count.asked++;
            if (!opts.dryRun) {
              this.index.setPending(row.id, { ...pending, state: "ask" });
              const at = this.now().toISOString();
              await this.patchFresh(row.id, (r) => ({
                metadata: {
                  ...obj(r.metadata),
                  filing: { state: "ask", from: vaultRef(pending.rel), to: null, at, by: "dropzone", proposal: { source: proposal.source, folder: proposal.folder, confidence: proposal.confidence } },
                },
              }));
            }
            return;
          }
        }
      }
      const decision =
        filing?.state === "undone" && !placeRequested
          ? "ask"
          : filingDecision({
              confidence: placement?.confidence ?? null,
              review: placement?.review ?? false,
              isManualPlacement: !!row.is_manual_placement,
              threshold: settings.threshold,
              placeRequested,
            });
      if (decision === "ask") {
        if (filing?.state !== "ask" && filing?.state !== "undone") {
          steps.push({ id: row.id, action: "ask", from: pending.rel });
          this.count.asked++;
          if (!opts.dryRun) {
            this.index.setPending(row.id, { ...pending, state: "ask" });
            await this.patchFresh(row.id, (r) => ({
              metadata: { ...obj(r.metadata), filing: { state: "ask", from: vaultRef(pending.rel), to: null, at: this.now().toISOString(), by: "dropzone" } },
            }));
          }
        }
        return;
      }
      await this.place(row, { kind: "local", rel: pending.rel, name: pending.name, hash: pending.hash, size: pending.size }, "dropzone", opts, steps);
      if (!opts.dryRun) this.index.deletePending(row.id);
      return;
    }

    // An original we know in the folder: check it, keep the pair together.
    if (this.index.get(row.id)) {
      await this.keepPair(row, opts, steps);
      return;
    }

    // Not indexed yet: is it in the folder already (other PC, OneDrive, a lost index)?
    const original = originalOf(meta);
    // In a source folder of the PC (file memory: filed next to related files, or a promoted file): it stays
    // there; never pulled into the vault.
    const inSource = parseSourceRef(original?.ref);
    if (inSource && inSource.source !== VAULT_SOURCE) return;
    const atRef = vaultPathOf(original?.ref);
    if (atRef && (await exists(this.abs(atRef)))) {
      const st = await statIfExists(this.abs(atRef));
      if (st?.isFile()) {
        steps.push({ id: row.id, action: "adopt", to: atRef });
        if (!opts.dryRun) {
          const hash = await hashFile(this.abs(atRef));
          this.index.set(row.id, { rel: atRef, hash, size: st.size, mtimeMs: st.mtimeMs, verifiedAt: Date.now() });
          await this.keepPair(row, opts, steps);
        }
        return;
      }
    }
    // Confirmed elsewhere but not here: the folder sync (OneDrive) brings it, or the user removed it.
    // Never download a second copy then. Filing undone or still asked: the file is not wanted here.
    // Gone from the folder (`missing_since`): only the cleanup helper brings it back.
    if (original?.confirmed_at || filing?.state === "ask" || filing?.state === "undone") return;
    if (obj(meta.original).missing_since && !opts.backfill) return;
    if (!row.file_storage_path || ingestBusy(row)) return;
    const young = this.now().getTime() - Date.parse(row.created_at) <= (this.o.autoFetchDays ?? 30) * DAY;
    if (!young && !opts.backfill) return;
    const name = typeof meta.original_file_name === "string" ? meta.original_file_name : basenameRel(row.file_storage_path);
    // Next to the entry's .md as it is now: the entry keeps its name and folder. No .md yet: next event.
    const mdRel = this.o.engine.trackedPath(row.id);
    if (!mdRel) return;
    if (opts.dryRun) {
      steps.push({ id: row.id, action: "fetch", from: row.file_storage_path, to: await this.besideEntry(row, mdRel, name) });
      return;
    }
    const bytes = await this.o.remote.downloadOriginal(row.file_storage_path, row.file_mime_type);
    if (!bytes) return;
    await this.fetchBeside(row, mdRel, { bytes, name, hash: await fileHash(bytes) }, opts.backfill && !young ? "cleanup" : "sync", steps);
  }

  // ===========================================================================
  // filing
  // ===========================================================================

  private async plannedTarget(row: OriginalRow, name: string): Promise<string> {
    const ext = extFor(name, row.file_storage_path, row.file_mime_type);
    const folder = localFolderPath(filingFolderOf(row));
    const stem = await this.freeStem(folder, renderFilingStem((await this.settings()).vault.filing_template, filingFacts(row, this.now()), ext), ext, row.id);
    return joinRel(folder, fileNameOf(stem, ext));
  }

  /** Where a fetched original goes: next to the entry's `.md`, named after it (` (2)` if that is taken). */
  private async besideEntry(row: OriginalRow, mdRel: string, name: string): Promise<string> {
    const ext = extFor(name, row.file_storage_path, row.file_mime_type);
    const folder = dirnameRel(mdRel);
    const stem = await this.freeStem(folder, stemOf(mdRel), ext, row.id);
    return joinRel(folder, fileNameOf(stem, ext));
  }

  /**
   * An original from Storage into the folder, next to the entry as it is (sync and cleanup helper): the entry
   * is never renamed or moved, only `metadata.original` and the embed line are written. The bytes came from
   * Storage, so the folder and Storage hold the same file: confirmed.
   */
  private async fetchBeside(row: OriginalRow, mdRel: string, src: { bytes: Uint8Array; name: string; hash: string }, by: FilingBy, steps: KeeperStep[]): Promise<void> {
    const target = await this.besideEntry(row, mdRel, src.name);
    steps.push({ id: row.id, action: "fetch", from: row.file_storage_path, to: target });
    const abs = this.abs(target);
    if (await exists(abs)) throw new Error(`target exists: ${target}`); // freeStem checked it; never overwrite
    await writeBytesAtomic(abs, src.bytes);
    const st = await statIfExists(abs);
    const size = st?.size ?? src.bytes.byteLength;
    this.index.set(row.id, { rel: target, hash: src.hash, size, mtimeMs: st?.mtimeMs ?? 0, verifiedAt: Date.now() });
    this.binaries = null;
    this.count.fetched++;
    this.log.info("original fetched", { id: row.id, to: target });
    const fileName = basenameRel(target);
    const ref = vaultRef(target);
    await this.patchFresh(row.id, (r) => {
      const meta = obj(r.metadata);
      const prev = originalOf(meta);
      return {
        content_md: withOriginalEmbed(r.content_md ?? "", fileName, prev ? basenameRel(vaultPathOf(prev.ref) ?? "") : null),
        metadata: {
          ...meta,
          original: {
            ref,
            hash: src.hash,
            size_bytes: size,
            mime_type: r.file_mime_type ?? mimeForUpload(fileName),
            confirmed_at: this.now().toISOString(),
            placed_by: by,
          },
        },
      };
    });
    this.index.set(row.id, { ...this.index.get(row.id)!, recorded: ref ?? undefined });
    this.verifiedNow.set(row.id, src.hash);
    await this.o.remote.markOriginalCached(row.id, size, src.hash).catch(() => {});
  }

  /**
   * Compares the entry's Storage copy with the bytes in the folder. "none": there is no Storage copy;
   * "unknown": it could not be read (tried again after STORAGE_RECHECK_MS). Only "same" and "none" let
   * md-sync confirm the original (and with that let the web prune Storage later).
   */
  private async storageMatches(row: OriginalRow, hash: string): Promise<"none" | "same" | "differs" | "unknown"> {
    if (!row.file_storage_path) return "none";
    const tried = this.storageTried.get(row.id);
    if (tried && Date.now() - tried < STORAGE_RECHECK_MS) return "unknown";
    const bytes = await this.o.remote.downloadOriginal(row.file_storage_path, row.file_mime_type).catch(() => null);
    if (!bytes) {
      this.storageTried.set(row.id, Date.now());
      return "unknown";
    }
    if ((await fileHash(bytes)) === hash) {
      this.storageTried.delete(row.id);
      return "same";
    }
    this.storageTried.set(row.id, Date.now());
    this.log.info("original in the folder differs from Storage: Storage keeps its copy", { id: row.id });
    return "differs";
  }

  /** Dropzone: renames the original after the template and puts it next to the entry, which gets the same name. */
  private async place(
    row: OriginalRow,
    src: { kind: "local"; rel: string; name: string; hash: string; size: number },
    by: FilingBy,
    opts: SweepOptions,
    steps: KeeperStep[],
  ): Promise<void> {
    const target = await this.plannedTarget(row, src.name);
    const from = src.rel;
    steps.push({ id: row.id, action: "file", from, to: target });
    if (opts.dryRun) return;
    const abs = this.abs(target);
    if (await exists(abs)) throw new Error(`target exists: ${target}`); // freeStem checked it; never overwrite
    await moveFile(this.abs(src.rel), abs);
    const st = await statIfExists(abs);
    this.index.set(row.id, { rel: target, hash: src.hash, size: st?.size ?? src.size, mtimeMs: st?.mtimeMs ?? 0, verifiedAt: Date.now() });
    this.binaries = null;
    this.count.filed++;
    this.log.info("original filed", { id: row.id, to: target });
    // Confirmed only when Storage holds the same bytes (or has no copy): otherwise Storage keeps its own.
    const storage = await this.storageMatches(row, src.hash);
    const confirmed = storage === "same" || storage === "none";

    const folderPath = filingFolderOf(row);
    const moveFolder = folderPath !== canonicalFolderPath(row.folder_path);
    const folderId = moveFolder ? await this.ensureFolder(folderPath) : undefined;
    const stem = stemOf(target.replace(/\.[^./]+$/, ".md"));
    const fileName = basenameRel(target);
    const now = this.now().toISOString();
    await this.patchFresh(row.id, (r) => {
      const meta = obj(r.metadata);
      const prev = originalOf(meta);
      return {
        slug: stem,
        content_md: withOriginalEmbed(r.content_md ?? "", fileName, prev ? basenameRel(vaultPathOf(prev.ref) ?? "") : null),
        ...(moveFolder ? { folder_path: folderPath, folder_id: folderId ?? null } : {}),
        metadata: {
          ...meta,
          original_name: (typeof meta.original_name === "string" && meta.original_name) || (typeof meta.original_file_name === "string" && meta.original_file_name) || src.name,
          original: {
            ref: vaultRef(target),
            hash: src.hash,
            size_bytes: st?.size ?? src.size,
            mime_type: r.file_mime_type ?? mimeForUpload(fileName),
            confirmed_at: confirmed ? now : null,
            placed_by: by,
          },
          filing: {
            state: "filed",
            from: from ? vaultRef(from) : null,
            to: vaultRef(target),
            at: now,
            by,
            previous_stem: r.slug || null,
          },
        },
      };
    });
    if (confirmed) this.index.set(row.id, { ...this.index.get(row.id)!, recorded: vaultRef(target) ?? undefined });
    this.verifiedNow.set(row.id, src.hash);
    if (storage === "same") await this.o.remote.markOriginalCached(row.id, st?.size ?? src.size, src.hash).catch(() => {});
  }

  /**
   * Dropzone, file memory: renames the original after the template and puts it into the proposed source folder,
   * next to the related files (never over one of them). The entry stays where it is and is not renamed;
   * Storage keeps its copy (md-sync does not watch source folders the way it watches the vault).
   * False when that source is not set up on this PC.
   */
  private async placeInSource(row: OriginalRow, pending: PendingEntry, p: SourcePlacement, opts: SweepOptions, steps: KeeperStep[]): Promise<"filed" | "unreachable" | "gone"> {
    const dirAbs = this.o.placer?.folderAbs(p.source, p.folder) ?? null;
    if (!dirAbs) return "unreachable";
    if (!(await statIfExists(dirAbs))?.isDirectory()) return "gone";
    const ext = extFor(pending.name, row.file_storage_path, row.file_mime_type);
    const base = renderFilingStem((await this.settings()).vault.filing_template, filingFacts(row, this.now()), ext);
    const names = await namesIn(dirAbs);
    const stem = nextFreeStem(base, (s) => names.has(fileNameOf(s, ext).toLowerCase()));
    const fileName = fileNameOf(stem, ext);
    const ref = formatSourceRef(p.source, p.folder ? `${p.folder}/${fileName}` : fileName);
    if (!ref) return "unreachable";
    steps.push({ id: row.id, action: "file-source", from: pending.rel, to: ref });
    if (opts.dryRun) return "filed";
    await moveNoOverwrite(this.abs(pending.rel), path.join(dirAbs, fileName));
    this.index.deletePending(row.id);
    this.binaries = null;
    this.count.filed++;
    this.log.info("original filed next to related files", { id: row.id, to: ref });
    const now = this.now().toISOString();
    await this.patchFresh(row.id, (r) => {
      const meta = obj(r.metadata);
      return {
        metadata: {
          ...meta,
          original_name: (typeof meta.original_name === "string" && meta.original_name) || (typeof meta.original_file_name === "string" && meta.original_file_name) || pending.name,
          original: { ref, hash: pending.hash, size_bytes: pending.size, mime_type: r.file_mime_type ?? mimeForUpload(fileName), confirmed_at: null, placed_by: "dropzone" },
          filing: { state: "filed", from: vaultRef(pending.rel), to: ref, at: now, by: "dropzone", previous_stem: null, proposal: { source: p.source, folder: p.folder, confidence: p.confidence } },
        },
      };
    });
    return "filed";
  }

  /** "Rückgängig" of a filing into a source folder: the file goes back into the dropzone (never over a file). */
  private async undoSource(row: OriginalRow, steps: KeeperStep[]): Promise<boolean> {
    const filing = filingOf(row.metadata);
    const to = parseSourceRef(filing?.to);
    if (!filing || filing.state !== "filed" || !to || to.source === VAULT_SOURCE) return false;
    const clear = () => this.patchFresh(row.id, (r) => ({ metadata: { ...obj(r.metadata), filing: { ...obj(obj(r.metadata).filing), request: null } } }));
    const dirAbs = this.o.placer?.folderAbs(to.source, parentOf(to.path)) ?? null;
    const backTo = vaultPathOf(filing.from);
    if (!dirAbs) return true; // that source is not on this PC: another PC undoes it
    const fileAbs = path.join(dirAbs, to.path.slice(to.path.lastIndexOf("/") + 1));
    if (!backTo || !(await exists(fileAbs))) {
      await clear(); // moved or removed by the user meanwhile: nothing Kortex may touch
      return true;
    }
    const dir = dirnameRel(backTo);
    const ext = extensionOf(backTo);
    const stem = await this.freeStem(dir, basenameRel(backTo).replace(/\.[^.]+$/, ""), ext, row.id);
    const target = joinRel(dir, fileNameOf(stem, ext));
    steps.push({ id: row.id, action: "undo", from: filing.to, to: target });
    await moveNoOverwrite(fileAbs, this.abs(target));
    const st = await statIfExists(this.abs(target));
    this.index.setPending(row.id, { rel: target, hash: originalOf(row.metadata)?.hash ?? (await hashFile(this.abs(target))), name: basenameRel(target), size: st?.size ?? 0, at: this.now().toISOString(), state: "ask" });
    this.binaries = null;
    this.log.info("filing undone", { id: row.id, to: target });
    const now = this.now().toISOString();
    await this.patchFresh(row.id, (r) => {
      const m = obj(r.metadata);
      return {
        metadata: {
          ...m,
          original: { ...obj(m.original), ref: vaultRef(target) },
          filing: { state: "undone", from: filing.to, to: vaultRef(target), at: now, by: filing.by, request: null },
        },
      };
    });
    return true;
  }

  /** First free stem in `folder`: neither `<stem>.md` (another entry) nor `<stem>.<ext>` may exist. */
  private async freeStem(folder: string, base: string, ext: string, id: string): Promise<string> {
    let names: Set<string>;
    try {
      names = new Set((await readdir(this.abs(folder))).map((n) => pathKey(n)));
    } catch {
      names = new Set();
    }
    const ownMd = this.o.engine.trackedPath(id);
    const ownOriginal = this.index.get(id)?.rel ?? this.index.getPending(id)?.rel;
    return nextFreeStem(base, (s) => {
      const md = joinRel(folder, `${s}.md`);
      const orig = joinRel(folder, fileNameOf(s, ext));
      return (names.has(pathKey(`${s}.md`)) && !samePath(md, ownMd)) || (names.has(pathKey(fileNameOf(s, ext))) && !samePath(orig, ownOriginal));
    });
  }

  // ===========================================================================
  // pairs: .md and original stay together
  // ===========================================================================

  private async keepPair(row: OriginalRow, opts: SweepOptions, steps: KeeperStep[]): Promise<void> {
    let entry = this.index.get(row.id);
    if (!entry) return;
    const verified = await this.index.verify(this.o.vaultPath, row.id);
    if (!verified) {
      // The original is not where we left it: renamed or moved by the user? Find it by its hash.
      const found = await this.findByHash(row.id, entry);
      if (!found) {
        this.log.warn("original missing in the folder: Storage keeps its copy", { id: row.id, path: entry.rel });
        if (!opts.dryRun) {
          this.index.delete(row.id);
          // Never let the web prune the only copy left: the folder no longer has the file.
          await this.patchFresh(row.id, (r) => {
            const m = obj(r.metadata);
            const o = obj(m.original);
            // `missing_since`: not fetched back on its own (the user may have removed it on purpose);
            // the cleanup helper can restore it, and a PC that still has it confirms it again.
            return o.confirmed_at || !o.missing_since ? { metadata: { ...m, original: { ...o, confirmed_at: null, missing_since: this.now().toISOString() } } } : null;
          });
        }
        return;
      }
      steps.push({ id: row.id, action: "follow-original", from: entry.rel, to: found.rel });
      if (opts.dryRun) return;
      this.index.set(row.id, { rel: found.rel, hash: entry.hash, size: found.size, mtimeMs: found.mtimeMs, verifiedAt: Date.now() });
      this.count.followed++;
      await this.followOriginal(row, entry.rel, found.rel);
      return;
    }
    entry = this.index.get(row.id)!;
    if (!opts.dryRun && row.file_storage_path) this.verifiedNow.set(row.id, verified.hash);
    if (verified.changed && !opts.dryRun) {
      // Edited in place (annotated PDF): the entry's record follows the new bytes.
      await this.patchFresh(row.id, (r) => {
        const meta = obj(r.metadata);
        const orig = obj(meta.original);
        return orig.hash === verified.hash ? null : { metadata: { ...meta, original: { ...orig, hash: verified.hash, size_bytes: entry!.size } } };
      });
    }
    // Where the entry's .md is now. The engine may not have pulled the latest name yet: then wait for it.
    const mdRel = this.o.engine.trackedPath(row.id);
    if (!mdRel) return;
    const folder = localFolderPath(canonicalFolderPath(row.folder_path));
    const rowStem = sanitizeName(row.slug || row.title);
    const mdStem = stemOf(mdRel);
    if (pathKey(dirnameRel(mdRel)) !== pathKey(folder)) return;
    if (!sameName(mdStem, rowStem) && !sameName(mdStem, `${rowStem}-${row.id.slice(0, 8)}`)) return;
    const ext = extensionOf(entry.rel);
    const expected = joinRel(dirnameRel(mdRel), fileNameOf(mdStem, ext));
    // Only a file Kortex put there itself follows its entry; a file the user placed is never moved.
    const original = originalOf(row.metadata);
    const filing = filingOf(row.metadata);
    const placedByKortex = !!original && (!!original.placed_by || (filing?.state === "filed" && original.ref === filing.to));
    if (samePath(entry.rel, expected) || !placedByKortex) {
      if (!opts.dryRun) await this.ensureRecord(row, entry.rel);
      return;
    }
    if (await exists(this.abs(expected))) {
      this.log.warn("original stays: its new name is taken", { id: row.id, path: entry.rel, wanted: expected });
      if (!opts.dryRun) await this.ensureRecord(row, entry.rel);
      return;
    }
    steps.push({ id: row.id, action: "follow-md", from: entry.rel, to: expected });
    if (opts.dryRun) return;
    await moveFile(this.abs(entry.rel), this.abs(expected));
    const st = await statIfExists(this.abs(expected));
    this.index.set(row.id, { ...entry, rel: expected, mtimeMs: st?.mtimeMs ?? entry.mtimeMs, recorded: undefined });
    this.binaries = null;
    this.count.followed++;
    this.log.info("original followed its entry", { id: row.id, from: entry.rel, to: expected });
    await this.ensureRecord(row, expected, basenameRel(entry.rel));
  }

  /**
   * `metadata.original.ref` and the embed line name where the original is. An unconfirmed original is
   * confirmed only when Storage has no copy or exactly these bytes (else Storage keeps its copy).
   * Once written, the index remembers it (`recorded`), so a sweep does not read every entry again.
   */
  private async ensureRecord(row: OriginalRow, rel: string, previousName?: string): Promise<void> {
    const ref = vaultRef(rel);
    const entry = this.index.get(row.id);
    const current = originalOf(row.metadata);
    if (!ref || !entry) return;
    if (!previousName && entry.recorded === ref && current?.ref === ref && current.confirmed_at) return;
    let confirmAt: string | null = current?.confirmed_at ?? null;
    let storageHash: string | null = null;
    if (!confirmAt) {
      const storage = await this.storageMatches(row, entry.hash);
      if (storage === "same" || storage === "none") confirmAt = this.now().toISOString();
      if (storage === "same") storageHash = entry.hash;
    }
    const fileName = basenameRel(rel);
    await this.patchFresh(row.id, (r) => {
      const m = obj(r.metadata);
      const o = obj(m.original);
      const next = withOriginalEmbed(r.content_md ?? "", fileName, previousName ?? (o.ref ? basenameRel(vaultPathOf(o.ref) ?? "") : null));
      const confirmed = (typeof o.confirmed_at === "string" && o.confirmed_at) || confirmAt || null;
      const hash = typeof o.hash === "string" && o.hash ? o.hash : entry.hash;
      const sameRecord = o.ref === ref && o.confirmed_at === confirmed && o.hash === hash && !o.missing_since;
      if (sameRecord && next === (r.content_md ?? "")) return null;
      const { missing_since: _found, ...rest } = o as Record<string, Json>;
      void _found;
      return {
        ...(next !== (r.content_md ?? "") ? { content_md: next } : {}),
        ...(sameRecord ? {} : { metadata: { ...m, original: { ...rest, ref, hash, confirmed_at: confirmed } } }),
      };
    });
    if (confirmAt) this.index.set(row.id, { ...entry, recorded: ref });
    if (storageHash) await this.o.remote.markOriginalCached(row.id, entry.size, storageHash).catch(() => {});
  }

  /** The user renamed or moved the original: the entry takes its name and folder. */
  private async followOriginal(row: OriginalRow, fromRel: string, toRel: string): Promise<void> {
    const stem = basenameRel(toRel).replace(/\.[^.]+$/, "");
    const dir = dirnameRel(toRel);
    const sameFolder = pathKey(dir) === pathKey(localFolderPath(canonicalFolderPath(row.folder_path)));
    const folderId = sameFolder ? undefined : await this.ensureFolder(dir);
    this.log.info("entry follows its original", { id: row.id, from: fromRel, to: toRel });
    await this.patchFresh(row.id, (r) => {
      const meta = obj(r.metadata);
      return {
        slug: stem,
        content_md: withOriginalEmbed(r.content_md ?? "", basenameRel(toRel), basenameRel(fromRel)),
        ...(sameFolder ? {} : { folder_path: dir, folder_id: folderId ?? null, is_manual_placement: true }),
        metadata: { ...meta, original: { ...obj(meta.original), ref: vaultRef(toRel) } },
      };
    });
  }

  /**
   * The lost original of `id` elsewhere in the folder: same size and hash, not the original of another
   * entry (index or any entry's `metadata.original.ref`), and changed (moved, renamed, written) after the
   * file was last seen at its old place, so an old unrelated copy is never taken for it.
   */
  private async findByHash(id: string, entry: OriginalEntry): Promise<BinaryFile | null> {
    this.binaries ??= await listBinaries(this.o.vaultPath, [DROPZONE_FOLDER]);
    const known = new Set(this.index.entries().filter(([other]) => other !== id).map(([, e]) => pathKey(e.rel)));
    for (const [key, owner] of this.refsInUse) if (owner !== id) known.add(key);
    const since = (entry.verifiedAt ?? 0) - (this.o.clockSlackMs ?? CLOCK_SLACK_MS);
    for (const b of this.binaries) {
      if (b.size !== entry.size || known.has(pathKey(b.rel))) continue;
      if (Math.max(b.mtimeMs, b.ctimeMs) < since) continue;
      if ((await hashFile(this.abs(b.rel)).catch(() => null)) === entry.hash) return b;
    }
    return null;
  }

  // ===========================================================================
  // undo, duplicates, release
  // ===========================================================================

  /** "Rückgängig": the original goes back where it came from, the entry gets its old name again. */
  private async undo(row: OriginalRow, steps: KeeperStep[]): Promise<void> {
    if (await this.undoSource(row, steps)) return;
    const meta = obj(row.metadata);
    const filing = filingOf(meta);
    const entry = this.index.get(row.id);
    const backTo = vaultPathOf(filing?.from);
    const clear = () => this.patchFresh(row.id, (r) => ({ metadata: { ...obj(r.metadata), filing: { ...obj(obj(r.metadata).filing), request: null } } }));
    if (!filing || filing.state !== "filed" || !entry || !backTo) {
      await clear(); // nothing to undo (not from the dropzone, or done already)
      return;
    }
    const dir = dirnameRel(backTo);
    const ext = extensionOf(backTo);
    const stem = await this.freeStem(dir, basenameRel(backTo).replace(/\.[^.]+$/, ""), ext, row.id);
    const target = joinRel(dir, fileNameOf(stem, ext));
    steps.push({ id: row.id, action: "undo", from: entry.rel, to: target });
    if (!(await exists(this.abs(entry.rel)))) {
      await clear();
      return;
    }
    await moveFile(this.abs(entry.rel), this.abs(target));
    this.index.delete(row.id);
    this.index.setPending(row.id, { rel: target, hash: entry.hash, name: basenameRel(target), size: entry.size, at: this.now().toISOString(), state: "ask" });
    this.binaries = null;
    this.log.info("filing undone", { id: row.id, to: target });
    const now = this.now().toISOString();
    await this.patchFresh(row.id, (r) => {
      const m = obj(r.metadata);
      return {
        ...(filing.previous_stem ? { slug: filing.previous_stem } : {}),
        content_md: withoutOriginalEmbed(r.content_md ?? "", basenameRel(entry.rel)),
        metadata: {
          ...m,
          original: { ...obj(m.original), ref: vaultRef(target) },
          filing: { state: "undone", from: vaultRef(entry.rel), to: vaultRef(target), at: now, by: filing.by, request: null },
        },
      };
    });
  }

  /** Dropped copies the user chose to delete in "Heute": into `.kortex/trash/` (recoverable). */
  private async deleteRequestedDuplicates(row: OriginalRow, steps: KeeperStep[]): Promise<void> {
    const wanted = duplicatesOf(row.metadata).filter((d) => d.state === "delete_requested");
    if (!wanted.length) return;
    const done = new Set<string>();
    for (const d of wanted) {
      const rel = vaultPathOf(d.ref);
      // Only copies Kortex put into Doppelt/ itself, never another file of the folder.
      if (!rel || !Object.values(DROPZONE_DUPLICATES_DIRS).some((dir) => pathKey(rel).startsWith(pathKey(`${DROPZONE_FOLDER}/${dir}/`)))) continue;
      steps.push({ id: row.id, action: "delete-duplicate", from: rel });
      if (await exists(this.abs(rel))) await moveToTrash(this.o.vaultPath, this.abs(rel), this.now());
      done.add(d.ref);
    }
    if (!done.size) return;
    await this.patchFresh(row.id, (r) => {
      const m = obj(r.metadata);
      return { metadata: { ...m, duplicates: duplicatesOf(m).map((d) => (done.has(d.ref) ? { ...d, state: "deleted" } : d)) as unknown as Json } };
    });
  }

  /** The entry is gone before its file was filed: the file is put aside, never deleted. */
  private async release(id: string, p: PendingEntry): Promise<void> {
    this.index.deletePending(id);
    if (!(await exists(this.abs(p.rel)))) return;
    const dir = joinRel(DROPZONE_FOLDER, DROPZONE_PROCESSED_DIR, this.now().toISOString().slice(0, 10));
    const ext = extensionOf(p.rel);
    const stem = await this.freeStem(dir, basenameRel(p.rel).replace(/\.[^.]+$/, ""), ext, id);
    await moveFile(this.abs(p.rel), this.abs(joinRel(dir, fileNameOf(stem, ext))));
  }

  // ===========================================================================
  // display cache: upload a pruned original again when someone opens it
  // ===========================================================================

  handleUploadRequests(): Promise<void> {
    return this.queue.run(async () => {
      await this.load();
      await this.handleUploadRequestsNow([]);
      await this.index.save();
    });
  }

  private async handleUploadRequestsNow(steps: KeeperStep[]): Promise<void> {
    const ids = await this.o.remote.listOriginalRequests().catch(() => [] as string[]);
    for (const id of ids) {
      const entry = this.index.get(id);
      if (!entry) continue; // not on this PC (another device may have it)
      try {
        const verified = await this.index.verify(this.o.vaultPath, id);
        if (!verified) continue;
        const row = await this.o.remote.getOriginalRow(id);
        if (!row) continue;
        const ext = extensionOf(entry.rel) || "bin";
        const mime = row.file_mime_type ?? mimeForUpload(entry.rel);
        // A new path names its bucket, so every reader finds it whatever the row's mime type says.
        const key = row.file_storage_path ?? `${bucketForMime(mime)}/${storagePath(this.o.remote.userId, `${id}.${ext}`)}`;
        const bytes = new Uint8Array(await readFile(this.abs(entry.rel)));
        await this.o.remote.uploadOriginal(key, bytes, mime);
        if (!row.file_storage_path) await this.o.remote.patchItem(id, { file_storage_path: key });
        await this.o.remote.markOriginalCached(id, bytes.byteLength, await fileHash(bytes));
        steps.push({ id, action: "upload", from: entry.rel, to: key });
        this.count.uploaded++;
        this.log.info("original uploaded on request", { id });
      } catch (error) {
        this.log.warn("original upload failed", { id, error: errText(error) });
      }
    }
  }

  // ===========================================================================
  // helpers
  // ===========================================================================

  private abs(rel: string): string {
    return toAbs(this.o.vaultPath, rel);
  }

  private async settings(): Promise<{ threshold: number; vault: VaultOptions }> {
    if (this.settingsCache && Date.now() - this.settingsCache.at < 60_000) return this.settingsCache;
    const s = (await this.o.remote.getUserSettings().catch(() => null)) as (Record<string, unknown> & object) | null;
    this.settingsCache = { at: Date.now(), threshold: thresholdOf(s?.auto_place_threshold), vault: vaultOptionsOf(s?.vault_options) };
    return this.settingsCache;
  }

  private async ensureFolder(folderPath: string): Promise<string | null> {
    let parentId: string | null = null;
    let current = "";
    for (const segment of folderPath.split("/").filter(Boolean)) {
      current = joinRel(current, segment);
      const f = await this.o.remote.createFolder({ folder_path: current, name: segment, slug: slugify(segment), parent_id: parentId });
      parentId = f.id;
    }
    return parentId;
  }

  /** Read-modify-write on the freshest row; `build` returns null when nothing has to change. */
  private async patchFresh(id: string, build: (row: OriginalRow) => ItemPatch | null): Promise<void> {
    const row = await this.o.remote.getOriginalRow(id);
    if (!row) return;
    const patch = build(row);
    if (patch && Object.keys(patch).length) await this.o.remote.patchItem(id, patch);
  }
}
