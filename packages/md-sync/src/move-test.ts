import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { duplicatesOf, filingOf, highlightRowsFromSection, originalOf, parseSourceRef, resolveSourceRef } from "@kortex/db";
import { SyncEngine } from "./engine";
import { canonicalFolderPath, parseMarkdown } from "./frontmatter";
import { exists, scanVault } from "./fs-utils";
import { silentLogger, type Logger } from "./logger";
import { OriginalKeeper } from "./originals";
import { hashFile } from "./originals-index";
import { dirnameRel, isUuid } from "./paths";
import type { RemoteStore } from "./remote/store";
import type { OriginalsRemote } from "./remote/originals-store";
import { readSettingsFile } from "./settings-mirror";
import { KORTEX_DIR } from "./vault-layout";

/*
 * Umzugsprobe ("Ein Ordner, eine Wahrheit", plan 2026-11-25 section 4): a fresh Kortex is built from a COPY
 * of a vault folder alone, then compared with the folder: every entry (id, title, type, folder, metadata,
 * text), every original (the file its source reference names, with its hash), every reference (source
 * relative, never an absolute path of one PC), the highlights (rebuilt from the `## Highlights` sections)
 * and the settings (`.kortex/settings.json`). The given folder is never touched: the test works on a copy.
 * The target must be empty: an in-memory store, or an empty Kortex (selfhost migrations) by its URL.
 */

export interface MoveTestOptions {
  /** The vault to move (read only). */
  sourceVault: string;
  /** An EMPTY target store. */
  remote: RemoteStore & OriginalsRemote;
  logger?: Logger;
  /** Keep the working copy (default: removed). */
  keepCopy?: boolean;
}

export interface MoveTestReport {
  copy: string | null;
  entries: number;
  originals: number;
  references: number;
  highlights: number;
  settings: number | null;
  problems: string[];
}

/** Engine bookkeeping of the old installation: the new one starts without it. */
const SKIP_COPY = new Set([`${KORTEX_DIR}/state.json`, `${KORTEX_DIR}/originals.json`, `${KORTEX_DIR}/daemon.lock`, `${KORTEX_DIR}/trash`]);
const ABSOLUTE_PATH = /(^|["\s])([a-zA-Z]:[\\/]|\\\\[^\\]+\\|\/(Users|home)\/)/;

interface Expected {
  rel: string;
  title: unknown;
  type: unknown;
  folder: string;
  metadata: Record<string, unknown>;
  body: string;
}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );

export async function runMoveTest(o: MoveTestOptions): Promise<MoveTestReport> {
  const log = o.logger ?? silentLogger;
  const problems: string[] = [];
  const work = await mkdtemp(path.join(tmpdir(), "kortex-move-"));
  const copy = path.join(work, "vault");
  try {
    if ((await o.remote.listItemVersions()).length) throw new Error("the target Kortex is not empty: the move test needs an empty one");
    await cp(o.sourceVault, copy, {
      recursive: true,
      filter: (src) => {
        const rel = path.relative(o.sourceVault, src).split(path.sep).join("/");
        return !SKIP_COPY.has(rel);
      },
    });

    // What the folder says.
    const expected = new Map<string, Expected>();
    for (const rel of (await scanVault(copy)).files) {
      let parsed;
      try {
        parsed = parseMarkdown(await readFile(path.join(copy, ...rel.split("/")), "utf8"));
      } catch (e) {
        problems.push(`${rel}: unreadable frontmatter (${e instanceof Error ? e.message : String(e)})`);
        continue;
      }
      const id = parsed.data.id;
      if (typeof id !== "string" || !isUuid(id)) continue; // a hand-written note without id gets a new one
      if (expected.has(id)) problems.push(`${rel}: id ${id} is used twice`);
      const meta = parsed.data.metadata && typeof parsed.data.metadata === "object" ? (parsed.data.metadata as Record<string, unknown>) : {};
      expected.set(id, { rel, title: parsed.data.title, type: parsed.data.type, folder: canonicalFolderPath(dirnameRel(rel)), metadata: meta, body: parsed.body });
    }

    // Build the new Kortex from the folder.
    const engine = new SyncEngine({ vaultPath: copy, remote: o.remote, watch: false, reconcileIntervalMs: 0, logger: log });
    await engine.start();
    await engine.idle();
    await engine.stop();

    // Entries.
    const versions = await o.remote.listItemVersions();
    const items = new Map((await o.remote.getItems(versions.map((v) => v.id))).map((i) => [i.id, i]));
    let entries = 0;
    let originals = 0;
    let references = 0;
    let highlights = 0;
    for (const [id, want] of expected) {
      const got = items.get(id);
      if (!got) {
        problems.push(`${want.rel}: entry ${id} missing after the move`);
        continue;
      }
      entries++;
      if (typeof want.title === "string" && got.title !== want.title) problems.push(`${want.rel}: title "${got.title}" instead of "${want.title}"`);
      if (typeof want.type === "string" && got.type !== want.type) problems.push(`${want.rel}: type ${got.type} instead of ${want.type}`);
      if (canonicalFolderPath(got.folder_path) !== want.folder) problems.push(`${want.rel}: folder ${got.folder_path} instead of ${want.folder}`);
      if (stable(got.metadata ?? {}) !== stable(want.metadata)) problems.push(`${want.rel}: metadata differs after the move`);
      if ((got.content_md ?? "").trim() !== want.body.trim()) problems.push(`${want.rel}: text differs after the move`);

      // Originals and references.
      const meta = want.metadata;
      if (ABSOLUTE_PATH.test(JSON.stringify(meta))) problems.push(`${want.rel}: metadata holds an absolute path (use a source reference)`);
      const refs = [originalOf(meta)?.ref, filingOf(meta)?.from, filingOf(meta)?.to, ...duplicatesOf(meta).filter((d) => d.state !== "deleted").map((d) => d.ref)].filter(
        (r): r is string => typeof r === "string" && r.length > 0,
      );
      for (const ref of refs) {
        references++;
        if (!parseSourceRef(ref)) problems.push(`${want.rel}: invalid reference ${ref}`);
      }
      const original = originalOf(meta);
      if (original) {
        const abs = resolveSourceRef(original.ref, { vault: copy }, path.join);
        if (!abs) {
          // Another source (onedrive:...): resolved on the PC that has it, not part of the vault copy.
          continue;
        }
        if (!(await exists(abs))) problems.push(`${want.rel}: original ${original.ref} is not in the folder`);
        else {
          originals++;
          if (original.hash && (await hashFile(abs)) !== original.hash) problems.push(`${want.rel}: original ${original.ref} has other bytes than recorded`);
        }
      }
      highlights += highlightRowsFromSection(want.body, o.remote.userId, id, () => "new").length;
    }

    // The keeper on the new Kortex finds every original in the folder: nothing to fetch, nothing missing.
    // The stopped engine still knows where each entry's .md lies (a fetch would go next to it).
    const keeper = await new OriginalKeeper({ vaultPath: copy, remote: o.remote, engine, pollMs: 0 }).load();
    for (const step of await keeper.sweep({ dryRun: true })) {
      if (step.action === "fetch") problems.push(`entry ${step.id}: the new Kortex would fetch its original from Storage (${step.to ?? ""})`);
    }

    const settings = await readSettingsFile(copy);
    return { copy: o.keepCopy ? copy : null, entries, originals, references, highlights, settings: settings ? Object.keys(settings).length : null, problems };
  } finally {
    if (!o.keepCopy) await rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
}
