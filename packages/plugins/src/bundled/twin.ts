import { t } from "@kortex/i18n";
import "../i18n";
import { definePlugin } from "../manifest";
import { listPoints, readSections, sectionRanges, toBullets, writeSection, type SectionDef, type SectionLocale } from "../sections";

/*
 * Digital Twin (plan 2026-11-25, section 5 and decision 7). Five normal Markdown entries under
 * 40_AI_Memories/Twin: Profile, Topics, Ways of thinking, Evolution and Exclusions. Every statement the
 * twin writes carries its sources ([[links]] to entries) and a confidence. Everything stays the
 * user's: "My notes" and the exclusions are only written by the user, a statement line the user
 * changed is kept as it is, and one the user deleted never comes back. Once a week an agent job
 * (skill "twin") reads a compact picture of the vault and writes the pages and at most three hints
 * (cross connections, blind spots, goals vs. activity, lessons from the decision journal), each with
 * "helpful / not helpful". Everything here is pure, covered by tests; the server binds it in
 * apps/web/src/server/plugins/twin.ts.
 */

export const TWIN_PLUGIN = "twin";
export const TWIN_FOLDER = "40_AI_Memories/Twin";
export const TWIN_TAG = "ai/twin";
/** Cron job id (kortex.cron_runs.job) of the weekly update. */
export const TWIN_JOB = "twin_update";

/** True for the twin folder and anything below it. */
export const inTwinFolder = (folderPath: string | null | undefined): boolean => {
  const p = (folderPath ?? "").replace(/^\/+|\/+$/g, "");
  return p === TWIN_FOLDER || p.startsWith(`${TWIN_FOLDER}/`);
};

export const TWIN_PAGE_KEYS = ["profile", "topics", "thinking", "evolution", "exclusions"] as const;
export type TwinPageKey = (typeof TWIN_PAGE_KEYS)[number];
/** The pages the twin writes statements into (the exclusions page belongs to the user). */
export const TWIN_STATEMENT_PAGES = ["profile", "topics", "thinking", "evolution"] as const satisfies readonly TwinPageKey[];
export type TwinStatementPage = (typeof TWIN_STATEMENT_PAGES)[number];

export const TWIN_PAGE_TITLES: Record<TwinPageKey, { en: string; de: string }> = {
  profile: { en: "Profile", de: "Profil" },
  topics: { en: "Topics", de: "Themen" },
  thinking: { en: "Ways of thinking", de: "Denkweisen" },
  evolution: { en: "Evolution", de: "Entwicklung" },
  exclusions: { en: "Exclusions", de: "Ausschlüsse" },
};

/** What each page holds (prompt text for the agent, both languages here). */
export const TWIN_PAGE_PURPOSE: Record<TwinStatementPage, { en: string; de: string }> = {
  profile: { en: "who the user is: roles, values, what matters to them now", de: "wer der Nutzer ist: Rollen, Werte, was ihm gerade wichtig ist" },
  topics: { en: "the topics the user keeps coming back to and where each stands", de: "die Themen, zu denen der Nutzer immer wieder zurückkommt, und wo jedes steht" },
  thinking: { en: "how the user thinks and decides: patterns, preferences, recurring assumptions", de: "wie der Nutzer denkt und entscheidet: Muster, Vorlieben, wiederkehrende Annahmen" },
  evolution: { en: "what changed over the last weeks and months", de: "was sich in den letzten Wochen und Monaten verändert hat" },
};

export const TWIN_SECTIONS: readonly SectionDef[] = [
  { key: "statements", headings: { en: "What the twin sees", de: "Was der Twin sieht" }, owner: "plugin" },
  { key: "hints", headings: { en: "Hints this week", de: "Hinweise dieser Woche" }, owner: "plugin" },
  { key: "own", headings: { en: "My notes", de: "Eigene Notizen" }, owner: "user" },
];
export const TWIN_EXCLUSION_SECTIONS: readonly SectionDef[] = [{ key: "exclusions", headings: { en: "Do not use", de: "Nicht verwenden" }, owner: "user" }];

export const TWIN_CONFIDENCE = ["high", "medium", "low"] as const;
export type TwinConfidence = (typeof TWIN_CONFIDENCE)[number];
const CONF_LABEL: Record<SectionLocale, Record<TwinConfidence, string>> = {
  en: { high: "high", medium: "medium", low: "low" },
  de: { high: "hoch", medium: "mittel", low: "niedrig" },
};
const SRC_LABEL = { en: "Sources", de: "Quellen" } as const;
const CONF_WORD = { en: "Confidence", de: "Sicherheit" } as const;

export interface TwinSource {
  id: string;
  title: string;
}
export interface TwinStatement {
  text: string;
  sources: readonly TwinSource[];
  confidence: TwinConfidence;
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const strs = (v: unknown, max = 400): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && !!x))].slice(-max) : []);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const linkSafe = (title: string) => oneLine(title).replace(/[[\]|#]/g, "");

// --- statements --------------------------------------------------------------------------------------

/** One statement as a list line (without the "- "): "text (Sources: [[A]], [[B]] · Confidence: high)". */
export function renderStatement(s: TwinStatement, locale: SectionLocale): string {
  const links = s.sources.map((x) => `[[${linkSafe(x.title)}]]`).join(", ");
  return `${oneLine(s.text)} (${SRC_LABEL[locale]}: ${links} · ${CONF_WORD[locale]}: ${CONF_LABEL[locale][s.confidence]})`;
}

const STATEMENT = /^(.*?)\s*\((?:Sources|Quellen):\s*(.*?)\s*·\s*(?:Confidence|Sicherheit):\s*(high|medium|low|hoch|mittel|niedrig)\)\s*$/i;
const CONF_OF: Record<string, TwinConfidence> = { high: "high", hoch: "high", medium: "medium", mittel: "medium", low: "low", niedrig: "low" };

/** A statement line read back (titles only); null when it is not in the twin's format (a user's own line). */
export function parseStatement(line: string): { text: string; sources: string[]; confidence: TwinConfidence } | null {
  const m = STATEMENT.exec(line.trim());
  if (!m) return null;
  const sources = [...m[2]!.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)].map((x) => x[1]!.trim());
  return { text: m[1]!.trim(), sources, confidence: CONF_OF[m[3]!.toLowerCase()]! };
}

/** Comparable form of a text: lowercase, no links, no punctuation, single spaces. */
export const textKey = (s: string): string =>
  s
    .toLowerCase()
    .replace(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g, "$1")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/** Key of a statement's text (what "the user deleted it" is remembered by). */
const statementKey = (line: string): string => textKey(parseStatement(line)?.text ?? line);

/** What the twin remembers about one page (in the entry's metadata, `metadata.twin`). */
export interface TwinPageState {
  page: TwinPageKey;
  /** The lines the twin wrote last time (a line of the section that is not in here is the user's). */
  written: string[];
  /** Text keys of statements the user deleted: never written again. */
  rejected: string[];
  updated_on?: string;
}

const isPageKey = (v: unknown): v is TwinPageKey => typeof v === "string" && (TWIN_PAGE_KEYS as readonly string[]).includes(v);

/** The twin state of an entry, or null when the entry is not a twin page. */
export function twinPageState(metadata: unknown): TwinPageState | null {
  const raw = rec(rec(metadata).twin);
  if (!isPageKey(raw.page)) return null;
  const s: TwinPageState = { page: raw.page, written: strs(raw.written, 60), rejected: strs(raw.rejected, 400) };
  if (typeof raw.updated_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.updated_on)) s.updated_on = raw.updated_on;
  return s;
}

/** Metadata with the twin state written back (every other key kept). */
export const withTwinPageState = (metadata: unknown, s: TwinPageState): Record<string, unknown> => ({
  ...rec(metadata),
  twin: { page: s.page, written: s.written.slice(-60), rejected: s.rejected.slice(-400), ...(s.updated_on ? { updated_on: s.updated_on } : {}) },
});

// --- exclusions ----------------------------------------------------------------------------------

export interface TwinExclusions {
  /** Lowercase phrases: a statement or hint that contains one is left out. */
  phrases: string[];
  /** Lowercase entry titles ([[links]] on the exclusions page): never used as a source. */
  titles: string[];
}

/** The exclusions the user wrote (one phrase, topic or [[entry]] per line). */
export function readExclusions(md: string): TwinExclusions {
  const body = readSections(TWIN_EXCLUSION_SECTIONS, md).body.exclusions ?? "";
  const phrases: string[] = [];
  const titles: string[] = [];
  for (const p of listPoints(body)) {
    for (const m of p.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) titles.push(m[1]!.trim().toLowerCase());
    const rest = textKey(p.replace(/\[\[[^\]]*\]\]/g, " "));
    if (rest.length >= 3) phrases.push(rest);
  }
  return { phrases: [...new Set(phrases)], titles: [...new Set(titles)] };
}

/** True when an exclusion hits the text or one of the sources. */
export function isExcluded(text: string, sources: readonly { title: string }[], ex: TwinExclusions): boolean {
  const key = ` ${textKey(text)} `;
  if (ex.phrases.some((p) => key.includes(` ${p} `))) return true;
  return sources.some((s) => ex.titles.includes(s.title.trim().toLowerCase()) || ex.phrases.some((p) => ` ${textKey(s.title)} `.includes(` ${p} `)));
}

// --- writing a page -------------------------------------------------------------------------------

export interface PageMerge {
  md: string;
  state: TwinPageState;
  /** Statements written by the twin this time. */
  written: number;
  /** Lines the user changed or added that stayed. */
  kept: number;
}

/**
 * Writes new statements into a page's "What the twin sees". The user wins: a line in that section the
 * twin did not write (changed or added by the user) stays first and as it is; a statement the twin
 * wrote last time and the user deleted is remembered and never written again; exclusions are applied;
 * "My notes" and everything else in the entry stay untouched.
 */
export function mergeStatements(
  md: string,
  state: TwinPageState,
  incoming: readonly TwinStatement[],
  ex: TwinExclusions,
  locale: SectionLocale,
  today: string,
): PageMerge {
  const current = listPoints(readSections(TWIN_SECTIONS, md).body.statements ?? "");
  const lineKey = (l: string) => textKey(l);
  const written = new Set(state.written.map(lineKey));
  const user = current.filter((l) => !written.has(lineKey(l)));
  const present = new Set(current.map(lineKey));
  const rejected = new Set(state.rejected);
  // A line the twin wrote last time and that is gone now (deleted or changed by the user) is not written again.
  for (const l of state.written) if (!present.has(lineKey(l))) rejected.add(statementKey(l));
  const userKeys = new Set(user.map(statementKey));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of incoming) {
    const k = textKey(s.text);
    if (!k || !s.sources.length || rejected.has(k) || userKeys.has(k) || seen.has(k) || isExcluded(s.text, s.sources, ex)) continue;
    seen.add(k);
    out.push(renderStatement(s, locale));
  }
  const body = toBullets([...user, ...out]);
  const next = writeSection(TWIN_SECTIONS, md, "statements", body, locale);
  return {
    md: next,
    state: { page: state.page, written: out, rejected: [...rejected].filter(Boolean), updated_on: today },
    written: out.length,
    kept: user.length,
  };
}

/** The statement lines of a page ("" lines dropped), for the agent's context and twin.md. */
export const pageStatements = (md: string): string[] => listPoints(readSections(TWIN_SECTIONS, md).body.statements ?? "");
/** The user's own notes of a page. */
export const pageOwnNotes = (md: string): string => readSections(TWIN_SECTIONS, md).body.own ?? "";

/** Body of a new twin page. */
export function twinPageMarkdown(key: TwinPageKey, locale: SectionLocale): string {
  const title = TWIN_PAGE_TITLES[key][locale];
  const exTitle = TWIN_PAGE_TITLES.exclusions[locale];
  if (key === "exclusions") {
    const intro =
      locale === "de"
        ? "> Was hier steht, nutzt der Twin nicht mehr: ein Stichwort, ein Thema oder ein [[Eintrag]] pro Zeile. Das nächste Update hält sich daran."
        : "> The twin no longer uses what is listed here: one keyword, topic or [[entry]] per line. The next update respects it.";
    return `# ${title}\n\n${intro}\n\n## ${TWIN_EXCLUSION_SECTIONS[0]!.headings[locale]}\n\n`;
  }
  const others = TWIN_PAGE_KEYS.filter((k) => k !== key && k !== "exclusions").map((k) => `[[${TWIN_PAGE_TITLES[k][locale]}]]`).join(" · ");
  const intro =
    locale === "de"
      ? `> Gepflegt vom Digital Twin, einmal pro Woche. Jede Aussage nennt ihre Quellen und wie sicher sie ist. Was Du hier änderst oder löschst, gilt; was er nicht nutzen soll, steht in [[${exTitle}]]. Weitere Seiten: ${others}`
      : `> Kept by the digital twin, once a week. Every statement names its sources and how sure it is. What you change or delete here stands; what it should not use goes into [[${exTitle}]]. Other pages: ${others}`;
  return `# ${title}\n\n${intro}\n\n## ${TWIN_SECTIONS[0]!.headings[locale]}\n\n## ${TWIN_SECTIONS[2]!.headings[locale]}\n\n`;
}

// --- hints (decision 7) ----------------------------------------------------------------------------

/** ISO week of a day ("2026-11-28" → "2026-W48"): the key of a week's hints. */
export function isoWeekKey(day: string): string {
  const d = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  const wd = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - wd);
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export const TWIN_HINT_KINDS = ["connection", "blind_spot", "goal_gap", "decision_lesson"] as const;
export type TwinHintKind = (typeof TWIN_HINT_KINDS)[number];
/** Decision 7: at most three twin hints per week. */
export const TWIN_HINTS_PER_WEEK = 3;
export type TwinVote = "helpful" | "not_helpful";

export interface TwinHint {
  id: string;
  kind: TwinHintKind;
  text: string;
  sources: TwinSource[];
  feedback?: TwinVote;
}
/** One week of hints (kortex.user_insights kind "twin_hints", key = ISO week). */
export interface TwinHintsWeek {
  week: string;
  hints: TwinHint[];
  generated_at: string;
}
/** Votes per kind (kortex.user_insights kind "twin_feedback", key ""). */
export interface TwinFeedback {
  kinds: Partial<Record<TwinHintKind, { helpful: number; not_helpful: number }>>;
}

const isKind = (v: unknown): v is TwinHintKind => typeof v === "string" && (TWIN_HINT_KINDS as readonly string[]).includes(v);
const sourcesOf = (v: unknown): TwinSource[] =>
  (Array.isArray(v) ? v : [])
    .map(rec)
    .filter((s) => typeof s.id === "string" && typeof s.title === "string")
    .map((s) => ({ id: s.id as string, title: s.title as string }))
    .slice(0, 6);

export function parseHintsWeek(payload: unknown, week: string): TwinHintsWeek {
  const p = rec(payload);
  const hints = (Array.isArray(p.hints) ? p.hints : [])
    .map(rec)
    .filter((h) => typeof h.id === "string" && isKind(h.kind) && typeof h.text === "string" && h.text.trim())
    .map((h): TwinHint => ({
      id: h.id as string,
      kind: h.kind as TwinHintKind,
      text: (h.text as string).slice(0, 600),
      sources: sourcesOf(h.sources),
      ...(h.feedback === "helpful" || h.feedback === "not_helpful" ? { feedback: h.feedback } : {}),
    }))
    .slice(0, TWIN_HINTS_PER_WEEK);
  return { week, hints, generated_at: typeof p.generated_at === "string" ? p.generated_at : "" };
}

export function parseFeedback(payload: unknown): TwinFeedback {
  const kinds: TwinFeedback["kinds"] = {};
  for (const [k, v] of Object.entries(rec(rec(payload).kinds))) {
    if (!isKind(k)) continue;
    const r = rec(v);
    const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);
    kinds[k] = { helpful: n(r.helpful), not_helpful: n(r.not_helpful) };
  }
  return { kinds };
}

/**
 * Kinds the user keeps marking "not helpful": at least two such votes and more than "helpful" ones.
 * The next update writes no hints of these kinds.
 */
export const suppressedKinds = (fb: TwinFeedback): TwinHintKind[] =>
  TWIN_HINT_KINDS.filter((k) => {
    const v = fb.kinds[k];
    return !!v && v.not_helpful >= 2 && v.not_helpful > v.helpful;
  });

export interface HintRules {
  /** "Goals vs. activity" needs the goals connector. */
  goals: boolean;
  suppressed: readonly TwinHintKind[];
  exclusions: TwinExclusions;
}

/**
 * The week's hints after an update: what the week already has stays (with its votes), new ones are
 * added until three, never of a suppressed kind, never "goal_gap" without goals, never excluded,
 * never twice the same text, never without a source.
 */
export function mergeHints(week: TwinHintsWeek, incoming: readonly Omit<TwinHint, "id" | "feedback">[], rules: HintRules, now: string): TwinHintsWeek {
  const hints = [...week.hints];
  const seen = new Set(hints.map((h) => textKey(h.text)));
  for (const h of incoming) {
    if (hints.length >= TWIN_HINTS_PER_WEEK) break;
    const k = textKey(h.text);
    if (!k || seen.has(k) || !h.sources.length) continue;
    if (rules.suppressed.includes(h.kind) || (h.kind === "goal_gap" && !rules.goals)) continue;
    if (isExcluded(h.text, h.sources, rules.exclusions)) continue;
    seen.add(k);
    hints.push({ id: `${week.week}-${hints.length + 1}`, kind: h.kind, text: oneLine(h.text).slice(0, 600), sources: h.sources.slice(0, 6) });
  }
  return { week: week.week, hints, generated_at: hints.length !== week.hints.length ? now : week.generated_at || now };
}

/** A vote on one hint: the hint keeps it and the per-kind counts move (a changed vote moves back). */
export function voteHint(week: TwinHintsWeek, fb: TwinFeedback, hintId: string, vote: TwinVote | null): { week: TwinHintsWeek; feedback: TwinFeedback } | null {
  const hint = week.hints.find((h) => h.id === hintId);
  if (!hint) return null;
  const kinds = { ...fb.kinds };
  const c = { ...(kinds[hint.kind] ?? { helpful: 0, not_helpful: 0 }) };
  if (hint.feedback) c[hint.feedback] = Math.max(0, c[hint.feedback] - 1);
  if (vote) c[vote] += 1;
  kinds[hint.kind] = c;
  const hints = week.hints.map((h) => {
    if (h.id !== hintId) return h;
    const { feedback: _old, ...rest } = h;
    void _old;
    return vote ? { ...rest, feedback: vote } : rest;
  });
  return { week: { ...week, hints }, feedback: { kinds } };
}

const KIND_LABEL: Record<SectionLocale, Record<TwinHintKind, string>> = {
  en: { connection: "Connection", blind_spot: "Blind spot", goal_gap: "Goals and activity", decision_lesson: "Lesson from a decision" },
  de: { connection: "Querverbindung", blind_spot: "Blinder Fleck", goal_gap: "Ziele und Tun", decision_lesson: "Lehre aus einer Entscheidung" },
};
export const hintKindLabel = (kind: TwinHintKind, locale: SectionLocale): string => KIND_LABEL[locale][kind];

/** One hint as a line: "**Kind:** text ([[A]], [[B]])". */
export const hintLine = (h: TwinHint, locale: SectionLocale): string =>
  `**${hintKindLabel(h.kind, locale)}:** ${oneLine(h.text)}${h.sources.length ? ` (${h.sources.map((s) => `[[${linkSafe(s.title)}]]`).join(", ")})` : ""}`;

/** The profile page with the week's hints in "Hints this week" (the weekly collection, also on Android and in the vault). */
export const writeHintsSection = (md: string, week: TwinHintsWeek, locale: SectionLocale): string =>
  writeSection(TWIN_SECTIONS, md, "hints", toBullets(week.hints.map((h) => hintLine(h, locale))), locale);

/** True when the twin's own sections exist on the page (a page the user emptied is recreated, not overwritten). */
export const hasTwinSections = (md: string): boolean => sectionRanges(TWIN_SECTIONS, md.split("\n")).length > 0;

// --- the agent ------------------------------------------------------------------------------------

/** The request of the weekly update job. Prompt text, so both languages here. */
export const twinJobPrompt = (): { en: string; de: string } => ({
  en: "Bring my digital twin up to date (weekly update).",
  de: "Bring meinen Digital Twin auf Stand (wöchentliches Update).",
});

/**
 * Digital twin: pages under 40_AI_Memories/Twin about who the user is, what they work on and how they
 * think, every statement with sources and confidence, plus at most three hints a week. Opt-in (off by
 * default). While on, it replaces the Insights impulses. Off: no cron, no skill, no tools, no hints;
 * the pages stay plain Markdown.
 */
export const twinPlugin = definePlugin({
  id: TWIN_PLUGIN,
  kind: "feature",
  label: () => t("Digital twin"),
  help: () => t("Pages about you under 40_AI_Memories/Twin, each statement with sources and confidence, and at most three hints a week. Replaces the impulses."),
  icon: "user-round-search",
  version: "1.0.0",
  edition: "oss",
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  defaultEnabled: false,
  spendsAi: true,
  contributes: {
    skills: [
      {
        id: "twin",
        command: "twin",
        icon: "o-person",
        tint: "#F59E0B",
        label: () => t("Update twin"),
        help: () => t("Brings your digital twin up to date: profile, topics, ways of thinking, evolution and this week's hints."),
        prompt: () => t("Bring my digital twin up to date."),
        instructions: {
          en: "Skill twin: keep the user's digital twin (pages under 40_AI_Memories/Twin). First call twin_context once: it returns a compact picture of the vault (recent entries with ids, open tasks, topics, life areas, decisions with their reviews, goals if connected), the current statements of each page, the user's exclusions and the hint kinds the user does not want. Read a few entries with note_read or vault_search if you need more. Then call twin_update once: for each page (profile, topics, thinking, evolution) the complete list of statements you stand behind, each a short sentence about the user with 1 to 4 source ids from the context and a confidence (high only with several sources); keep statements the user changed; and up to three hints (kinds connection, blind_spot, goal_gap only when goals are given, decision_lesson), each concrete, with sources. Never state anything without a source, never use excluded topics or entries, never give scores, never edit the twin pages with note_edit and never touch the user's own notes.",
          de: "Fähigkeit Twin: Pflege den Digital Twin des Nutzers (Seiten unter 40_AI_Memories/Twin). Rufe zuerst einmal twin_context auf: Es liefert ein kompaktes Bild des Vaults (neue Einträge mit IDs, offene Aufgaben, Themen, Lebensbereiche, Entscheidungen mit ihren Rückblicken, Ziele falls verbunden), die aktuellen Aussagen jeder Seite, die Ausschlüsse des Nutzers und die Hinweis-Arten, die der Nutzer nicht will. Lies bei Bedarf einzelne Einträge mit note_read oder vault_search. Rufe dann einmal twin_update auf: je Seite (profile, topics, thinking, evolution) die vollständige Liste der Aussagen, hinter denen Du stehst, jede ein kurzer Satz über den Nutzer mit 1 bis 4 Quellen-IDs aus dem Kontext und einer Sicherheit (high nur mit mehreren Quellen); behalte Aussagen, die der Nutzer geändert hat; und bis zu drei Hinweise (Arten connection, blind_spot, goal_gap nur wenn Ziele gegeben sind, decision_lesson), jeder konkret und mit Quellen. Behaupte nie etwas ohne Quelle, nutze nie ausgeschlossene Themen oder Einträge, vergib nie Punkte, bearbeite die Twin-Seiten nie mit note_edit und fass die eigenen Notizen des Nutzers nie an.",
        },
      },
    ],
    tools: [
      { name: "twin_context", risk: "read" },
      { name: "twin_update", risk: "write" },
    ],
    hooks: { onSchedule: { cadence: "weekly", jobs: [TWIN_JOB] } },
    sections: [...TWIN_SECTIONS, ...TWIN_EXCLUSION_SECTIONS],
  },
});
