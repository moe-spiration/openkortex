import { isSourceId, normalizeSourcePath, VAULT_SOURCE } from "@kortex/db/source-ref";
import { t } from "@kortex/i18n";
import { z } from "zod";
import "../i18n";
import { definePlugin } from "../manifest";

/*
 * Connector "Local folders" (plan 2026-11-25, section 4 rule 5): one connector for every cloud,
 * because OneDrive, Google Drive, Dropbox and a NAS are folders on the PC. md-sync reads them
 * read-only. The account only names the sources (id and label) and which of their folders are
 * sensitive; the folder of a source on a PC lives in that PC's md-sync config
 * (KORTEX_SOURCES="onedrive=C:\Users\me\OneDrive"), never in the database. A new PC only needs the
 * mapping again.
 *
 * Settings are lists of short lines (the generic form edits them as one line separated by ";"):
 *   sources    "onedrive = OneDrive", "nas"
 *   sensitive  "onedrive:Gesundheit", "nas:Privat/Steuer" (that folder and below: name and metadata only)
 */

const lines = (max: number) => z.array(z.string().trim().min(1).max(400)).max(max).default([]);

/** Sensitive lines must all parse: a line that does not would protect nothing (fail open), so saving refuses it. */
const sensitiveLines = lines(200).superRefine((list, ctx) => {
  const bad = list.filter((l) => parseFolderLine(l) === null);
  if (bad.length)
    ctx.addIssue({ code: "custom", message: t("Sensitive folders: \"{line}\" is no source folder. Write it as source:folder, e.g. onedrive:Gesundheit.", { line: bad[0]!.slice(0, 80) }) });
});

export const localFoldersPlugin = definePlugin({
  id: "local-folders",
  kind: "connector",
  label: () => t("Local folders"),
  help: () => t("Folders on your PC (OneDrive, Google Drive, Dropbox, NAS) that Kortex may read. Kortex never changes them."),
  icon: "hard-drive",
  version: "1.0.0",
  edition: "oss",
  // md-sync on the PC reads the folders; the other platforms show what it found.
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  defaultEnabled: false,
  settings: z.object({
    sources: lines(50),
    sensitive: sensitiveLines,
  }),
  settingsLabels: {
    sources: {
      label: () => t("Sources"),
      help: () => t("One per entry, e.g. \"onedrive = OneDrive\". Which folder that is on a PC is set there in the desktop app (KORTEX_SOURCES). Empty: every folder set up on the PC."),
    },
    sensitive: {
      label: () => t("Sensitive folders"),
      help: () => t("E.g. \"onedrive:Gesundheit\". Only the name and the date of files there reach Kortex, never their content."),
    },
  },
  contributes: {},
});

export interface SourceDef {
  id: string;
  label: string;
}

/** A folder of a source: "" is the whole source. */
export interface SourceFolder {
  source: string;
  folder: string;
}

const looksLikePath = (s: string) => /^[a-z]:[\\/]|^[\\/]|\\/i.test(s);

/** "onedrive = OneDrive" -> { id, label }. Lines without a valid id are dropped; a label never holds a path. */
export function parseSourceLines(raw: readonly string[] | undefined): SourceDef[] {
  const out: SourceDef[] = [];
  for (const line of raw ?? []) {
    const eq = line.indexOf("=");
    const id = (eq < 0 ? line : line.slice(0, eq)).trim().toLowerCase();
    const label = eq < 0 ? "" : line.slice(eq + 1).trim();
    if (!isSourceId(id) || id === VAULT_SOURCE || out.some((s) => s.id === id)) continue;
    out.push({ id, label: label && !looksLikePath(label) ? label.slice(0, 80) : id });
  }
  return out;
}

/** "onedrive:Gesundheit", "onedrive/Gesundheit" or "onedrive" (the whole source) -> { source, folder }; null when invalid. */
export function parseFolderLine(line: string): SourceFolder | null {
  const raw = line.trim();
  // "onedrive/Gesundheit" (or with a backslash) means "onedrive:Gesundheit".
  const sep = /^([a-z][a-z0-9_-]{1,31})[\\/](.+)$/i.exec(raw);
  const s = !raw.includes(":") && sep ? `${sep[1]}:${sep[2]}` : raw;
  const i = s.indexOf(":");
  const source = (i < 0 ? s : s.slice(0, i)).trim().toLowerCase();
  if (!isSourceId(source) || source === VAULT_SOURCE) return null;
  const rest = i < 0 ? "" : s.slice(i + 1).trim();
  if (!rest) return { source, folder: "" };
  const folder = normalizeSourcePath(rest);
  return folder ? { source, folder } : null;
}

export const parseFolderLines = (raw: readonly string[] | undefined): SourceFolder[] =>
  (raw ?? []).map(parseFolderLine).filter((f): f is SourceFolder => f !== null);

/** The connector's settings, parsed (from resolveSettings). */
export function localFoldersSettings(settings: Record<string, unknown>): { sources: SourceDef[]; sensitive: SourceFolder[] } {
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return { sources: parseSourceLines(list(settings.sources)), sensitive: parseFolderLines(list(settings.sensitive)) };
}

/**
 * Fail closed: true when the STORED sensitive lines (before validation) hold one that does not parse, or are no
 * list of lines at all. resolveSettings would drop such a field to its default (nothing sensitive); the scanner then
 * treats every source as sensitive until the line is fixed.
 */
export function sensitiveSettingBroken(stored: unknown): boolean {
  const raw = stored && typeof stored === "object" ? (stored as Record<string, unknown>).sensitive : undefined;
  if (raw === undefined) return false;
  if (!Array.isArray(raw)) return true;
  return raw.some((l) => typeof l !== "string" || (l.trim() !== "" && parseFolderLine(l) === null));
}
