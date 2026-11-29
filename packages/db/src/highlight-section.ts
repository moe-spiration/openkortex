// Portable-Markdown-Spiegel der Highlights eines Eintrags ("Ein Ordner, eine Wahrheit"): die Zeilen aus
// `kortex.item_highlights` stehen zusätzlich als verwalteter Abschnitt im content_md, damit ein Umzug mit dem
// Ordner allein sie mitnimmt. Die Tabelle bleibt der Index (Reader-Positionen, Farben).
//
//   ## Highlights
//
//   - > Zitat aus dem Text · S. 12 <!-- highlight:<uuid> -->
//     Eigene Notiz dazu
//
// DB → Markdown: `withHighlightSection` (fremde Zeilen im Abschnitt und Text außerhalb bleiben). Markdown →
// DB beim Neuaufbau (Umzugsprobe, Import): `parseHighlightSection`.

import { getLocale, type Locale } from "@kortex/i18n";
import type { Insert, KortexClient } from "./client";

export const HIGHLIGHTS_HEADINGS: Readonly<Record<Locale, string>> = { en: "## Highlights", de: "## Highlights" };
const HEADING_LINE = /^## Highlights[ \t]*$/;
const FENCE = /^ {0,3}(```|~~~)/;
const MARKER = /<!--\s*highlight:([0-9a-f-]{36})\s*-->/i;
const PAGE_LABEL: Readonly<Record<Locale, string>> = { en: "p.", de: "S." };

export interface SectionHighlight {
  id: string;
  quote_text: string;
  note_text?: string | null;
  /** `{ page }` (PDF, book), `{ cfi }` (EPUB): only the page is shown. */
  locator?: unknown;
}

export interface ParsedHighlight {
  id: string | null;
  quote_text: string;
  note_text: string | null;
  page: number | null;
}

const oneLine = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const pageOf = (locator: unknown): number | null => {
  const p = (locator as { page?: unknown } | null | undefined)?.page;
  return typeof p === "number" && Number.isFinite(p) && p > 0 ? Math.round(p) : null;
};

/**
 * Start and end offset of the section: from its heading to the next `#`/`##` heading. Lines inside fenced
 * code blocks never count (a `## Highlights` in a code sample is text, not the section).
 */
function sectionRange(md: string): [number, number] | null {
  let fence: string | null = null;
  let start = -1;
  let offset = 0;
  for (const line of md.split("\n")) {
    const f = FENCE.exec(line)?.[1];
    if (fence) {
      if (f === fence) fence = null;
    } else if (f) {
      fence = f;
    } else if (start < 0 && HEADING_LINE.test(line)) {
      start = offset;
    } else if (start >= 0 && /^#{1,2} /.test(line)) {
      return [start, offset];
    }
    offset += line.length + 1;
  }
  return start < 0 ? null : [start, md.length];
}

export function formatHighlightLines(h: SectionHighlight, locale: Locale = getLocale()): string[] {
  const page = pageOf(h.locator);
  const quote = oneLine(h.quote_text).replace(/<!--|-->/g, "");
  const lines = [`- > ${quote}${page ? ` · ${PAGE_LABEL[locale]} ${page}` : ""} <!-- highlight:${h.id} -->`];
  const note = oneLine(h.note_text);
  if (note) lines.push(`  ${note}`);
  return lines;
}

/** Highlights listed in the section; null when the entry has none. */
export function parseHighlightSection(md: string): ParsedHighlight[] | null {
  const norm = md.replace(/\r\n?/g, "\n");
  const range = sectionRange(norm);
  if (!range) return null;
  const out: ParsedHighlight[] = [];
  for (const line of norm.slice(range[0], range[1]).split("\n").slice(1)) {
    const q = /^- > (.*)$/.exec(line);
    if (q) {
      let rest = q[1]!;
      const id = MARKER.exec(rest)?.[1]?.toLowerCase() ?? null;
      rest = rest.replace(MARKER, "").trim();
      const pm = /\s·\s(?:S\.|p\.)\s(\d+)$/.exec(rest);
      if (pm) rest = rest.slice(0, pm.index).trim();
      out.push({ id, quote_text: rest, note_text: null, page: pm ? Number(pm[1]) : null });
      continue;
    }
    const last = out[out.length - 1];
    const n = /^ {2}(\S.*)$/.exec(line);
    if (last && n) last.note_text = last.note_text ? `${last.note_text} ${n[1]!.trim()}` : n[1]!.trim();
  }
  return out;
}

/**
 * The entry with its highlights section showing `highlights` (oldest first). Our lines (with a marker)
 * are rendered fresh, any other line in the section is kept; with no highlights and no other lines the
 * section is removed. Text outside the section is never touched. Applying it twice is a no-op.
 */
export function withHighlightSection(md: string, highlights: readonly SectionHighlight[], locale: Locale = getLocale()): string {
  const norm = md.replace(/\r\n?/g, "\n");
  const range = sectionRange(norm);
  const lines = highlights.flatMap((h) => formatHighlightLines(h, locale));
  if (!range) {
    if (!lines.length) return md;
    return `${norm.trimEnd()}${norm.trim() ? "\n\n" : ""}${HIGHLIGHTS_HEADINGS[locale]}\n\n${lines.join("\n")}\n`;
  }
  const kept: string[] = [];
  let ours = false;
  for (const line of norm.slice(range[0], range[1]).split("\n").slice(1)) {
    if (/^- > /.test(line)) {
      ours = MARKER.test(line);
      if (!ours) kept.push(line);
      continue;
    }
    if (ours && /^ {2}\S/.test(line)) continue; // note line of one of ours
    ours = false;
    kept.push(line);
  }
  while (kept.length && !kept[0]!.trim()) kept.shift();
  while (kept.length && !kept[kept.length - 1]!.trim()) kept.pop();
  const before = norm.slice(0, range[0]).trimEnd();
  const after = norm.slice(range[1]).trim();
  const section =
    lines.length || kept.length
      ? [HIGHLIGHTS_HEADINGS[locale], "", ...lines, ...(lines.length && kept.length ? [""] : []), ...kept].join("\n").trimEnd()
      : "";
  const out = [before, section, after].filter(Boolean).join("\n\n");
  return norm.endsWith("\n") || !norm ? `${out}\n` : out;
}

/**
 * Re-renders the highlights section of one entry from `item_highlights` (after a highlight was added,
 * edited or removed). Scoped by user_id. Returns whether content_md changed. Never throws on a missing
 * entry; errors of the queries are thrown (callers that must not fail wrap it).
 * Optimistic concurrency: the write only lands while `updated_at` is still the one that was read, so an
 * edit saved in between (editor, md-sync) is never overwritten; then it reads again (up to 3 tries).
 */
export async function refreshHighlightSection(db: KortexClient, userId: string, itemId: string): Promise<boolean> {
  const { data: rows, error: e2 } = await db
    .from("item_highlights")
    .select("id,quote_text,note_text,locator,created_at")
    .eq("user_id", userId)
    .eq("item_id", itemId)
    .order("created_at", { ascending: true });
  if (e2) throw new Error(`highlight section: ${e2.message}`);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: item, error: e1 } = await db.from("knowledge_items").select("content_md,updated_at").eq("user_id", userId).eq("id", itemId).maybeSingle();
    if (e1) throw new Error(`highlight section: ${e1.message}`);
    if (!item) return false;
    const { content_md, updated_at } = item as { content_md: string | null; updated_at: string | null };
    const before = content_md ?? "";
    const next = withHighlightSection(before, (rows ?? []) as SectionHighlight[]);
    if (next === before) return false;
    let q = db.from("knowledge_items").update({ content_md: next }).eq("user_id", userId).eq("id", itemId);
    q = updated_at ? q.eq("updated_at", updated_at) : q.is("updated_at", null);
    const { data: written, error } = await q.select("id");
    if (error) throw new Error(`highlight section: ${error.message}`);
    if ((written ?? []).length) return true;
    // Someone saved the entry in between: read it again and render onto that version.
  }
  throw new Error("highlight section: the entry kept changing, section not updated");
}

/** Rows for `item_highlights` from a section (rebuild from the folder). Ids without a marker are new. */
export function highlightRowsFromSection(
  md: string,
  userId: string,
  itemId: string,
  newId: () => string,
): Insert<"item_highlights">[] {
  return (parseHighlightSection(md) ?? []).map((h) => ({
    id: h.id ?? newId(),
    user_id: userId,
    item_id: itemId,
    quote_text: h.quote_text,
    note_text: h.note_text,
    locator: h.page ? { page: h.page } : {},
  }));
}
