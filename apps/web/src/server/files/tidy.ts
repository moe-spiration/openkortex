import { t } from "@/i18n";
import { extOf, isMissingFileMemory, normalizeSourcePath, parentOf, parseSourceRef, sourceFileRef, type Json, type KortexClient } from "@kortex/db";

/*
 * "Aufräumen" of the file memory (skill file-tidy): the agent proposes a clearer name or a better
 * place for a file in the user's source folders. A proposal never runs on its own, whatever the
 * autonomy: the user confirms each one (POST /api/chat/agent, op execute). Confirming only writes the
 * order into source_files.tidy; md-sync on the PC carries it out on its next pass, never overwriting
 * an existing file, and reports done or failed there.
 */

type Ctx = { client: KortexClient; userId: string };

export interface TidyPlan {
  file_id: string;
  /** Source ref now (`onedrive:Scans/scan001.pdf`). */
  from: string;
  /** Source-relative path afterwards (same source). */
  to: string;
  action: "rename" | "move";
}

interface TidyFileRow {
  id: string;
  source: string;
  path: string;
  name: string;
  ext: string;
  folder: string;
  size_bytes: number;
  mtime: string | null;
  hash: string | null;
  tidy: Json | null;
}

const COLS = "id,source,path,name,ext,folder,size_bytes,mtime,hash,tidy";

/** Windows refuses these as names (also with an extension). */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** Windows-safe file name: no path characters, no trailing dot or space. */
const cleanName = (s: string) =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");

/**
 * The plan for a proposal: the file by its ref, the new name (extension kept) and/or folder (same
 * source). An error text when it cannot work.
 */
export async function planTidy(
  ctx: Ctx,
  input: { ref: string; new_name?: string; folder?: string },
): Promise<{ ok: true; plan: TidyPlan; name: string } | { ok: false; error: string }> {
  const ref = parseSourceRef(input.ref);
  if (!ref || ref.source === "vault") return { ok: false, error: t("Give the file's source reference, e.g. onedrive:Scans/scan001.pdf") };
  const { data, error } = await ctx.client.from("source_files").select(COLS).eq("user_id", ctx.userId).eq("source", ref.source).eq("path", ref.path).maybeSingle();
  if (error && !isMissingFileMemory(error)) return { ok: false, error: error.message };
  const f = data as TidyFileRow | null;
  if (!f) return { ok: false, error: t("File not found") };
  let name = input.new_name ? cleanName(input.new_name) : f.name;
  if (!name) return { ok: false, error: t("The new name is empty") };
  if (f.ext && extOf(name) !== f.ext) {
    if (extOf(name) && extOf(name) !== f.ext) return { ok: false, error: t("The extension stays .{ext}", { ext: f.ext }) };
    name = `${name}.${f.ext}`;
  }
  if (name.length > 120) return { ok: false, error: t("The new name is too long") };
  // A leading dot hides the file; CON, NUL, COM1 ... cannot exist on Windows.
  if (name.startsWith(".") || RESERVED_NAME.test(name)) return { ok: false, error: t("This name is not possible for a file") };
  const folder = input.folder !== undefined ? (input.folder.trim() ? normalizeSourcePath(input.folder) : "") : f.folder;
  if (folder === null) return { ok: false, error: t("Give the folder inside the same source, e.g. Dokumente/Versicherungen") };
  const to = folder ? `${folder}/${name}` : name;
  if (!normalizeSourcePath(to)) return { ok: false, error: t("Invalid target") };
  if (to === f.path) return { ok: false, error: t("Name and place stay the same") };
  return {
    ok: true,
    name: f.name,
    plan: { file_id: f.id, from: sourceFileRef(f.source, f.path) ?? input.ref, to, action: parentOf(to) === f.folder ? "rename" : "move" },
  };
}

/**
 * Confirmed by the user: md-sync carries the order out on its next pass. The order is bound to the file
 * as the proposal saw it (place, size, date, content hash): md-sync refuses it when the file changed, and
 * after 7 days.
 */
export async function confirmTidy(ctx: Ctx, plan: TidyPlan & { reason?: string }, now: Date): Promise<{ ok: boolean; error?: string }> {
  const { data: row, error: readError } = await ctx.client.from("source_files").select(COLS).eq("user_id", ctx.userId).eq("id", plan.file_id).maybeSingle();
  if (readError) return { ok: false, error: isMissingFileMemory(readError) ? t("File not found") : readError.message };
  const f = row as TidyFileRow | null;
  if (!f) return { ok: false, error: t("File not found") };
  const fromRef = sourceFileRef(f.source, f.path);
  if (!fromRef || fromRef !== plan.from) return { ok: false, error: t("The file was moved since the proposal") };
  const order = {
    state: "confirmed",
    action: plan.action,
    from: fromRef,
    to: plan.to,
    size_bytes: f.size_bytes,
    mtime: f.mtime,
    hash: f.hash,
    reason: plan.reason ?? null,
    confirmed_at: now.toISOString(),
  };
  const { data, error } = await ctx.client.from("source_files").update({ tidy: order as Json }).eq("user_id", ctx.userId).eq("id", plan.file_id).select("id");
  if (error) return { ok: false, error: isMissingFileMemory(error) ? t("File not found") : error.message };
  return data?.length ? { ok: true } : { ok: false, error: t("File not found") };
}

/**
 * Takes a confirmed order back: not carried out yet, it is withdrawn; already done, md-sync gets the
 * order to put the file back (again never overwriting).
 */
export async function undoTidy(ctx: Ctx, fileId: string, now: Date): Promise<{ ok: boolean; error?: string }> {
  const { data, error } = await ctx.client.from("source_files").select(COLS).eq("user_id", ctx.userId).eq("id", fileId).maybeSingle();
  if (error || !data) return { ok: false, error: t("File not found") };
  const f = data as TidyFileRow;
  const tidy = (f.tidy && typeof f.tidy === "object" && !Array.isArray(f.tidy) ? f.tidy : {}) as Record<string, unknown>;
  if (tidy.state === "confirmed") {
    const { error: e } = await ctx.client.from("source_files").update({ tidy: { ...tidy, state: "withdrawn", withdrawn_at: now.toISOString() } as Json }).eq("user_id", ctx.userId).eq("id", fileId);
    return e ? { ok: false, error: e.message } : { ok: true };
  }
  const back = typeof tidy.from === "string" ? parseSourceRef(tidy.from) : null;
  if (tidy.state !== "done" || !back) return { ok: false, error: t("Nothing to take back") };
  return confirmTidy(ctx, { file_id: fileId, from: sourceFileRef(f.source, f.path) ?? "", to: back.path, action: parentOf(back.path) === f.folder ? "rename" : "move", reason: "undo" }, now);
}
