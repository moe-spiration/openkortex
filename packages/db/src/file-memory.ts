import type { KortexClient } from "./client";
import { toPgVector } from "./client";
import { formatSourceRef, normalizeSourcePath, VAULT_SOURCE } from "./source-ref";

/*
 * File memory (plan 2026-11-25, section 4 rule 3, phase 3): what Kortex knows about the files in the
 * connected source folders (OneDrive, Google Drive, NAS ... as folders on the PC). md-sync's read-only
 * scanner fills kortex.source_files; web, MCP and the copilot search it. Pure rules plus the tolerant
 * search wrapper; no file system access here.
 *
 * Index tiers per file, adjustable per folder:
 *   0 ignore      nothing (node_modules, .git, build, temp, system files, every Kortex folder)
 *   1 know        name, path, type, size, date, EXIF (images, videos, code, archives)
 *   2 understand  plus full text and embeddings (PDF with text, Office, text)
 *   3 evaluate    plus OCR, short description, kind (contract, policy, receipt): chosen folders or on
 *                 request, within the night budget
 * Sensitive source folders are at most tier 1 (only name and metadata leave the PC); files that only
 * exist online (OneDrive "free up space") are tier 1 until they are local.
 */

export type FileTier = 0 | 1 | 2 | 3;
export const FILE_TIERS = [0, 1, 2, 3] as const;

/** Folder names that are never indexed (development and system folders). Compared lower case. */
export const IGNORED_DIR_NAMES: ReadonlySet<string> = new Set([
  "node_modules", ".git", ".svn", ".hg", "build", "dist", "out", "target", "bin", "obj", ".next", ".nuxt",
  ".turbo", ".cache", "__pycache__", ".venv", "venv", ".tox", ".idea", ".vscode", ".gradle", "pods",
  "deriveddata", "coverage", "tmp", "temp", ".tmp", "$recycle.bin", "system volume information", ".trash",
  ".trashes", ".spotlight-v100", ".fseventsd", ".kortex", ".expo", ".dart_tool", "vendor",
]);

/** A folder that contains this entry is a Kortex vault: the file memory never indexes it. */
export const KORTEX_MARKER = ".kortex";

/** Files that are never indexed: OS metadata, lock and partial files, shortcuts. */
const IGNORED_FILE = /(^~\$|^\.~lock\.|\.(tmp|temp|crdownload|part|partial|download|opdownload|swp|lnk|lock)$|^(thumbs\.db|desktop\.ini|\.ds_store|icon\r)$)/i;

const TEXT_EXT = new Set(["txt", "md", "markdown", "csv", "tsv", "rtf", "log", "json", "xml", "html", "htm", "eml"]);
const OFFICE_EXT = new Set(["docx", "xlsx", "pptx", "odt", "ods", "odp"]);
const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "heic", "heif", "gif", "webp", "tif", "tiff", "bmp", "avif", "dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2"]);
const VIDEO_EXT = new Set(["mp4", "mov", "m4v", "avi", "mkv", "webm", "3gp", "mts", "wmv"]);
const AUDIO_EXT = new Set(["mp3", "m4a", "wav", "flac", "ogg", "aac", "opus", "wma"]);
const ARCHIVE_EXT = new Set(["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "iso", "dmg"]);
const CODE_EXT = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs", "php",
  "sh", "ps1", "bat", "sql", "yml", "yaml", "toml", "ini", "css", "scss", "vue", "svelte", "lock", "map", "dll", "exe", "so", "dylib", "class", "pyc", "o",
]);

export type FileKind = "pdf" | "office" | "text" | "image" | "video" | "audio" | "archive" | "code" | "ebook" | "other";

/** Lower-case extension without the dot ("" when none, or when it is no plain 1-16 letters/digits). */
export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  const ext = i > 0 && i < name.length - 1 ? name.slice(i + 1).toLowerCase() : "";
  return /^[a-z0-9]{1,16}$/.test(ext) ? ext : "";
}

/** Longest file name and source-relative path the index takes (longer ones are skipped). */
export const MAX_FILE_NAME_CHARS = 255;
export const MAX_FILE_PATH_CHARS = 1024;

/**
 * Names that look like secrets (keys, tokens, password stores, .env): never above tier 1, so their
 * content is never read, whatever the folder rule says.
 */
const SECRET_NAME = /(credential|secret|token|passw(or)?d|service[-_ ]?account|private[-_ ]?key|^id_(rsa|dsa|ecdsa|ed25519)|^\.env|\.(pem|key|p12|pfx|kdbx|keychain|ovpn|ppk|gpg|asc)$|^\.?netrc$|^\.?npmrc$|^\.?pgpass$)/i;
export const isSecretFileName = (name: string): boolean => SECRET_NAME.test(name);

/** A folder holding one of these is a software project: tier 1 by default (an explicit rule still wins). */
export const PROJECT_MARKERS: ReadonlySet<string> = new Set([
  "package.json", ".git", ".svn", ".hg", "cargo.toml", "go.mod", "pom.xml", "build.gradle", "build.gradle.kts",
  "pyproject.toml", "setup.py", "requirements.txt", "gemfile", "composer.json", "makefile", "cmakelists.txt", "pubspec.yaml", "deno.json",
]);
export const isProjectMarker = (name: string): boolean => {
  const n = name.toLowerCase();
  return PROJECT_MARKERS.has(n) || /\.(sln|csproj|vcxproj|xcodeproj|xcworkspace)$/.test(n);
};

export function fileKindOf(ext: string): FileKind {
  const e = ext.toLowerCase();
  if (e === "pdf") return "pdf";
  if (e === "epub") return "ebook";
  if (OFFICE_EXT.has(e)) return "office";
  if (TEXT_EXT.has(e)) return "text";
  if (IMAGE_EXT.has(e)) return "image";
  if (VIDEO_EXT.has(e)) return "video";
  if (AUDIO_EXT.has(e)) return "audio";
  if (ARCHIVE_EXT.has(e)) return "archive";
  if (CODE_EXT.has(e)) return "code";
  return "other";
}

/** Text can be read from these locally (tier 2). Images need OCR (tier 3). */
export const hasLocalText = (ext: string): boolean => ["pdf", "office", "text"].includes(fileKindOf(ext));

/** Tier 3 can do something with these: OCR for images, a description and kind for documents. */
export const canEvaluate = (ext: string): boolean => ["pdf", "office", "text", "image"].includes(fileKindOf(ext));

/** True for a folder name the file memory never enters. */
export const isIgnoredDirName = (name: string): boolean => IGNORED_DIR_NAMES.has(name.toLowerCase()) || name.startsWith(".");

/** True for a file the file memory never indexes. */
export const isIgnoredFileName = (name: string): boolean => IGNORED_FILE.test(name) || name.startsWith(".");

/** Text formats whose full text is read by default; json, xml, html, log, eml, csv and the like only with a folder rule. */
const DEFAULT_TEXT_EXT = new Set(["txt", "md", "markdown", "rtf"]);

/** Tier of a file before folder rules: documents (PDF, Office, plain text) 2, everything else 1. */
export const defaultTier = (ext: string): FileTier => {
  const kind = fileKindOf(ext);
  return kind === "pdf" || kind === "office" || DEFAULT_TEXT_EXT.has(ext.toLowerCase()) ? 2 : 1;
};

/** A per-folder rule: the tier for this folder and below (`0` ignores it). */
export interface TierRule {
  /** Source id ("onedrive"). */
  source: string;
  /** Folder inside the source ("" = the whole source). */
  folder: string;
  tier: FileTier;
}

const under = (path: string, root: string) => !root || path === root || path.startsWith(`${root}/`);
const fold = (s: string) => s.normalize("NFC").toLowerCase();

/** The deepest rule that covers this folder, or null. Folder names compare case-insensitively. */
export function ruleFor(rules: readonly TierRule[], source: string, folder: string): TierRule | null {
  let best: TierRule | null = null;
  for (const r of rules) {
    if (r.source !== source || !under(fold(folder), fold(r.folder))) continue;
    if (!best || r.folder.length > best.folder.length) best = r;
  }
  return best;
}

/** True when the folder is one of the sensitive source folders or below one. */
export function isSensitiveSourceFolder(sensitive: readonly { source: string; folder: string }[], source: string, folder: string): boolean {
  return sensitive.some((s) => s.source === source && under(fold(folder), fold(s.folder)));
}

export interface TierInput {
  ext: string;
  /** The folder rule's tier (null = no rule). */
  rule: FileTier | null;
  sensitive: boolean;
  /** OneDrive placeholder: the bytes are not on this PC. */
  onlineOnly: boolean;
  /** The user asked for this file (search hit "evaluate", pin): tier 3, unless a folder rule says lower. */
  requested?: boolean;
  /** The name looks like a secret (isSecretFileName): at most tier 1. */
  secret?: boolean;
  /** Inside a software project folder (isProjectMarker): tier 1 unless a rule says otherwise. */
  project?: boolean;
}

/**
 * The tier a file gets. A rule raises or lowers the default; tier 2 only where there is local text
 * (an image without OCR stays at 1); tier 3 only where it can do something. Sensitive and online-only
 * files never go above 1.
 */
export function effectiveTier(i: TierInput): FileTier {
  if (i.rule === 0) return 0;
  // A request never overrides an explicit lower rule; a project folder is tier 1 by default.
  const base: FileTier = i.rule ?? (i.project ? 1 : defaultTier(i.ext));
  let tier: FileTier = i.requested && i.rule == null ? 3 : base;
  if (tier === 3 && !canEvaluate(i.ext)) tier = hasLocalText(i.ext) ? 2 : 1;
  if (tier === 2 && !hasLocalText(i.ext)) tier = 1;
  if (i.sensitive || i.onlineOnly || i.secret) tier = Math.min(tier, 1) as FileTier;
  return tier;
}

/** Parent folder of a source-relative path ("" at the root). */
export const parentOf = (path: string): string => {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
};

/** `onedrive:Dokumente/a.pdf`, null for an invalid or vault path. */
export function sourceFileRef(source: string, path: string): string | null {
  if (source === VAULT_SOURCE) return null;
  return formatSourceRef(source, path);
}

/**
 * Where the card of a source folder lives in the vault: `60_Documents/Files/<source>/<path>.md`.
 * `folder_path` is the card's folder, `title` its file name (the last segment, the source id at the root).
 */
export function folderCardLocation(source: string, folder: string): { folder_path: string; title: string } {
  const clean = folder ? normalizeSourcePath(folder) ?? "" : "";
  const segs = clean ? clean.split("/") : [];
  const base = `${FOLDER_CARDS_FOLDER}/${source}`;
  if (!segs.length) return { folder_path: FOLDER_CARDS_FOLDER, title: source };
  const title = segs.pop()!;
  return { folder_path: segs.length ? `${base}/${segs.join("/")}` : base, title };
}

/** Vault folder of the folder cards (type registry: folder_card). */
export const FOLDER_CARDS_FOLDER = "60_Documents/Files";

/** A source file becomes an entry after this many citations in copilot answers. */
export const PROMOTE_AFTER_CITES = 3;

/** A file kind (tier 3) that is a receipt or an invoice: such a file becomes a receipt entry. */
export const isReceiptKind = (kind: string | null | undefined): boolean => !!kind && /^(receipt|invoice|beleg|rechnung|quittung)$/i.test(kind);

/** Type of the entry a source file becomes on touch (its original stays in the source folder). */
export function promotionType(ext: string, kind: string | null | undefined): string {
  if (isReceiptKind(kind)) return "receipt";
  switch (fileKindOf(ext)) {
    case "pdf":
      return "pdf";
    case "ebook":
      return "epub";
    case "image":
      return "image";
    case "audio":
      return "voice";
    default:
      return "note";
  }
}

/** True inside the night window [start, end) (local hours, may wrap midnight: 22..6). */
export function inNightWindow(hour: number, start: number, end: number): boolean {
  if (start === end) return true;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

// --- Rows and search -------------------------------------------------------------------------------

/** One file of the index as md-sync writes it (kortex.source_files without the bookkeeping columns). */
export interface SourceFileRecord {
  source: string;
  path: string;
  folder: string;
  name: string;
  ext: string;
  size_bytes: number;
  mtime: string | null;
  hash: string | null;
  tier: 1 | 2 | 3;
  exif: Record<string, unknown>;
  online_only: boolean;
  sensitive: boolean;
  kind?: string | null;
  description?: string | null;
  /** Null when the bytes changed: tier 2 reads the text again. */
  text_indexed_at?: string | null;
}

export interface SourceFileHit {
  file_id: string;
  source: string;
  path: string;
  /** `onedrive:Dokumente/a.pdf` */
  ref: string;
  name: string;
  ext: string;
  tier: number;
  size_bytes: number;
  mtime: string | null;
  kind: string | null;
  description: string | null;
  online_only: boolean;
  sensitive: boolean;
  /** The entry the file became on touch (open that instead of the file). */
  promoted_item_id: string | null;
  folder_card_item_id: string | null;
  /** Best matching passage (tier 2/3) or null for a name hit. */
  chunk_text: string | null;
  page_or_timestamp: string | null;
  score: number;
}

export interface SourceFileSearchParams {
  queryText?: string | null;
  queryEmbedding?: readonly number[] | null;
  filterEmbeddingModel?: string | null;
  matchCount?: number;
  source?: string;
  year?: number;
  /** At least this tier (2 = files with full text). */
  tier?: number;
  /** Folder inside the source, and below. */
  folder?: string;
}

/** The table or function of the file memory is not there (migration 20261128400400 not applied yet). */
export const isMissingFileMemory = (err: { code?: string; message?: string } | null | undefined): boolean =>
  !!err &&
  (err.code === "42P01" ||
    err.code === "42883" ||
    err.code === "PGRST202" ||
    err.code === "PGRST205" ||
    (!err.code && /(source_files|source_file_chunks|match_source_files).*does not exist|does not exist.*(source_files|source_file_chunks|match_source_files)/.test(err.message ?? "")));

/**
 * Hybrid search over the user's source files. A database without the file memory (older schema)
 * answers no hits instead of an error, so search keeps working before the migration runs.
 */
export async function matchSourceFiles(client: KortexClient, userId: string, p: SourceFileSearchParams): Promise<SourceFileHit[]> {
  const { data, error } = await client.rpc("match_source_files", {
    p_user_id: userId,
    query_text: (p.queryText ?? "") as string,
    ...(p.queryEmbedding ? { query_embedding: toPgVector(p.queryEmbedding) } : {}),
    ...(p.queryEmbedding && p.filterEmbeddingModel ? { filter_embedding_model: p.filterEmbeddingModel } : {}),
    match_count: p.matchCount ?? 10,
    ...(p.source ? { filter_source: p.source } : {}),
    ...(p.year ? { filter_year: p.year } : {}),
    ...(p.tier ? { filter_tier: p.tier } : {}),
    ...(p.folder ? { filter_folder: p.folder } : {}),
  });
  if (error) {
    if (isMissingFileMemory(error)) return [];
    throw new Error(`match_source_files: ${error.message}`);
  }
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => {
    const source = String(r.source);
    const path = String(r.path);
    return {
      file_id: String(r.file_id),
      source,
      path,
      ref: sourceFileRef(source, path) ?? `${source}:${path}`,
      name: String(r.name),
      ext: String(r.ext ?? ""),
      tier: Number(r.tier ?? 1),
      size_bytes: Number(r.size_bytes ?? 0),
      mtime: (r.mtime as string | null) ?? null,
      kind: (r.kind as string | null) ?? null,
      description: (r.description as string | null) ?? null,
      online_only: r.online_only === true,
      sensitive: r.sensitive === true,
      promoted_item_id: (r.promoted_item_id as string | null) ?? null,
      folder_card_item_id: (r.folder_card_item_id as string | null) ?? null,
      chunk_text: (r.chunk_text as string | null) ?? null,
      page_or_timestamp: (r.page_or_timestamp as string | null) ?? null,
      score: Number(r.combined_score ?? 0),
    };
  });
}

/** Human size: 980 B, 12 KB, 3.4 MB. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/** One line for a file hit (search lists, MCP): `onedrive:Dokumente/a.pdf · PDF · 12 KB · 2024-03-01`. */
export function fileHitLine(h: Pick<SourceFileHit, "ref" | "ext" | "size_bytes" | "mtime" | "kind">): string {
  return [h.ref, h.kind || h.ext.toUpperCase() || null, formatBytes(h.size_bytes), h.mtime?.slice(0, 10) ?? null].filter(Boolean).join(" · ");
}

// --- Dropzone filing next to related files (plan bullet 6) ------------------------------------------

/** A source folder a dropped file could go to: the folder of the files most like it. */
export interface SourcePlacement {
  source: string;
  /** Folder inside the source ("" = its root). */
  folder: string;
  /** 0..1, compared with `auto_place_threshold`: at or above files there, below asks "Wohin?". */
  confidence: number;
  /** How many related files lie in that folder (among the hits). */
  neighbours: number;
}

/** Fewer related files than this in one folder: no proposal (a single hit is no evidence). */
export const MIN_PLACEMENT_NEIGHBOURS = 2;

const wordsOf = (v: unknown): string => (typeof v === "string" ? v.replace(/[^\p{L}\p{N}]+/gu, " ").trim() : "");

/** Full-text query for an entry's related files: title plus what the organizer recognised (kind, counterparty, subject). */
export function placementQuery(item: { title: string; metadata?: unknown }): string {
  const meta = item.metadata && typeof item.metadata === "object" ? (item.metadata as Record<string, unknown>) : {};
  const hint = meta.filing_hint && typeof meta.filing_hint === "object" ? (meta.filing_hint as Record<string, unknown>) : {};
  const words = [wordsOf(hint.counterparty), wordsOf(hint.kind), wordsOf(hint.subject), wordsOf(item.title)].join(" ").split(/\s+/).filter((w) => w.length > 2);
  return [...new Set(words.map((w) => w.toLowerCase()))].slice(0, 12).join(" or ");
}

/**
 * The best source folder for a dropped file from the file memory hits of its entry (pure). Folders with a
 * sensitive file, vault hits and sources this PC cannot reach are never proposed; the confidence grows with
 * the folder's share of the hit score, the number of related files there and a matching kind.
 */
export function proposeSourceFolder(
  hits: readonly Pick<SourceFileHit, "source" | "path" | "kind" | "score" | "sensitive">[],
  opts: { kind?: string | null; sources?: readonly string[] } = {},
): SourcePlacement | null {
  const usable = hits.filter((h) => h.source !== VAULT_SOURCE && (!opts.sources || opts.sources.includes(h.source)));
  const groups = new Map<string, { source: string; folder: string; score: number; n: number; kind: boolean; sensitive: boolean }>();
  for (const h of usable) {
    const folder = parentOf(h.path);
    const key = `${h.source}:${folder.toLowerCase()}`;
    const g = groups.get(key) ?? { source: h.source, folder, score: 0, n: 0, kind: false, sensitive: false };
    g.score += Math.max(0, h.score) || 0.01;
    g.n++;
    if (h.sensitive) g.sensitive = true;
    if (opts.kind && h.kind && h.kind.toLowerCase() === opts.kind.toLowerCase()) g.kind = true;
    groups.set(key, g);
  }
  const total = [...groups.values()].reduce((a, g) => a + g.score, 0);
  const best = [...groups.values()]
    .filter((g) => !g.sensitive && g.n >= MIN_PLACEMENT_NEIGHBOURS)
    .sort((a, b) => b.score - a.score || b.n - a.n)[0];
  if (!best || total <= 0) return null;
  const share = best.score / total;
  const evidence = Math.min(1, best.n / 4);
  const confidence = Math.min(1, 0.55 * share + 0.25 * evidence + (best.kind ? 0.2 : 0));
  return { source: best.source, folder: best.folder, confidence: Math.round(confidence * 100) / 100, neighbours: best.n };
}

/** Display reference of a proposed folder: `onedrive:Dokumente/Versicherungen` (`onedrive:` at the root). */
export const placementRef = (p: Pick<SourcePlacement, "source" | "folder">): string => `${p.source}:${p.folder}`;
