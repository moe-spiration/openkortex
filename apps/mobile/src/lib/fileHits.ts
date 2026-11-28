/*
 * File memory on the phone (plugin file-memory): the search lists files of the PC's source folders
 * next to the entries (GET /api/search, `files`). The file stays on the PC; a tap makes it an entry
 * (POST /api/files promote) and opens that. Pure helpers, covered by tests.
 */

export interface FileHit {
  file_id: string;
  /** `onedrive:Dokumente/Police.pdf` */
  ref: string;
  path: string;
  name: string;
  ext: string;
  kind: string | null;
  mtime: string | null;
  online_only: boolean;
  sensitive: boolean;
  /** The entry this file already became, else null. */
  item_id: string | null;
  snippet: string;
}

/** Queries shorter than this do not ask the server for files (every keystroke would). */
export const FILE_QUERY_MIN = 3;

/** Second line of a file row: folder (with its source), kind or extension, date. */
export function fileHitSub(f: Pick<FileHit, "ref" | "path" | "ext" | "kind" | "mtime">): string {
  const source = f.ref.slice(0, Math.max(0, f.ref.length - f.path.length)).replace(/:$/, "");
  const dir = f.path.split("/").slice(0, -1).join("/");
  const folder = dir ? `${source}:${dir}` : source;
  const what = f.kind || (f.ext ? f.ext.toUpperCase() : "");
  return [folder, what, f.mtime?.slice(0, 10)].filter(Boolean).join(" · ");
}

/** The search answer's `files`, tolerant of an older server without them. */
export function filesOf(body: unknown): FileHit[] {
  const files = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) return [];
  return files.filter((f): f is FileHit => !!f && typeof (f as FileHit).file_id === "string" && typeof (f as FileHit).ref === "string");
}
