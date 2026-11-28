import { createHash } from "node:crypto";
import type { Dirent, Stats } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { setImmediate as yieldToLoop } from "node:timers/promises";
import { chunkRows, extractLocalText, sourceFileChunks } from "@kortex/ai-core";
import {
  canEvaluate,
  effectiveTier,
  extOf,
  fileKindOf,
  folderCardLocation,
  hasLocalText,
  inNightWindow,
  isIgnoredDirName,
  isIgnoredFileName,
  isProjectMarker,
  isSecretFileName,
  isSensitiveSourceFolder,
  KORTEX_MARKER,
  MAX_FILE_NAME_CHARS,
  MAX_FILE_PATH_CHARS,
  sourceFileRef,
  normalizeSourcePath,
  parentOf,
  ruleFor,
  type FileTier,
  type Json,
  type SourceFileRecord,
} from "@kortex/db";
import {
  budgetShare,
  fileMemorySettings,
  localFoldersSettings,
  parsePluginsState,
  renderFolderCard,
  resolveOne,
  sensitiveSettingBroken,
  type FileMemorySettings,
  type SectionLocale,
  type SourceFolder,
} from "@kortex/plugins";
import { exists, readTextIfExists, statIfExists, writeFileAtomic } from "../fs-utils";
import { hashFile } from "../originals-index";
import type { Logger } from "../logger";
import type { FileAi } from "./ai";
import { readPhotoMeta } from "./exif";
import { FileMemoryMissingError, type FileIndexRemote, type IndexedFile } from "./store";

/*
 * The file memory's scanner (docs/file-memory.md). Read-only on the user's folders: it lists, stats
 * and reads files, and never writes, renames or deletes one. The single exception is a rename or move
 * the user confirmed one by one in "Aufräumen" (tidy.state = confirmed), and even that never
 * overwrites an existing file.
 *
 * Tiers: 0 ignored (dev and system folders, any folder with a .kortex/ in it, the vault itself);
 * 1 metadata (+ photo EXIF); 2 local text (PDF, Office, text) + embeddings via the server;
 * 3 OCR, kind and a one-sentence description, only for chosen folders (night window) or on request,
 * within the budget share. Sensitive folders and OneDrive online-only files stay at tier 1.
 *
 * One pass: tier 1 for every source (a complete walk), the folder cards, then tier 2 (capped), then
 * tier 3 (capped). Incremental by size + mtime; the index rows in the database are the resumable
 * state, `.kortex/file-memory/state.json` remembers the card signatures and the last walks.
 */

export const FILE_MEMORY_STATE = ".kortex/file-memory/state.json";

export interface ScannerLimits {
  /** Rows per upsert (and how often the walk waits for the database). */
  batch: number;
  /** Files whose text is read per pass. */
  textFiles: number;
  /** Bytes of text files read per pass. */
  textBytes: number;
  /** Largest file whose text is read. */
  maxTextFileBytes: number;
  /** Tier-3 evaluations per pass. */
  evaluations: number;
  /** Folder cards written per pass. */
  cards: number;
}

export const DEFAULT_LIMITS: ScannerLimits = {
  batch: 500,
  textFiles: 150,
  textBytes: 400 * 1024 * 1024,
  maxTextFileBytes: 60 * 1024 * 1024,
  evaluations: 25,
  cards: 300,
};

export interface FileMemoryScannerOptions {
  vaultPath: string;
  /** KORTEX_SOURCES of this PC: id -> local root. */
  roots: Record<string, string>;
  store: FileIndexRemote;
  /** Null: no AI here (embeddings and tier 3 wait). */
  ai: FileAi | null;
  logger: Logger;
  locale: SectionLocale;
  intervalMs?: number;
  limits?: Partial<ScannerLimits>;
  now?: () => Date;
  /** OneDrive placeholder detection (default: Windows/macOS, size > 0 and no allocated blocks). */
  isOnlineOnly?: (st: Stats) => boolean;
  /** Bytes of this file are on this PC (default: allocatedLocally). */
  mayRead?: (st: Stats) => boolean;
}

export interface PassStats {
  at: string;
  sources: string[];
  files: number;
  upserted: number;
  removed: number;
  cards: number;
  text: number;
  embedded: number;
  evaluated: number;
  tidied: number;
  skipped?: string;
}

interface ScannerState {
  version: 1;
  /** folder ref -> signature of the card's file list */
  cards: Record<string, string>;
  walks: Record<string, string>;
  /** source -> rows a pass wanted to remove in bulk; a second pass has to agree before they go. */
  massDelete?: Record<string, number>;
}

const EMPTY_STATE = (): ScannerState => ({ version: 1, cards: {}, walks: {}, massDelete: {} });

/**
 * OneDrive "Files On-Demand" placeholder (Windows; macOS File Provider "dataless" files look the same): bytes
 * not on this PC, the allocation is 0. Node shows no file attributes (RECALL_ON_DATA_ACCESS, OFFLINE), so this
 * stays a heuristic; `mayRead` adds the second guard before any byte is read.
 */
const defaultOnlineOnly = (st: Stats) => (process.platform === "win32" || process.platform === "darwin") && st.size > 0 && st.blocks === 0;

/**
 * Content may be read only when the bytes are allocated on this PC (blocks*512 >= size). On any doubt (no block
 * count, a partially allocated or compressed file) the file is treated like online-only: name and date only.
 */
export const allocatedLocally = (st: Stats): boolean => st.size === 0 || (typeof st.blocks === "number" && Number.isFinite(st.blocks) && st.blocks * 512 >= st.size);

/** A bulk removal larger than this share of a source waits for a second pass that agrees. */
const MASS_DELETE_SHARE = 0.2;
/** Tier 3 sends at most this much text of a document (the server cuts more anyway). */
const EVALUATE_TEXT_CHARS = 6000;
/** Errors in a row after which tier 3 stops for this pass (budget and offline stop at once). */
const EVALUATE_MAX_FAILURES = 3;
/** Text extraction of one file (PDF, Office) may take this long before the pass moves on. */
const EXTRACT_TIMEOUT_MS = 30_000;
/** Embedding rounds per pass (each asks the server to embed what is left). */
const EMBED_ROUNDS = 20;
/** A confirmed tidy order older than this is not carried out any more. */
const TIDY_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** Windows refuses these as names (also with an extension), and a name may not start with a dot here. */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const UNREACHABLE = new Set(["ETIMEDOUT", "EIO", "EPERM", "EACCES", "EHOSTDOWN", "EHOSTUNREACH", "ENETUNREACH", "EBUSY", "ENOTCONN", "ESTALE"]);

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | "timeout"> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve("timeout"), ms);
    timer.unref?.();
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });

const sameSecond = (a: string | null, b: string | null) =>
  (a === null && b === null) || (a !== null && b !== null && Math.floor(Date.parse(a) / 1000) === Math.floor(Date.parse(b) / 1000));

const folderRef = (source: string, folder: string) => `${source}:${folder}`;

const MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  tif: "image/tiff",
  tiff: "image/tiff",
  bmp: "image/bmp",
};

interface SourceConfig {
  id: string;
  root: string;
}

interface PassContext {
  settings: FileMemorySettings;
  sensitive: SourceFolder[];
  share: number;
}

interface TidyOrder {
  state?: unknown;
  action?: unknown;
  to?: unknown;
  [key: string]: unknown;
}

export class FileMemoryScanner {
  private readonly limits: ScannerLimits;
  private readonly now: () => Date;
  private readonly onlineOnly: (st: Stats) => boolean;
  private readonly mayRead: (st: Stats) => boolean;
  /** Software project folders found in this pass, per source (tier 1 by default). */
  private projects = new Map<string, string[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<PassStats> | null = null;
  private stopped = false;
  private paused = false;
  private state: ScannerState = EMPTY_STATE();
  lastPass: PassStats | null = null;

  constructor(private readonly opts: FileMemoryScannerOptions) {
    this.limits = { ...DEFAULT_LIMITS, ...opts.limits };
    this.now = opts.now ?? (() => new Date());
    this.onlineOnly = opts.isOnlineOnly ?? defaultOnlineOnly;
    const allocated = opts.mayRead ?? allocatedLocally;
    this.mayRead = (st) => !this.onlineOnly(st) && allocated(st);
  }

  /** First pass shortly after start, then every `intervalMs` (default 30 min). */
  async start(firstDelayMs = 15_000): Promise<this> {
    await this.loadState();
    const every = this.opts.intervalMs ?? 30 * 60_000;
    const loop = (delay: number) => {
      if (this.stopped) return;
      this.timer = setTimeout(() => {
        void this.runPass()
          .catch((error: unknown) => this.opts.logger.warn("file memory pass failed", { error: String(error) }))
          .finally(() => loop(every));
      }, delay);
      this.timer.unref?.();
    };
    loop(firstDelayMs);
    return this;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running?.catch(() => null);
  }

  /** One pass now (a running pass is joined, not doubled). */
  runPass(): Promise<PassStats> {
    if (!this.running) this.running = this.pass().finally(() => (this.running = null));
    return this.running;
  }

  private statePath() {
    return path.join(this.opts.vaultPath, FILE_MEMORY_STATE);
  }

  private async loadState(): Promise<void> {
    const raw = await readTextIfExists(this.statePath()).catch(() => null);
    try {
      const parsed = raw ? (JSON.parse(raw) as Partial<ScannerState>) : null;
      this.state = parsed?.version === 1 ? { ...EMPTY_STATE(), ...parsed, version: 1 } : EMPTY_STATE();
    } catch {
      this.state = EMPTY_STATE();
    }
  }

  private async saveState(): Promise<void> {
    await mkdir(path.dirname(this.statePath()), { recursive: true });
    await writeFileAtomic(this.statePath(), JSON.stringify(this.state));
  }

  /** Plugin switches and settings of the account; null while the file memory is off. */
  private async context(): Promise<{ ctx: PassContext; sources: SourceConfig[]; listed: string[] } | null> {
    const row = await this.opts.store.getUserSettings();
    const state = parsePluginsState(row?.plugins);
    const memory = resolveOne("file-memory", state);
    const folders = resolveOne("local-folders", state);
    if (!memory?.enabled || !folders?.enabled) return null;
    const lf = localFoldersSettings(folders.settings);
    const listed = lf.sources.map((s) => s.id);
    const ids = listed.length ? listed : Object.keys(this.opts.roots);
    const sources = ids.filter((id) => this.opts.roots[id]).map((id) => ({ id, root: this.opts.roots[id]! }));
    // Fail closed: a stored sensitive line that does not parse would protect nothing; until it is fixed, every
    // source counts as sensitive (name and date only).
    let sensitive = lf.sensitive;
    if (sensitiveSettingBroken(state["local-folders"]?.settings)) {
      this.opts.logger.warn("file memory: a sensitive folder line is invalid; every source is treated as sensitive until it is fixed");
      sensitive = sources.map((s) => ({ source: s.id, folder: "" }));
    }
    return { ctx: { settings: fileMemorySettings(memory.settings), sensitive, share: budgetShare(memory) }, sources, listed };
  }

  private async pass(): Promise<PassStats> {
    const stats: PassStats = {
      at: this.now().toISOString(),
      sources: [],
      files: 0,
      upserted: 0,
      removed: 0,
      cards: 0,
      text: 0,
      embedded: 0,
      evaluated: 0,
      tidied: 0,
    };
    const log = this.opts.logger;
    try {
      const found = await this.context();
      if (!found) {
        stats.skipped = "plugin off";
        log.debug("file memory off (plugins file-memory / local-folders)");
        return (this.lastPass = stats);
      }
      if (!found.sources.length) {
        stats.skipped = "no source folder on this PC";
        return (this.lastPass = stats);
      }
      const { ctx, sources } = found;
      const indexed = new Map<string, IndexedFile[]>();
      this.projects = new Map();
      // Tier 1 for every source first.
      for (const src of sources) {
        if (this.stopped) break;
        const rows = await this.walkSource(src, ctx, stats);
        if (rows) {
          indexed.set(src.id, rows);
          stats.sources.push(src.id);
        }
      }
      await this.tidy(sources, indexed, stats);
      await this.cards(indexed, ctx, stats, found.listed);
      await this.saveState();
      await this.tierTwo(sources, indexed, ctx, stats);
      await this.tierThree(sources, indexed, ctx, stats);
      if (this.paused) log.info("file memory available again");
      this.paused = false;
      log.info("file memory pass", { ...stats });
    } catch (error) {
      if (error instanceof FileMemoryMissingError) {
        if (!this.paused) log.warn("file memory paused: the database has no file memory yet (migration 20261128400400)");
        this.paused = true;
        stats.skipped = "database without file memory";
      } else throw error;
    }
    return (this.lastPass = stats);
  }

  // --- Tier 1: walk ---------------------------------------------------------------------------------

  private isVault(abs: string): boolean {
    const a = path.resolve(abs);
    const v = path.resolve(this.opts.vaultPath);
    return process.platform === "win32" ? a.toLowerCase() === v.toLowerCase() : a === v;
  }

  /** Every indexable file below the root, or null when the root is not there (offline NAS). */
  private async *walk(
    root: string,
    unreadable: string[],
    skipDir: (rel: string) => boolean = () => false,
    onProject: (rel: string) => void = () => {},
  ): AsyncGenerator<{ rel: string; abs: string; st: Stats }> {
    const stack: string[] = [""];
    let seen = 0;
    while (stack.length) {
      const rel = stack.pop()!;
      const dir = rel ? path.join(root, ...rel.split("/")) : root;
      if (rel && this.isVault(dir)) continue;
      let entries: Dirent[];
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        unreadable.push(rel);
        continue;
      }
      // A folder with a .kortex/ in it is a Kortex vault (this or another): never indexed.
      if (entries.some((e) => e.name === KORTEX_MARKER)) continue;
      // package.json, .git, a .sln ...: a software project, tier 1 by default (rules still win).
      if (entries.some((e) => isProjectMarker(e.name))) onProject(rel);
      for (const e of entries) {
        const childRel = rel ? `${rel}/${e.name}` : e.name;
        const abs = path.join(dir, e.name);
        // lstat, not stat: never follows a link and never makes OneDrive download a placeholder.
        // (Windows reports cloud files as reparse points in readdir; lstat tells them from links.)
        let st: Stats;
        try {
          st = await lstat(abs);
        } catch {
          // Not readable this time: never counts as gone (its row stays).
          unreadable.push(childRel);
          continue;
        }
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          // Tier-0 folders (rule) are not entered at all.
          if (!isIgnoredDirName(e.name) && !skipDir(childRel)) stack.push(childRel);
          continue;
        }
        if (!st.isFile() || isIgnoredFileName(e.name)) continue;
        if (e.name.length > MAX_FILE_NAME_CHARS || childRel.length > MAX_FILE_PATH_CHARS) continue;
        if (!normalizeSourcePath(childRel)) continue;
        if (++seen % 500 === 0) await yieldToLoop();
        yield { rel: childRel, abs, st };
      }
    }
  }

  private async walkSource(src: SourceConfig, ctx: PassContext, stats: PassStats): Promise<IndexedFile[] | null> {
    let rootStat: Stats | null = null;
    try {
      rootStat = await statIfExists(src.root);
    } catch (error) {
      // An offline NAS or a locked drive: this source waits, the others continue.
      const code = (error as NodeJS.ErrnoException).code ?? "";
      this.opts.logger.warn("file memory: source folder not reachable", { source: src.id, code: UNREACHABLE.has(code) ? code : code || String(error) });
      return null;
    }
    if (!rootStat?.isDirectory()) {
      this.opts.logger.warn("file memory: source folder not reachable", { source: src.id });
      return null;
    }
    const store = this.opts.store;
    const before = new Map((await store.listFiles(src.id)).map((r) => [r.path, r]));
    const seen = new Set<string>();
    const unreadable: string[] = [];
    let buffer: SourceFileRecord[] = [];
    const staleChunks: string[] = [];
    const flush = async () => {
      if (!buffer.length) return;
      const rows = buffer;
      buffer = [];
      await store.upsertFiles(rows);
      const skipped = store.lastSkipped ?? [];
      if (skipped.length) {
        this.opts.logger.warn("file memory: rows skipped", { source: src.id, count: skipped.length, first: skipped[0] });
        for (const s of skipped) unreadable.push(s.path); // kept as they were, never removed for it
      }
      stats.upserted += rows.length - skipped.length;
    };
    const projects: string[] = [];
    this.projects.set(src.id, projects);
    const skipDir = (rel: string) => ruleFor(ctx.settings.tiers, src.id, rel)?.tier === 0;
    for await (const f of this.walk(src.root, unreadable, skipDir, (rel) => projects.push(rel))) {
      const folder = parentOf(f.rel);
      const rule = ruleFor(ctx.settings.tiers, src.id, folder);
      if (rule?.tier === 0) continue;
      seen.add(f.rel);
      stats.files++;
      const name = path.basename(f.rel);
      const ext = extOf(name);
      const onlineOnly = this.onlineOnly(f.st);
      const sensitive = isSensitiveSourceFolder(ctx.sensitive, src.id, folder);
      const mtime = f.st.mtime.toISOString();
      const old = before.get(f.rel);
      const unchanged =
        old && old.size_bytes === f.st.size && sameSecond(old.mtime, mtime) && old.online_only === onlineOnly && old.sensitive === sensitive;
      if (unchanged) continue;
      const contentSame = old && old.size_bytes === f.st.size && sameSecond(old.mtime, mtime);
      // Changed bytes: what was read before is stale (tier 2 reads it again if the file may still have text).
      if (old && !contentSame && old.tier >= 2) staleChunks.push(old.id);
      const exif = fileKindOf(ext) === "image" && this.mayRead(f.st) && !sensitive ? await readPhotoMeta(f.abs) : {};
      buffer.push({
        source: src.id,
        path: f.rel,
        folder,
        name,
        ext,
        size_bytes: f.st.size,
        mtime,
        // Same bytes (only the online-only or sensitive flag moved): keep what is known about them.
        hash: contentSame ? old.hash : null,
        // (A tier the file may not keep any more is lowered below, chunks included.)
        tier: contentSame ? (Math.min(Math.max(old.tier, 1), 3) as 1 | 2 | 3) : 1,
        exif: exif as Record<string, unknown>,
        online_only: onlineOnly,
        sensitive,
        kind: contentSame ? old.kind : null,
        description: contentSame ? old.description : null,
        text_indexed_at: contentSame ? old.text_indexed_at : null,
      });
      if (buffer.length >= this.limits.batch) await flush();
    }
    await flush();
    for (const id of staleChunks) await store.replaceChunks(id, []);
    // Rows of files that are gone (or now ignored): only after a complete walk, never below a folder
    // that could not be read this time. The index is a cache; the files themselves are not touched.
    const blocked = (p: string) => unreadable.some((u) => !u || p === u || p.startsWith(`${u}/`));
    const gone = [...before.values()].filter((r) => !seen.has(r.path) && !blocked(r.path)).map((r) => r.id);
    // Never a mass removal after a bad walk (a drive that came back empty, a renamed root): when nothing was
    // seen, or more than a fifth would go, a second pass has to see the same before the rows go.
    const massive = before.size > 0 && (seen.size === 0 || gone.length > before.size * MASS_DELETE_SHARE);
    const mass = (this.state.massDelete ??= {});
    let removeNow = gone.length > 0 && !this.stopped;
    if (removeNow && massive) {
      const earlier = mass[src.id];
      if (earlier === undefined || Math.abs(earlier - gone.length) > Math.max(5, gone.length * 0.05)) {
        mass[src.id] = gone.length;
        removeNow = false;
        this.opts.logger.warn("file memory: many files seem gone; waiting for the next pass to confirm", { source: src.id, gone: gone.length, before: before.size });
      }
    }
    if (removeNow) {
      await store.deleteFiles(gone);
      stats.removed += gone.length;
      delete mass[src.id];
    } else if (!massive) delete mass[src.id];
    // Downgrades (folder became sensitive, rule lowered): chunks of files that may not have them go.
    // A file that only went online-only keeps what was read while it was on this PC.
    const rows = await store.listFiles(src.id);
    for (const r of rows) {
      const tier = this.tierOf(src.id, { ...r, online_only: false }, ctx);
      if (r.tier <= 1 || tier >= r.tier) continue;
      if (tier <= 1) await store.replaceChunks(r.id, []);
      await store.patchFile(r.id, {
        tier: Math.max(1, tier),
        ...(tier <= 1 ? { text_indexed_at: null } : {}),
        ...(tier < 3 ? { kind: null, description: null } : {}),
      });
      r.tier = Math.max(1, tier);
    }
    this.state.walks[src.id] = this.now().toISOString();
    return rows;
  }

  private tierOf(source: string, r: IndexedFile, ctx: PassContext): FileTier {
    const rule = ruleFor(ctx.settings.tiers, source, r.folder);
    const projects = this.projects.get(source) ?? [];
    return effectiveTier({
      ext: r.ext,
      rule: rule?.tier ?? null,
      sensitive: r.sensitive,
      onlineOnly: r.online_only,
      requested: !!r.evaluate_requested_at,
      secret: isSecretFileName(r.name),
      project: projects.some((p) => !p || r.folder === p || r.folder.startsWith(`${p}/`)),
    });
  }

  // --- Folder cards ---------------------------------------------------------------------------------

  private async cards(indexed: Map<string, IndexedFile[]>, ctx: PassContext, stats: PassStats, listed: readonly string[] = []): Promise<void> {
    const store = this.opts.store;
    const folderIds = new Map<string, string | null>();
    let budget = this.limits.cards;
    const wanted = new Set<string>();
    let complete = true;
    for (const [source, rows] of indexed) {
      // Sensitive files never appear on a card (it is an entry the copilot may read).
      const byFolder = new Map<string, IndexedFile[]>();
      for (const r of rows) {
        if (r.sensitive || isSensitiveSourceFolder(ctx.sensitive, source, r.folder)) continue;
        const list = byFolder.get(r.folder);
        if (list) list.push(r);
        else byFolder.set(r.folder, [r]);
      }
      for (const [folder, files] of byFolder) {
        // A card only for a folder with files whose text is (or will be) read: tier 2 or more.
        if (!files.some((f) => f.tier >= 2 || this.tierOf(source, f, ctx) >= 2)) continue;
        wanted.add(folderRef(source, folder));
        if (budget <= 0 || this.stopped) {
          complete = false;
          continue;
        }
        const ref = folderRef(source, folder);
        const sig = createHash("sha256")
          .update(files.map((f) => `${f.path}|${f.size_bytes}|${f.mtime}|${f.kind ?? ""}|${f.description ?? ""}`).sort().join("\n"))
          .digest("hex")
          .slice(0, 32);
        if (this.state.cards[ref] === sig && files.every((f) => f.folder_card_item_id)) continue;
        budget--;
        const loc = folderCardLocation(source, folder);
        const display = folder ? `${source}:${folder}` : `${source}:`;
        const existing = await store.findCard(ref);
        const md = renderFolderCard(existing?.content_md ?? null, loc.title, display, files, this.opts.locale);
        let cardId: string;
        if (existing) {
          cardId = existing.id;
          if (existing.content_md !== md) await store.updateCard(existing.id, md);
        } else {
          if (!folderIds.has(loc.folder_path)) folderIds.set(loc.folder_path, await store.ensureFolder(loc.folder_path));
          cardId = await store.insertCard({
            title: loc.title,
            folder_path: loc.folder_path,
            folder_id: folderIds.get(loc.folder_path) ?? null,
            content_md: md,
            metadata: { source, folder, folder_ref: ref, file_count: files.length } as { [key: string]: Json },
          });
        }
        const unlinked = files.filter((f) => f.folder_card_item_id !== cardId).map((f) => f.id);
        if (unlinked.length) await store.setFolderCard(unlinked, cardId);
        for (const f of files) f.folder_card_item_id = cardId;
        this.state.cards[ref] = sig;
        stats.cards++;
      }
    }
    if (!complete || this.stopped) return;
    // Cards of folders that are gone or no longer qualify: archived (the user's notes stay readable). Only for
    // sources walked completely on this PC, or sources the account no longer lists.
    for (const c of await store.listCards()) {
      if (c.status === "archived" || !c.folder_ref) continue;
      const source = c.folder_ref.slice(0, c.folder_ref.indexOf(":"));
      const removedSource = listed.length > 0 && !listed.includes(source);
      if ((indexed.has(source) && !wanted.has(c.folder_ref)) || removedSource) {
        await store.archiveCard(c.id);
        delete this.state.cards[c.folder_ref];
      }
    }
  }

  // --- Tier 2: local text -----------------------------------------------------------------------------

  private abs(src: SourceConfig, rel: string) {
    return path.join(src.root, ...rel.split("/"));
  }

  private async tierTwo(sources: SourceConfig[], indexed: Map<string, IndexedFile[]>, ctx: PassContext, stats: PassStats): Promise<void> {
    const store = this.opts.store;
    const todo: { src: SourceConfig; r: IndexedFile }[] = [];
    for (const src of sources) {
      for (const r of indexed.get(src.id) ?? []) {
        if (r.text_indexed_at || !hasLocalText(r.ext) || r.size_bytes > this.limits.maxTextFileBytes) continue;
        if (this.tierOf(src.id, r, ctx) < 2) continue;
        todo.push({ src, r });
      }
    }
    // Requested files first, then the newest.
    todo.sort((a, b) => Number(!!b.r.evaluate_requested_at) - Number(!!a.r.evaluate_requested_at) || (b.r.mtime ?? "").localeCompare(a.r.mtime ?? ""));
    let bytes = 0;
    const embed: string[] = [];
    for (const { src, r } of todo.slice(0, this.limits.textFiles)) {
      if (this.stopped || bytes > this.limits.textBytes) break;
      let data: Uint8Array;
      try {
        const st = await lstat(this.abs(src, r.path));
        if (!this.mayRead(st) || st.size !== r.size_bytes) continue; // not on this PC, or changed since the walk
        data = new Uint8Array(await readFile(this.abs(src, r.path)));
      } catch {
        continue;
      }
      bytes += data.byteLength;
      const hash = `file:${createHash("sha256").update(data).digest("hex")}`;
      // A heavy PDF or Office file must not hold up the pass (and with it the vault sync) for long.
      const extracted = await withTimeout(extractLocalText(data, r.ext), EXTRACT_TIMEOUT_MS).catch(() => null);
      if (extracted === "timeout") {
        this.opts.logger.warn("file memory: text extraction took too long, skipped", { source: src.id, ext: r.ext, size: r.size_bytes });
        continue;
      }
      const text = extracted;
      const at = this.now().toISOString();
      if (text) {
        const chunks = chunkRows(sourceFileChunks(r.name, text));
        await store.replaceChunks(r.id, chunks.map((c) => ({ chunk_index: c.chunk_index, page_or_timestamp: c.page_or_timestamp, chunk_text: c.chunk_text })));
        embed.push(r.id);
      }
      // No text (a scanned PDF): still marked as read; tier 3 (OCR) may take it.
      await store.patchFile(r.id, { hash, text_indexed_at: at, ...(text ? { tier: Math.max(2, r.tier) } : {}) });
      r.hash = hash;
      r.text_indexed_at = at;
      if (text) r.tier = Math.max(2, r.tier);
      stats.text++;
    }
    if (this.opts.ai) {
      // This pass's files plus any whose chunks still have no vector (an earlier pass stopped, a server cut).
      const waiting = await store.filesWithoutEmbeddings(200).catch(() => [] as string[]);
      const ids = [...new Set([...embed, ...waiting])];
      for (let i = 0; i < ids.length && !this.stopped; i += 100) {
        const batch = ids.slice(i, i + 100);
        // The server embeds a part per call: ask again until it answers 0.
        let stop = false;
        for (let round = 0; round < EMBED_ROUNDS; round++) {
          const res = await this.opts.ai.embed(batch, ctx.share).catch((error: unknown) => {
            this.opts.logger.warn("file memory: embedding failed, retried next pass", { error: String(error) });
            return { embedded: 0, budget: true };
          });
          stats.embedded += res.embedded;
          if (res.budget) stop = true;
          if (res.budget || res.embedded === 0) break;
        }
        if (stop) break;
      }
    }
  }

  // --- Tier 3: evaluate -----------------------------------------------------------------------------

  private async tierThree(sources: SourceConfig[], indexed: Map<string, IndexedFile[]>, ctx: PassContext, stats: PassStats): Promise<void> {
    const ai = this.opts.ai;
    if (!ai) return;
    const night = inNightWindow(this.now().getHours(), ctx.settings.nightStart, ctx.settings.nightEnd);
    const todo: { src: SourceConfig; r: IndexedFile }[] = [];
    for (const src of sources) {
      for (const r of indexed.get(src.id) ?? []) {
        if (r.tier >= 3 || !canEvaluate(r.ext) || r.sensitive || r.online_only || isSecretFileName(r.name)) continue;
        if (this.tierOf(src.id, r, ctx) < 3) continue;
        // Chosen folders at night; a request (search hit, pin) any time.
        if (!night && !r.evaluate_requested_at) continue;
        if (hasLocalText(r.ext) && !r.text_indexed_at) continue; // tier 2 first
        todo.push({ src, r });
      }
    }
    todo.sort((a, b) => Number(!!b.r.evaluate_requested_at) - Number(!!a.r.evaluate_requested_at) || (b.r.mtime ?? "").localeCompare(a.r.mtime ?? ""));
    let failures = 0;
    for (const { src, r } of todo.slice(0, this.limits.evaluations)) {
      if (this.stopped) break;
      let input: { text?: string | null; image?: { bytes: Uint8Array; mimeType: string } | null };
      if (fileKindOf(r.ext) === "image") {
        const mimeType = MIME[r.ext];
        if (!mimeType || r.size_bytes > 8 * 1024 * 1024) continue;
        try {
          const st = await lstat(this.abs(src, r.path));
          if (!this.mayRead(st) || st.size !== r.size_bytes) continue;
          input = { image: { bytes: new Uint8Array(await readFile(this.abs(src, r.path))), mimeType } };
        } catch {
          continue;
        }
      } else {
        const text = await this.opts.store.chunkText(r.id);
        if (!text.trim()) continue; // scanned PDF: needs document OCR, not offered here yet
        input = { text: text.slice(0, EVALUATE_TEXT_CHARS) };
      }
      const out = await ai.evaluate({ id: r.id, name: r.name }, input, ctx.share).catch((error: unknown) => ({
        status: "unavailable" as const,
        reason: String(error),
      }));
      if (out.status === "budget") {
        this.opts.logger.info("file memory: budget share used up, tier 3 waits");
        break;
      }
      if (out.status === "unavailable") {
        this.opts.logger.warn("file memory: evaluation failed", { reason: out.reason });
        // Offline: nothing else will work now. Another error (one odd file): go on, but not forever.
        if (out.reason === "offline" || ++failures >= EVALUATE_MAX_FAILURES) break;
        continue;
      }
      failures = 0;
      r.tier = 3;
      r.kind = out.kind;
      r.description = out.description;
      r.evaluate_requested_at = null;
      stats.evaluated++;
    }
  }

  // --- Aufräumen: confirmed renames and moves -------------------------------------------------------

  private async tidy(sources: SourceConfig[], indexed: Map<string, IndexedFile[]>, stats: PassStats): Promise<void> {
    const store = this.opts.store;
    for (const src of sources) {
      for (const r of indexed.get(src.id) ?? []) {
        const order = (r.tidy && typeof r.tidy === "object" && !Array.isArray(r.tidy) ? r.tidy : null) as TidyOrder | null;
        if (order?.state !== "confirmed" || (order.action !== "rename" && order.action !== "move")) continue;
        const result = await this.performTidy(src, r, order);
        const tidy = { ...order, state: result.ok ? "done" : "failed", ...(result.ok ? { done_at: this.now().toISOString() } : { error: result.error }) } as Json;
        if (result.ok) {
          const to = result.to;
          const name = path.basename(to);
          await store.patchFile(r.id, { path: to, folder: parentOf(to), name, ext: extOf(name), tidy });
          // The entry this file became points to the new place.
          const ref = sourceFileRef(src.id, to);
          if (r.promoted_item_id && ref) await store.setOriginalRef(r.promoted_item_id, ref).catch(() => {});
          r.path = to;
          r.folder = parentOf(to);
          r.name = name;
          stats.tidied++;
        } else {
          await store.patchFile(r.id, { tidy });
        }
        r.tidy = tidy;
      }
    }
  }

  private async performTidy(src: SourceConfig, r: IndexedFile, order: TidyOrder): Promise<{ ok: true; to: string } | { ok: false; error: string }> {
    const to = typeof order.to === "string" ? normalizeSourcePath(order.to) : null;
    if (!to) return { ok: false, error: "invalid target" };
    if (to === r.path) return { ok: false, error: "same path" };
    if (extOf(to) !== r.ext) return { ok: false, error: "extension would change" };
    if (to.split("/").some((seg) => seg.startsWith(".") || RESERVED_NAME.test(seg) || /[. ]$/.test(seg))) return { ok: false, error: "name not allowed" };
    // Bound to the file as it was confirmed: same place, size, date (and content, when known); fresh.
    const confirmedAt = typeof order.confirmed_at === "string" ? Date.parse(order.confirmed_at) : NaN;
    if (!Number.isFinite(confirmedAt) || this.now().getTime() - confirmedAt > TIDY_MAX_AGE_MS) return { ok: false, error: "order expired" };
    const fromRef = sourceFileRef(src.id, r.path);
    if (typeof order.from === "string" && order.from !== fromRef) return { ok: false, error: "file moved since the proposal" };
    if (typeof order.size_bytes === "number" && order.size_bytes !== r.size_bytes) return { ok: false, error: "file changed since the proposal" };
    if (typeof order.mtime === "string" && !sameSecond(order.mtime, r.mtime)) return { ok: false, error: "file changed since the proposal" };
    if (to.split("/").some((seg) => isIgnoredDirName(seg) && seg !== path.basename(to))) return { ok: false, error: "target in an ignored folder" };
    if (order.action === "rename" && parentOf(to) !== r.folder) return { ok: false, error: "rename leaves the folder" };
    const from = this.abs(src, r.path);
    const target = this.abs(src, to);
    const st = await lstat(from).catch(() => null);
    if (!st?.isFile()) return { ok: false, error: "file not found" };
    if (st.size !== r.size_bytes || !sameSecond(st.mtime.toISOString(), r.mtime)) return { ok: false, error: "file changed since the proposal" };
    if (typeof order.hash === "string" && order.hash) {
      if (!this.mayRead(st)) return { ok: false, error: "file not on this PC" };
      if ((await hashFile(from)) !== order.hash) return { ok: false, error: "file changed since the proposal" };
    }
    // Never overwrite: a file (or folder) at the target stops it. On Windows names compare without case.
    const caseOnly = process.platform === "win32" && from.toLowerCase() === target.toLowerCase();
    if (!caseOnly && (await exists(target).catch(() => true))) return { ok: false, error: "target exists" };
    const dir = path.dirname(target);
    let created: string | undefined;
    let reserved = false;
    try {
      created = await mkdir(dir, { recursive: true });
      if (!caseOnly) {
        // Reserve the name: `wx` fails when anything is there, so nothing can slip in before the rename.
        const h = await open(target, "wx");
        await h.close();
        reserved = true;
      }
      await rename(from, target);
      reserved = false;
    } catch (error) {
      if (reserved) await unlink(target).catch(() => {});
      // No empty folders left behind by a failed move.
      if (created) {
        for (let d = dir; d.length >= created.length && d.startsWith(created); d = path.dirname(d)) {
          if (!(await rmdir(d).then(() => true, () => false))) break;
        }
      }
      const code = (error as NodeJS.ErrnoException).code;
      return { ok: false, error: code === "EEXIST" ? "target exists" : error instanceof Error ? error.message : String(error) };
    }
    return { ok: true, to };
  }
}
