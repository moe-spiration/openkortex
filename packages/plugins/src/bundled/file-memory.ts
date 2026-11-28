import { FILE_TIERS, formatBytes, type FileTier, type TierRule } from "@kortex/db/file-memory";
import { t, tn } from "@kortex/i18n";
import { z } from "zod";
import "../i18n";
import { definePlugin } from "../manifest";
import { writeSection, type SectionDef, type SectionLocale } from "../sections";
import { parseFolderLine } from "./local-folders";

/*
 * File memory (plan 2026-11-25, section 4 rule 3 and section 5): Kortex knows the files in the
 * connected source folders without copying them. md-sync indexes them read-only in tiers (know,
 * understand, evaluate), writes one folder card per folder with text files and turns a file into a
 * normal entry once it is touched (cited repeatedly, opened, pinned, linked). The copilot, the
 * search and MCP `brain_search` find files next to entries. The skill "Tidy up files" proposes
 * names and places; every rename waits for the user's OK and md-sync carries it out.
 *
 * Settings:
 *   tiers        "onedrive:Dokumente/Versicherungen = 3", "onedrive:Projekte = 0" (per folder and below)
 *   night_start, night_end   hours of the night window for tier 3 (OCR, description, kind)
 *   budget share (spendsAi)
 */

/** The sections of a folder card. "My notes" belongs to the user. */
export const FOLDER_CARD_SECTIONS: readonly SectionDef[] = [
  { key: "files", headings: { en: "Files", de: "Dateien" }, owner: "plugin" },
  { key: "own", headings: { en: "My notes", de: "Eigene Notizen" }, owner: "user" },
];

export const FILE_TIDY_TOOL = "file_tidy";

export const fileMemoryPlugin = definePlugin({
  id: "file-memory",
  kind: "feature",
  label: () => t("File memory"),
  help: () => t("Knows the files in your local folders, finds them in search and the copilot, and keeps one card per folder."),
  icon: "folder-search",
  version: "1.0.0",
  edition: "oss",
  requires: ["local-folders"],
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  spendsAi: true,
  settings: z.object({
    tiers: z.array(z.string().trim().min(1).max(400)).max(200).default([]),
    night_start: z.number().int().min(0).max(23).default(1),
    night_end: z.number().int().min(0).max(23).default(6),
  }),
  settingsLabels: {
    tiers: {
      label: () => t("Index tier per folder"),
      help: () => t("E.g. \"onedrive:Dokumente/Versicherungen = 3\". 0 ignore, 1 name and date, 2 full text, 3 also OCR and a short description."),
    },
    night_start: { label: () => t("Night work from (hour)"), help: () => t("Tier 3 (OCR, description) only runs at night, within the budget share.") },
    night_end: { label: () => t("Night work until (hour)") },
  },
  contributes: {
    types: ["folder_card"],
    skills: [
      {
        id: "file-tidy",
        command: "dateien",
        icon: "folder",
        tint: "#60A5FA",
        label: () => t("Tidy up files"),
        help: () => t("Proposes clear names and places for files in your local folders. Nothing moves without your OK."),
        ask: () => t("Which folder should I look through?"),
        instructions: {
          en: "Skill tidy up files: look through the files of the folder the user names (vault_search finds files with their source reference like onedrive:Dokumente/x.pdf). For files with unclear names propose a name after the scheme \"YYYY-MM-DD Kind Counterparty Subject.ext\" (date of the document, at most six words of subject, keep the extension) and, where it clearly belongs elsewhere, a folder next to related files. Call file_tidy once per file. Every proposal waits for the user's OK; never claim that something was renamed. Leave files alone whose name is already clear.",
          de: "Fähigkeit Dateien aufräumen: Sieh Dir die Dateien des Ordners an, den der Nutzer nennt (vault_search findet Dateien mit ihrem Quellverweis wie onedrive:Dokumente/x.pdf). Schlage für Dateien mit unklarem Namen einen Namen nach dem Schema \"JJJJ-MM-TT Art Gegenseite Betreff.ext\" vor (Datum des Dokuments, höchstens sechs Wörter Betreff, Endung behalten) und, wo sie eindeutig woanders hingehört, einen Ordner bei verwandten Dateien. Rufe file_tidy einmal je Datei auf. Jeder Vorschlag wartet auf das OK des Nutzers; behaupte nie, etwas sei umbenannt. Lass Dateien in Ruhe, deren Name schon klar ist.",
        },
      },
    ],
    // Writes into the user's own folders, but only after the OK for each file (always a proposal).
    tools: [{ name: FILE_TIDY_TOOL, risk: "write" }],
    sections: FOLDER_CARD_SECTIONS,
  },
});

// --- Settings -----------------------------------------------------------------------------------

/** "onedrive:Dokumente/Versicherungen = 3" -> a tier rule; invalid lines are dropped. */
export function parseTierLines(raw: readonly string[] | undefined): TierRule[] {
  const out: TierRule[] = [];
  for (const line of raw ?? []) {
    const m = /^(.*?)\s*=\s*([0-3])\s*$/.exec(line);
    if (!m) continue;
    const at = parseFolderLine(m[1]!);
    const tier = Number(m[2]) as FileTier;
    if (at && (FILE_TIERS as readonly number[]).includes(tier)) out.push({ ...at, tier });
  }
  return out;
}

export interface FileMemorySettings {
  tiers: TierRule[];
  nightStart: number;
  nightEnd: number;
}

/** The plugin's settings, parsed (from resolveSettings). */
export function fileMemorySettings(settings: Record<string, unknown>): FileMemorySettings {
  const tiers = Array.isArray(settings.tiers) ? settings.tiers.filter((x): x is string => typeof x === "string") : [];
  const hour = (v: unknown, d: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 23 ? v : d);
  return { tiers: parseTierLines(tiers), nightStart: hour(settings.night_start, 1), nightEnd: hour(settings.night_end, 6) };
}

// --- Folder cards ---------------------------------------------------------------------------------

/** One file as its folder card lists it. */
export interface CardFile {
  name: string;
  ext: string;
  size_bytes: number;
  mtime: string | null;
  kind?: string | null;
  description?: string | null;
}

export const MAX_CARD_LINES = 200;

const KIND_LABEL: Record<string, { en: string; de: string }> = {
  pdf: { en: "PDF", de: "PDF" },
  docx: { en: "Word", de: "Word" },
  xlsx: { en: "Excel", de: "Excel" },
  pptx: { en: "PowerPoint", de: "PowerPoint" },
};

const extLabel = (ext: string, locale: SectionLocale) => KIND_LABEL[ext]?.[locale] ?? (ext ? ext.toUpperCase() : "?");
const clean = (s: string) => s.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();

/** `- **name** · PDF · 12 KB · 2024-03-01 · Police: Hausratversicherung` */
export function cardLine(f: CardFile, locale: SectionLocale): string {
  const what = f.kind || f.description ? [f.kind ? clean(f.kind) : null, f.description ? clean(f.description) : null].filter(Boolean).join(": ") : null;
  return `- **${clean(f.name).replace(/\*/g, "")}** · ${[extLabel(f.ext, locale), formatBytes(f.size_bytes), f.mtime?.slice(0, 10) ?? null, what].filter(Boolean).join(" · ")}`;
}

/**
 * Body of the "Files" section: what is here (one summary line), then one line per file, newest first.
 * Words are in the current language (md-sync sets the account's language at start); `locale` picks the
 * file-kind labels.
 */
export function folderCardFilesBody(ref: string, files: readonly CardFile[], locale: SectionLocale): string {
  const sorted = [...files].sort((a, b) => (b.mtime ?? "").localeCompare(a.mtime ?? "") || a.name.localeCompare(b.name));
  const years = sorted.map((f) => f.mtime?.slice(0, 4)).filter((y): y is string => !!y).sort();
  const span = years.length ? (years[0] === years.at(-1) ? years[0] : `${years[0]}–${years.at(-1)}`) : null;
  const byExt = new Map<string, number>();
  for (const f of sorted) byExt.set(extLabel(f.ext, locale), (byExt.get(extLabel(f.ext, locale)) ?? 0) + 1);
  const mix = [...byExt.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`).join(", ");
  const count = tn(sorted.length, "{n} file", "{n} files");
  const head = [`\`${ref}\``, count + (mix ? ` (${mix})` : ""), span].filter(Boolean).join(" · ");
  const shown = sorted.slice(0, MAX_CARD_LINES).map((f) => cardLine(f, locale));
  const more = sorted.length - shown.length;
  if (more > 0) shown.push(`- ${t("… and {n} more", { n: more })}`);
  return [head, "", ...shown].join("\n");
}

/**
 * The card's Markdown: a new card gets its title, the "Files" section and an empty "My notes"; an
 * existing card only gets its "Files" section replaced, so the user's notes stay as they are.
 */
export function renderFolderCard(existing: string | null, title: string, ref: string, files: readonly CardFile[], locale: SectionLocale): string {
  const body = folderCardFilesBody(ref, files, locale);
  if (existing && existing.trim()) return writeSection(FOLDER_CARD_SECTIONS, existing, "files", body, locale);
  const start = `# ${clean(title)}\n`;
  const withFiles = writeSection(FOLDER_CARD_SECTIONS, start, "files", body, locale);
  return writeSection(FOLDER_CARD_SECTIONS, withFiles, "own", "", locale, { asUser: true });
}
