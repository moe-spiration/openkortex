/*
 * Filing assistant ("Ablage-Assistent", plan 2026-11-25 section 4 rule 4): the pure naming and placement
 * rules for an original that Kortex files into the folder. md-sync applies them (it knows the folder on
 * disk and picks the free name), the web shows them (settings preview, "abgelegt von ... nach ...", "Heute")
 * and the cleanup helper uses them for old originals. No I/O here.
 *
 *   Name:  `JJJJ-MM-TT Art Gegenseite Betreff.ext`, e.g. `2026-11-14 Rechnung MediaMarkt Fernseher LG OLED.pdf`
 *          date = date of the document (invoice, letter, capture), else the arrival date; kind from the type
 *          and the recognition; counterparty and subject from the extraction, subject at most six words.
 *          Windows-safe characters, at most 120 characters with the extension, " (2)" on a collision.
 *          The `.md` of the entry carries the same name; the old name stays in `metadata.original_name`.
 *
 * Metadata keys (all in the entry's frontmatter, so the folder alone carries them):
 *   metadata.filing_hint  what the organizer recognised (document_date, kind, counterparty, subject)
 *   metadata.original     the original next to the entry: { ref, hash, size_bytes, mime_type, confirmed_at }
 *   metadata.original_name  the file name it arrived with
 *   metadata.filing       the last filing step: { state, from, to, at, by, request? }
 *   metadata.duplicates   dropped copies of this file kept in 00_Inbox/Dropzone/Doppelt/
 */

import { t } from "@kortex/i18n";
import "./i18n";
import { typeLabel } from "./type-registry";

export const FILING_PLACEHOLDERS = ["date", "kind", "counterparty", "subject"] as const;
export type FilingPlaceholder = (typeof FILING_PLACEHOLDERS)[number];

export const DEFAULT_FILING_TEMPLATE = "{date} {kind} {counterparty} {subject}";
/** Whole file name including the extension. */
export const MAX_FILE_NAME = 120;
/** The stem (also the `.md` name): the vault limits file names to 100 characters (md-sync sanitizeName). */
export const MAX_FILING_STEM = 100;
export const MAX_SUBJECT_WORDS = 6;
const MAX_KIND_WORDS = 3;
const MAX_COUNTERPARTY_WORDS = 4;
const MAX_TEMPLATE = 200;

/** What the organizer recognised for the name (metadata.filing_hint). Every field may be missing. */
export interface FilingHint {
  document_date?: string | null;
  kind?: string | null;
  counterparty?: string | null;
  subject?: string | null;
}

export interface FilingFacts {
  /** YYYY-MM-DD */
  date: string;
  /** Where the date came from: the document itself, or the arrival in Kortex. */
  dateSource: "document" | "arrival";
  kind: string;
  counterparty: string | null;
  subject: string | null;
}

export interface FilingItem {
  type: string;
  title: string;
  metadata: unknown;
  created_at?: string | null;
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const text = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s || null;
};

/** YYYY-MM-DD of an ISO date / timestamp / RFC 2822 mail date, null when it is no real calendar date. */
export function isoDay(v: unknown): string | null {
  const s = text(v);
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  let day: string | null = null;
  if (m) day = `${m[1]}-${m[2]}-${m[3]}`;
  else {
    const ms = Date.parse(s);
    if (Number.isNaN(ms)) return null;
    day = new Date(ms).toISOString().slice(0, 10);
  }
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day) return null;
  const year = Number(day.slice(0, 4));
  return year >= 1900 && year <= 2200 ? day : null;
}

export const filingHintOf = (metadata: unknown): FilingHint => obj(obj(metadata).filing_hint) as FilingHint;

/** Kind when the recognition found none: from the item type. */
export function defaultKind(type: string): string {
  switch (type) {
    case "pdf":
      return t("Document");
    case "image":
      return t("Photo");
    case "email":
      return t("Email");
    default:
      return typeLabel(type);
  }
}

const firstWords = (s: string | null, n: number): string | null => {
  if (!s) return null;
  const words = s.split(" ").filter(Boolean).slice(0, n);
  return words.length ? words.join(" ") : null;
};

/** Facts for the name of an item's original (pure: arrival = created_at, else `now`). */
export function filingFacts(item: FilingItem, now: Date = new Date()): FilingFacts {
  const meta = obj(item.metadata);
  const hint = filingHintOf(meta);
  const docDate =
    isoDay(hint.document_date) ??
    isoDay(meta.date) ?? // receipt date, mail date
    isoDay(meta.captured_at) ??
    isoDay(meta.taken_at);
  const arrival = isoDay(item.created_at) ?? now.toISOString().slice(0, 10);
  const counterparty = firstWords(
    safePart(
      text(hint.counterparty) ??
        text(meta.issuer) ??
        text(meta.shop) ??
        text(meta.sender_name) ??
        text(meta.from_name),
    ),
    MAX_COUNTERPARTY_WORDS,
  );
  const kind = firstWords(safePart(text(hint.kind)), MAX_KIND_WORDS) ?? defaultKind(item.type);
  let subject = safePart(text(hint.subject) ?? text(meta.subject) ?? text(item.title));
  // The title often repeats the counterparty or the date ("MediaMarkt 2026-11-14"): drop what the name has.
  if (subject) subject = stripRepeats(subject, [counterparty, kind, docDate ?? arrival]);
  return {
    date: docDate ?? arrival,
    dateSource: docDate ? "document" : "arrival",
    kind,
    counterparty,
    subject: firstWords(subject, MAX_SUBJECT_WORDS),
  };
}

function stripRepeats(subject: string, parts: readonly (string | null)[]): string | null {
  let words = subject.split(" ");
  for (const part of parts) {
    if (!part) continue;
    const drop = new Set(part.toLowerCase().split(" "));
    words = words.filter((w) => !drop.has(w.toLowerCase()));
  }
  const out = words.join(" ").trim();
  return out || null;
}

// --- Windows-safe names ---------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

/** One part of a name: no characters Windows rejects, no brackets of wiki links, one space between words. */
function safePart(s: string | null): string | null {
  if (!s) return null;
  const out = s
    .normalize("NFC")
    .replace(FORBIDDEN, " ")
    .replace(/[[\]{}#^]/g, " ")
    .replace(/\.conflict-/gi, " conflict ")
    .replace(/\s+/g, " ")
    .trim();
  return out || null;
}

/** Cuts at a word boundary to at most `max` characters, without a trailing dot, dash or space. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const hard = s.slice(0, max);
  const soft = hard.replace(/\s+\S*$/, "");
  return (soft.length >= max * 0.6 ? soft : hard).replace(/[\s.\-_,;]+$/, "");
}

/** A whole stem as the file systems need it (no leading dot, no trailing dot/space, no reserved name). */
export function windowsSafeStem(raw: string, max: number = MAX_FILING_STEM): string {
  let s = (safePart(raw) ?? "").replace(/^[.\s]+/, "");
  s = cut(s, max).replace(/[.\s]+$/, "");
  if (!s) s = t("Document");
  if (RESERVED.test(s.split(".")[0] ?? s)) s = `${s}_`;
  return s;
}

// --- Template ------------------------------------------------------------------------------------

const PLACEHOLDER = /\{([a-z_]+)\}/g;

export function validateFilingTemplate(template: string): { ok: true } | { ok: false; error: string } {
  const tpl = template.trim();
  if (!tpl) return { ok: false, error: t("The template is empty") };
  if (tpl.length > MAX_TEMPLATE) return { ok: false, error: t("The template is too long") };
  const used = [...tpl.matchAll(PLACEHOLDER)].map((m) => m[1]!);
  const unknown = used.filter((p) => !(FILING_PLACEHOLDERS as readonly string[]).includes(p));
  if (unknown.length) return { ok: false, error: t("Unknown placeholder: {name}", { name: `{${unknown[0]}}` }) };
  if (!used.length) return { ok: false, error: t("The template needs at least one placeholder") };
  if (/[<>:"/\\|?*]/.test(tpl.replace(PLACEHOLDER, ""))) return { ok: false, error: t("The template contains characters Windows does not allow") };
  return { ok: true };
}

/** Template from the settings, the default when it is missing or broken. */
export const filingTemplateOf = (raw: unknown): string =>
  typeof raw === "string" && validateFilingTemplate(raw).ok ? raw.trim() : DEFAULT_FILING_TEMPLATE;

/**
 * The stem (file name without extension) for `facts`. Empty placeholders disappear with their space;
 * leaves room for the extension (120 characters in total) and for a later " (n)".
 */
export function renderFilingStem(template: string, facts: FilingFacts, ext = ""): string {
  const values: Record<FilingPlaceholder, string | null> = {
    date: facts.date,
    kind: facts.kind,
    counterparty: facts.counterparty,
    subject: facts.subject,
  };
  const filled = filingTemplateOf(template).replace(PLACEHOLDER, (_, name: string) =>
    safePart(values[name as FilingPlaceholder] ?? null) ?? "",
  );
  const room = Math.min(MAX_FILING_STEM, MAX_FILE_NAME - (ext ? ext.length + 1 : 0)) - " (99)".length;
  return windowsSafeStem(filled.replace(/\s+/g, " "), room);
}

/** Extension of a file name, lower case without dot ("" when none). */
export const extensionOf = (name: string): string => /\.([a-z0-9]{1,10})$/i.exec(name)?.[1]?.toLowerCase() ?? "";

export const fileNameOf = (stem: string, ext: string): string => (ext ? `${stem}.${ext}` : stem);

/**
 * First free stem: `stem`, then `stem (2)`, `stem (3)` ... `isTaken` gets each candidate (callers check the
 * `.md` and the original). Never returns a taken name; gives up with an error after `limit` tries.
 */
export function nextFreeStem(stem: string, isTaken: (candidate: string) => boolean, limit = 999): string {
  if (!isTaken(stem)) return stem;
  for (let n = 2; n <= limit; n++) {
    const candidate = `${stem} (${n})`;
    if (!isTaken(candidate)) return candidate;
  }
  throw new Error(`no free name for "${stem}"`);
}

// --- Records in metadata ----------------------------------------------------------------------

export type FilingState = "filed" | "ask" | "duplicate" | "undone";
export type FilingBy = "dropzone" | "sync" | "cleanup";
/** What the user asked for in the app; md-sync carries it out and clears it. */
export type FilingRequest =
  | { action: "undo"; at: string }
  /** `target: "source"` = next to the related files in the proposed source folder (file memory); else the vault. */
  | { action: "place"; at: string; target?: "vault" | "source" };

/** The source folder the file memory proposed while Kortex asks "Wohin?" (or where it filed it). */
export interface FilingProposal {
  source: string;
  folder: string;
  confidence: number;
}

export interface FilingRecord {
  state: FilingState;
  /** Source reference where the file came from (`vault:00_Inbox/Dropzone/Scan 12.pdf`), null = Storage. */
  from: string | null;
  /** Source reference where it is now; null while Kortex asks "Wohin?". */
  to: string | null;
  at: string;
  by: FilingBy;
  /** Stem before the filing (undo gives the entry its old name back). */
  previous_stem?: string | null;
  request?: FilingRequest | null;
  proposal?: FilingProposal | null;
}

export interface OriginalRecord {
  /** Source reference of the original (`vault:60_Documents/...pdf`). */
  ref: string;
  /** `file:<sha256>` like `content_hash` (dedup.ts fileHash). */
  hash: string | null;
  size_bytes: number | null;
  mime_type: string | null;
  /** md-sync wrote and checked the file in the folder: from then on Storage is only a display cache. */
  confirmed_at: string | null;
  /** Kortex put this file there itself (dropzone filing, fetched from Storage, cleanup helper): only such files are ever moved by md-sync. */
  placed_by: FilingBy | null;
}

export interface DuplicateCopy {
  /** Where the dropped copy lies (`vault:00_Inbox/Dropzone/Doppelt/Scan.pdf`). */
  ref: string;
  name: string;
  at: string;
  state: "kept" | "delete_requested" | "deleted";
}

const asFilingState = (v: unknown): FilingState | null =>
  v === "filed" || v === "ask" || v === "duplicate" || v === "undone" ? v : null;

export function filingOf(metadata: unknown): FilingRecord | null {
  const f = obj(obj(metadata).filing);
  const state = asFilingState(f.state);
  if (!state || typeof f.at !== "string") return null;
  const req = obj(f.request);
  const request =
    (req.action === "undo" || req.action === "place") && typeof req.at === "string"
      ? ({ action: req.action, at: req.at, ...(req.action === "place" && (req.target === "source" || req.target === "vault") ? { target: req.target } : {}) } as FilingRequest)
      : null;
  const prop = obj(f.proposal);
  const proposal =
    typeof prop.source === "string" && typeof prop.folder === "string" && typeof prop.confidence === "number"
      ? { source: prop.source, folder: prop.folder, confidence: prop.confidence }
      : null;
  return {
    state,
    from: text(f.from),
    to: text(f.to),
    at: f.at,
    by: f.by === "sync" || f.by === "cleanup" ? f.by : "dropzone",
    previous_stem: text(f.previous_stem),
    request,
    proposal,
  };
}

export function originalOf(metadata: unknown): OriginalRecord | null {
  const o = obj(obj(metadata).original);
  const ref = text(o.ref);
  if (!ref) return null;
  return {
    ref,
    hash: text(o.hash),
    size_bytes: typeof o.size_bytes === "number" ? o.size_bytes : null,
    mime_type: text(o.mime_type),
    confirmed_at: text(o.confirmed_at),
    placed_by: o.placed_by === "dropzone" || o.placed_by === "sync" || o.placed_by === "cleanup" ? o.placed_by : null,
  };
}

export function duplicatesOf(metadata: unknown): DuplicateCopy[] {
  const list = obj(metadata).duplicates;
  if (!Array.isArray(list)) return [];
  return list.flatMap((d) => {
    const r = obj(d);
    const ref = text(r.ref);
    if (!ref || typeof r.at !== "string") return [];
    const state = r.state === "delete_requested" || r.state === "deleted" ? r.state : "kept";
    return [{ ref, name: text(r.name) ?? ref.slice(ref.lastIndexOf("/") + 1), at: r.at, state }];
  });
}

/**
 * Decision for a dropped file once its entry is ready: file it now, or leave it lying and ask "Wohin?".
 * Same rule as the folder placement (gates.ts placementDecision): a manual placement or an organizer that
 * was at least as sure as `auto_place_threshold` files; below it Kortex asks.
 */
export function filingDecision(input: {
  confidence: number | null;
  review: boolean;
  isManualPlacement: boolean;
  threshold: number;
  /** The user answered "Wohin?" (or asked to file it here). */
  placeRequested?: boolean;
}): "file" | "ask" {
  if (input.isManualPlacement || input.placeRequested) return "file";
  if (input.review || input.threshold >= 1) return "ask";
  if (input.confidence != null && input.confidence < input.threshold) return "ask";
  return "file";
}

/** `![[name]]` line that embeds the original at the top of the entry (Obsidian-compatible). */
export const originalEmbed = (fileName: string): string => `![[${fileName}]]`;

const EMBED_LINE = /^!\[\[([^\]\n]+)\]\][ \t]*$/;

/**
 * Body with the embed of `fileName` as its first line. Replaces an embed of `previous` (rename) or an
 * existing embed of the same file; other content stays as it is. A fixed point: applying it twice is a no-op.
 */
export function withOriginalEmbed(md: string, fileName: string, previous?: string | null): string {
  const body = md.replace(/\r\n?/g, "\n");
  const lines = body.split("\n");
  const first = lines.findIndex((l) => l.trim() !== "");
  const m = first >= 0 ? EMBED_LINE.exec(lines[first]!.trim()) : null;
  if (m && (m[1] === fileName || (previous && m[1] === previous))) {
    lines[first] = originalEmbed(fileName);
    return lines.join("\n");
  }
  const rest = body.trim();
  return rest ? `${originalEmbed(fileName)}\n\n${rest}` : originalEmbed(fileName);
}

/** Removes the embed of `fileName` from the first line (undo of a filing). */
export function withoutOriginalEmbed(md: string, fileName: string): string {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const first = lines.findIndex((l) => l.trim() !== "");
  const m = first >= 0 ? EMBED_LINE.exec(lines[first]!.trim()) : null;
  if (!m || m[1] !== fileName) return md;
  lines.splice(first, 1);
  return lines.join("\n").trim();
}

/** Entries filed in the last `days` days, newest first ("Heute": zuletzt abgelegt). */
/**
 * Metadata with a user request for md-sync ("Rückgängig" or "Hier ablegen" after "Wohin?"). Null when the
 * request makes no sense for the entry's filing state (nothing to undo, nothing waiting).
 */
export function withFilingRequest(metadata: unknown, action: FilingRequest["action"], now: Date, target?: "vault" | "source"): Record<string, unknown> | null {
  const meta = obj(metadata);
  const filing = filingOf(meta);
  if (!filing) return null;
  if (action === "undo" && (filing.state !== "filed" || !filing.from)) return null;
  if (action === "place" && filing.state !== "ask" && filing.state !== "undone") return null;
  // Next to the related files only where the file memory proposed a folder.
  if (target === "source" && !filing.proposal) return null;
  const request = action === "place" && target ? { action, at: now.toISOString(), target } : { action, at: now.toISOString() };
  return { ...meta, filing: { ...obj(meta.filing), request } };
}

/** Metadata that asks md-sync to move one kept copy (`Doppelt/`) to the trash. Null when there is none. */
export function withDuplicateDeleteRequest(metadata: unknown, ref: string): Record<string, unknown> | null {
  const meta = obj(metadata);
  const list = duplicatesOf(meta);
  if (!list.some((d) => d.ref === ref && d.state === "kept")) return null;
  return { ...meta, duplicates: list.map((d) => (d.ref === ref ? { ...d, state: "delete_requested" } : d)) };
}

/** Kept copies waiting for the user's decision ("Heute": "Doppelt abgelegt", delete on click). */
export function keptDuplicates<T extends { metadata: unknown }>(items: readonly T[]): (T & { copy: DuplicateCopy })[] {
  return items
    .flatMap((i) => duplicatesOf(i.metadata).filter((d) => d.state === "kept").map((copy) => ({ ...i, copy })))
    .sort((a, b) => Date.parse(b.copy.at) - Date.parse(a.copy.at));
}

export function recentFilings<T extends { metadata: unknown }>(
  items: readonly T[],
  now: Date,
  days = 7,
): (T & { filing: FilingRecord })[] {
  const since = now.getTime() - days * 86_400_000;
  return items
    .flatMap((i) => {
      const filing = filingOf(i.metadata);
      return filing && Date.parse(filing.at) >= since ? [{ ...i, filing }] : [];
    })
    .sort((a, b) => Date.parse(b.filing.at) - Date.parse(a.filing.at));
}
