/*
 * Source-relative references ("Ein Ordner, eine Wahrheit", docs/plans/2026-11-25-plugin-plattform-und-ausbau.md
 * section 4, rule 2). A reference names a file by the SOURCE it lives in and its path inside that source,
 * never by an absolute path of one PC:
 *
 *   vault:60_Documents/2026-11-14 Rechnung MediaMarkt Fernseher.pdf   (the Kortex folder)
 *   onedrive:Dokumente/Versicherungen/Police.pdf                        (a connected source folder, phase 3)
 *
 * The mapping "source -> folder on this PC" lives in the md-sync config (KORTEX_SOURCES); a new PC or
 * another user path only needs a new mapping. Pure and client-safe: web, mobile, MCP and md-sync share it.
 */

/** The Kortex folder itself. Every installation has it; other sources are configured per PC. */
export const VAULT_SOURCE = "vault";

export interface SourceRef {
  /** Lower case id of the source: `vault`, `onedrive`, `gdrive`, `nas`, ... */
  source: string;
  /** Posix path inside the source, no leading slash, no `.`/`..` segments. */
  path: string;
}

/** At least two characters, so a Windows drive letter (`C:\...`, `c:/...`) is never read as a source. */
const SOURCE_ID = /^[a-z][a-z0-9_-]{1,31}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_PATH = 1024;

/** A source id that `formatSourceRef` accepts. */
export const isSourceId = (s: string): boolean => SOURCE_ID.test(s);

/**
 * Normalises a path inside a source to its stored form: forward slashes, no leading/trailing slash,
 * no empty segments. Returns null for anything that could escape the source or is absolute
 * (`..`, `.`, a drive letter, a UNC path, control characters).
 */
export function normalizeSourcePath(raw: string): string | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_PATH || CONTROL.test(raw)) return null;
  const slashed = raw.replace(/\\/g, "/");
  if (/^[a-z]:/i.test(slashed) || slashed.startsWith("//")) return null;
  const segments = slashed.split("/").filter((s) => s !== "");
  if (!segments.length) return null;
  if (segments.some((s) => s === "." || s === ".." || s.trim() === "")) return null;
  return segments.join("/");
}

/** `source:path`, or null when either part is not valid. */
export function formatSourceRef(source: string, path: string): string | null {
  const s = source.trim().toLowerCase();
  if (!isSourceId(s)) return null;
  const p = normalizeSourcePath(path);
  return p ? `${s}:${p}` : null;
}

/** Reference to a file in the Kortex folder (`vault:<rel>`). */
export const vaultRef = (rel: string): string | null => formatSourceRef(VAULT_SOURCE, rel);

/** Parses `source:path`. Null for anything else (absolute paths, URLs, broken input). */
export function parseSourceRef(raw: unknown): SourceRef | null {
  if (typeof raw !== "string") return null;
  const i = raw.indexOf(":");
  if (i < 0) return null;
  const source = raw.slice(0, i);
  if (!isSourceId(source)) return null;
  const rest = raw.slice(i + 1);
  // `https://...`, `file:///...`: a URL is not a source reference.
  if (rest.startsWith("//")) return null;
  const path = normalizeSourcePath(rest);
  if (!path || path !== rest) return null;
  return { source, path };
}

export const isSourceRef = (raw: unknown): raw is string => parseSourceRef(raw) !== null;

/** The vault-relative path of a `vault:` reference, null for other sources. */
export function vaultPathOf(raw: unknown): string | null {
  const ref = parseSourceRef(raw);
  return ref && ref.source === VAULT_SOURCE ? ref.path : null;
}

/** Last path segment (the file name). */
export const sourceRefName = (ref: SourceRef): string => ref.path.slice(ref.path.lastIndexOf("/") + 1);

/** File name of a raw reference string (`vault:60_Documents/a.pdf` -> `a.pdf`); null when invalid. */
export function refFileName(raw: unknown): string | null {
  const ref = parseSourceRef(raw);
  return ref ? sourceRefName(ref) : null;
}

/**
 * Resolves a reference against the folders of this PC. `roots` maps source ids to folders
 * (md-sync: `vault` = the vault path plus KORTEX_SOURCES); `join` is the platform's path join
 * (node:path). Null when the source is not connected here or the reference is invalid.
 */
export function resolveSourceRef(
  raw: unknown,
  roots: Readonly<Record<string, string | undefined>>,
  join: (root: string, ...segments: string[]) => string,
): string | null {
  const ref = parseSourceRef(raw);
  if (!ref) return null;
  const root = roots[ref.source];
  if (!root) return null;
  return join(root, ...ref.path.split("/"));
}

/**
 * Parses the md-sync mapping `KORTEX_SOURCES` (`onedrive=C:\Users\me\OneDrive;nas=/mnt/nas`), separated by
 * `;` or new lines. Invalid ids are reported, `vault` can not be remapped (it is always the vault folder).
 */
export function parseSourceRoots(raw: string | undefined): { roots: Record<string, string>; invalid: string[] } {
  const roots: Record<string, string> = {};
  const invalid: string[] = [];
  for (const part of (raw ?? "").split(/[;\n]/)) {
    const entry = part.trim();
    if (!entry) continue;
    const eq = entry.indexOf("=");
    const id = (eq < 0 ? entry : entry.slice(0, eq)).trim().toLowerCase();
    const dir = eq < 0 ? "" : entry.slice(eq + 1).trim();
    if (!isSourceId(id) || id === VAULT_SOURCE || !dir) invalid.push(entry);
    else roots[id] = dir;
  }
  return { roots, invalid };
}
