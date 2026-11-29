/*
 * Managed Markdown sections (plan 2026-11-25, section 3 point 6: "Markdown first"). A plugin writes
 * its results into `## Heading` sections of a normal entry; a section owned by the user (e.g. "My
 * notes") is never written by code. Headings are stored in the user's language and read in both, so
 * the entry stays a portable note that shows the same on web, Windows, Android, in the vault and in
 * Obsidian. The living dossier (apps/web/src/lib/dossier.ts) is the first user; topic pages and the
 * decision journal reuse it with their own section lists. Pure, covered by tests.
 */

export interface SectionDef {
  key: string;
  headings: { en: string; de: string };
  /** "plugin": written by code (agent, plugin); "user": written only by the user. */
  owner: "plugin" | "user";
}

export type SectionLocale = "en" | "de";

interface Range {
  key: string;
  /** Line of the heading. */
  start: number;
  /** First line after the section. */
  end: number;
}

const norm = (s: string) =>
  s
    .replace(/[*_`]/g, "")
    .replace(/[:：]\s*$/, "")
    .trim()
    .toLowerCase();

const keyOf = (defs: readonly SectionDef[], heading: string): string | null => {
  const h = norm(heading);
  return defs.find((d) => norm(d.headings.en) === h || norm(d.headings.de) === h)?.key ?? null;
};

/** The managed sections of a note: from their heading to the next heading of the same or a higher level. */
export function sectionRanges(defs: readonly SectionDef[], lines: readonly string[]): Range[] {
  const heads: { line: number; level: number; key: string | null }[] = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) return;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l);
    if (m) heads.push({ line: i, level: m[1]!.length, key: keyOf(defs, m[2]!) });
  });
  const out: Range[] = [];
  heads.forEach((h, i) => {
    if (!h.key || out.some((s) => s.key === h.key)) return;
    const next = heads.slice(i + 1).find((n) => n.level <= h.level);
    out.push({ key: h.key, start: h.line, end: next ? next.line : lines.length });
  });
  return out;
}

/** Body of every section (trimmed Markdown, "" when missing) and which ones exist. */
export function readSections(defs: readonly SectionDef[], md: string): { body: Record<string, string>; has: Record<string, boolean> } {
  const lines = md.split("\n");
  const found = sectionRanges(defs, lines);
  const body: Record<string, string> = {};
  const has: Record<string, boolean> = {};
  for (const d of defs) {
    const s = found.find((x) => x.key === d.key);
    has[d.key] = !!s;
    body[d.key] = s ? lines.slice(s.start + 1, s.end).join("\n").trim() : "";
  }
  return { body, has };
}

/** A list item as a managed list reads it (open items only; ticked ones are left out), or null. */
export function listPoint(line: string): string | null {
  const m = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[( |x|X)\]\s+)?(.+)$/.exec(line);
  return m && !m[1]?.trim() ? m[2]!.trim() : null;
}

/** The points of a list section. */
export const listPoints = (body: string): string[] =>
  body
    .split("\n")
    .map(listPoint)
    .filter((p): p is string => p !== null);

/**
 * Plain bullets for a managed list. Not "- [ ]": a checklist item would be synced into the task list.
 */
export const toBullets = (points: readonly string[]): string =>
  points
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((p) => `- ${p}`)
    .join("\n");

/** Line where a first section goes: after a leading title (H1) and the quote under it (TL;DR). */
function topOf(lines: readonly string[]): number {
  let i = 0;
  while (i < lines.length && !lines[i]!.trim()) i++;
  if (i >= lines.length || !/^#\s+/.test(lines[i]!)) return 0;
  i++;
  let j = i;
  while (j < lines.length && !lines[j]!.trim()) j++;
  if (j < lines.length && lines[j]!.startsWith(">")) {
    while (j < lines.length && lines[j]!.startsWith(">")) j++;
    return j;
  }
  return i;
}

/**
 * Writes one section: replaces its body when it exists, otherwise inserts it in the order of `defs`.
 * Everything else in the note stays as it is. Free text that would end up below a first new section
 * gets the heading of the user's section (the first def owned by "user"), so a later update can
 * never overwrite it. `force` is for the user's own editor: code paths may only write plugin sections.
 */
export function writeSection(
  defs: readonly SectionDef[],
  md: string,
  key: string,
  body: string,
  locale: SectionLocale,
  opts: { asUser?: boolean } = {},
): string {
  const def = defs.find((d) => d.key === key);
  if (!def) throw new Error(`unknown section ${key}`);
  if (def.owner === "user" && !opts.asUser) throw new Error(`section ${key} belongs to the user`);
  const order = defs.map((d) => d.key);
  const userDef = defs.find((d) => d.owner === "user");
  const lines = md.split("\n");
  const found = sectionRanges(defs, lines);
  const text = body.trim();
  const here = found.find((s) => s.key === key);
  let next: string[];
  if (here) {
    const tail = lines.slice(here.end);
    next = [...lines.slice(0, here.start + 1), "", ...(text ? [text, ""] : []), ...tail];
  } else {
    const block = [`## ${def.headings[locale]}`, "", ...(text ? [text, ""] : [])];
    const pos = order.indexOf(key);
    const later = found.filter((s) => order.indexOf(s.key) > pos).sort((a, b) => a.start - b.start)[0];
    const earlier = found.filter((s) => order.indexOf(s.key) < pos).sort((a, b) => b.end - a.end)[0];
    const at = later ? later.start : earlier ? earlier.end : topOf(lines);
    const head = lines.slice(0, at);
    while (head.length && !head[head.length - 1]!.trim()) head.pop();
    const rest = lines.slice(at);
    while (rest.length && !rest[0]!.trim()) rest.shift();
    const loose = !!userDef && userDef.key !== key && !later && !earlier && rest.length > 0 && !/^#{1,2}\s+/.test(rest[0]!);
    next = [...head, ...(head.length ? [""] : []), ...block, ...(loose ? [`## ${userDef!.headings[locale]}`, ""] : []), ...rest];
  }
  return next.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s*$/, "\n");
}

/** Takes one point off a list section: only its line goes. The note is returned unchanged when it is not there. */
export function removeListPoint(defs: readonly SectionDef[], md: string, key: string, point: string): string {
  const lines = md.split("\n");
  const range = sectionRanges(defs, lines).find((s) => s.key === key);
  if (!range) return md;
  const want = point.trim();
  for (let i = range.start + 1; i < range.end; i++) {
    if (listPoint(lines[i]!) !== want) continue;
    lines.splice(i, 1);
    return lines.join("\n");
  }
  return md;
}
