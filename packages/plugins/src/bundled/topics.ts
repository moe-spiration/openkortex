import { t } from "@kortex/i18n";
import "../i18n";
import { definePlugin } from "../manifest";
import { readSections, sectionRanges, listPoint, toBullets, writeSection, type SectionDef, type SectionLocale } from "../sections";

/*
 * Topic pages (Lebende Themenseiten, plan 2026-11-25 section 5). The object type `concept` is shown as
 * "Topic" and gets the mechanics of the living dossier: four sections kept up to date by the agent and
 * "My notes", which only the user writes. New material is assigned by the item hook (server:
 * apps/web/src/server/plugins/topics.ts): a cheap filter on embedding proximity and tags runs inline,
 * the AI update runs as an agent job at most once per day and topic, within the plugin's budget share.
 * The user creates topics; the AI only proposes new ones. Which entries belong to a topic is kept in
 * the topic's metadata (`metadata.topic`), so "Doesn't belong" is remembered and sharpens the
 * assignment. Everything here is pure, covered by tests.
 */

/** The sections of a topic page, in document order. "My notes" belongs to the user. */
export const TOPIC_SECTIONS: readonly SectionDef[] = [
  { key: "state", headings: { en: "Current state", de: "Stand" }, owner: "plugin" },
  { key: "new", headings: { en: "New since last time", de: "Neu seit letztem Mal" }, owner: "plugin" },
  { key: "conflicts", headings: { en: "Contradictions", de: "Widersprüche" }, owner: "plugin" },
  { key: "questions", headings: { en: "Open questions", de: "Offene Fragen" }, owner: "plugin" },
  { key: "own", headings: { en: "My notes", de: "Eigene Notizen" }, owner: "user" },
];

/** The item type a topic page is (no type of its own). */
export const TOPIC_TYPE = "concept";
/** Entry types that never feed a topic: topics themselves and generated digests. */
export const TOPIC_SKIP_TYPES: readonly string[] = [TOPIC_TYPE, "digest"];

/** Similarity (cosine, 0..1) an entry needs to a topic before the exclusions raise the bar. */
export const TOPIC_MIN_SIMILARITY = 0.78;
/** At most this many topics get one new entry. */
export const TOPIC_MAX_PER_ITEM = 3;
const MAX_ITEMS = 500;
const MAX_PENDING = 100;

export interface TopicState {
  items: string[];
  pending: string[];
  excluded: string[];
  updated_on?: string;
  queued_on?: string;
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && UUID.test(x)))] : []);
const day = (v: unknown): string | undefined => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

/** The topic state of a concept's metadata (anything unreadable counts as empty). */
export function topicState(metadata: unknown): TopicState {
  const raw = rec(rec(metadata).topic);
  const s: TopicState = { items: ids(raw.items), pending: ids(raw.pending), excluded: ids(raw.excluded) };
  const u = day(raw.updated_on);
  const q = day(raw.queued_on);
  if (u) s.updated_on = u;
  if (q) s.queued_on = q;
  return s;
}

/** Metadata with the topic state written back (empty lists left out; every other key kept). */
export function withTopicState(metadata: unknown, s: TopicState): Record<string, unknown> {
  const topic: Record<string, unknown> = {};
  if (s.items.length) topic.items = s.items.slice(-MAX_ITEMS);
  if (s.pending.length) topic.pending = s.pending.slice(-MAX_PENDING);
  if (s.excluded.length) topic.excluded = s.excluded.slice(-MAX_ITEMS);
  if (s.updated_on) topic.updated_on = s.updated_on;
  if (s.queued_on) topic.queued_on = s.queued_on;
  const out = { ...rec(metadata) };
  if (Object.keys(topic).length) out.topic = topic;
  else delete out.topic;
  return out;
}

/** True when the entry is already linked, waiting or excluded. */
export const knownToTopic = (s: TopicState, itemId: string): boolean =>
  s.items.includes(itemId) || s.pending.includes(itemId) || s.excluded.includes(itemId);

/**
 * The similarity an entry needs for this topic: every "Doesn't belong" raises it a little (at most
 * +0.08), so a topic that collected wrong material gets stricter.
 */
export const topicThreshold = (s: TopicState): number => TOPIC_MIN_SIMILARITY + 0.01 * Math.min(s.excluded.length, 8);

const norm = (s: string) => s.trim().toLowerCase().replace(/^#/, "");
const tagUnder = (tag: string, root: string) => {
  const t = norm(tag);
  const r = norm(root);
  return !!r && (t === r || t.startsWith(`${r}/`));
};

export interface TopicCandidate {
  id: string;
  title: string;
  tags: readonly string[];
  metadata: unknown;
}
export interface TopicMatch {
  id: string;
  title: string;
  reason: "embedding" | "tag";
  score: number;
}

/**
 * The cheap filter: which topics a new entry belongs to. A topic matches by embedding proximity (at
 * or above its threshold) or by tags (an entry tag equal to or below a topic tag, or a tag segment
 * equal to the topic's title). After three exclusions a tag alone is not enough any more; the entry
 * also needs some proximity. Excluded, linked and waiting entries never match again.
 */
export function matchTopics(
  item: { id: string; title: string; tags: readonly string[]; type: string },
  topics: readonly TopicCandidate[],
  similarity: ReadonlyMap<string, number> = new Map(),
  max = TOPIC_MAX_PER_ITEM,
): TopicMatch[] {
  if (TOPIC_SKIP_TYPES.includes(item.type)) return [];
  const out: TopicMatch[] = [];
  for (const topic of topics) {
    if (topic.id === item.id) continue;
    const s = topicState(topic.metadata);
    if (knownToTopic(s, item.id)) continue;
    const sim = similarity.get(topic.id) ?? 0;
    if (sim >= topicThreshold(s)) {
      out.push({ id: topic.id, title: topic.title, reason: "embedding", score: sim });
      continue;
    }
    const title = norm(topic.title);
    const byTag =
      topic.tags.some((root) => item.tags.some((tag) => tagUnder(tag, root))) ||
      (!!title && item.tags.some((tag) => norm(tag).split("/").includes(title)));
    if (byTag && (s.excluded.length < 3 || sim >= TOPIC_MIN_SIMILARITY - 0.15)) out.push({ id: topic.id, title: topic.title, reason: "tag", score: Math.max(sim, 0.5) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}

/** State after a new entry was assigned (waits for the next update). */
export const withPending = (s: TopicState, itemId: string): TopicState =>
  knownToTopic(s, itemId) ? s : { ...s, pending: [...s.pending, itemId].slice(-MAX_PENDING) };

/** True when the topic may be updated today: at most one update (and one queued job) per day. */
export const updateDue = (s: TopicState, today: string): boolean => s.pending.length > 0 && s.updated_on !== today && s.queued_on !== today;

/** State after the update: what was waiting is linked now. */
export const foldPending = (s: TopicState, today: string): TopicState => ({
  ...s,
  items: [...new Set([...s.items, ...s.pending.filter((id) => !s.excluded.includes(id))])].slice(-MAX_ITEMS),
  pending: [],
  updated_on: today,
});

/** "Doesn't belong": the entry leaves the topic and is never assigned again. */
export const excludeFromTopic = (s: TopicState, itemId: string): TopicState => ({
  ...s,
  items: s.items.filter((id) => id !== itemId),
  pending: s.pending.filter((id) => id !== itemId),
  excluded: s.excluded.includes(itemId) ? s.excluded : [...s.excluded, itemId].slice(-MAX_ITEMS),
});

const linkTarget = (title: string) => title.trim().toLowerCase();

/** Takes the lines of the agent's sections that link to `[[title]]` off the page; the user's notes stay. */
export function removeTopicLinks(md: string, title: string): string {
  const want = linkTarget(title);
  if (!want) return md;
  const lines = md.split("\n");
  const drop = new Set<number>();
  for (const r of sectionRanges(TOPIC_SECTIONS, lines)) {
    if (TOPIC_SECTIONS.find((d) => d.key === r.key)?.owner !== "plugin") continue;
    for (let i = r.start + 1; i < r.end; i++) {
      const point = listPoint(lines[i]!);
      if (point && [...point.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)].some((m) => linkTarget(m[1]!) === want)) drop.add(i);
    }
  }
  return drop.size ? lines.filter((_, i) => !drop.has(i)).join("\n") : md;
}

export interface TopicUpdate {
  state?: string;
  new_points?: readonly string[];
  contradictions?: readonly string[];
  questions?: readonly string[];
}

/** Writes the agent's update into the managed sections. "My notes" and every other part stay as they are. */
export function writeTopic(md: string, update: TopicUpdate, locale: SectionLocale): string {
  let next = md;
  if (update.state !== undefined) next = writeSection(TOPIC_SECTIONS, next, "state", update.state, locale);
  if (update.new_points !== undefined) next = writeSection(TOPIC_SECTIONS, next, "new", toBullets(update.new_points), locale);
  if (update.contradictions !== undefined) next = writeSection(TOPIC_SECTIONS, next, "conflicts", toBullets(update.contradictions), locale);
  if (update.questions !== undefined) next = writeSection(TOPIC_SECTIONS, next, "questions", toBullets(update.questions), locale);
  return next;
}

/** The sections of a topic page (bodies as Markdown, "" when missing). */
export const readTopic = (md: string) => readSections(TOPIC_SECTIONS, md);

/** The request of the daily update job. Prompt text, so both languages here. */
export function topicJobPrompt(topic: string, entries: readonly { title: string; type: string }[]): { en: string; de: string } {
  const list = entries.map((e) => `- [[${e.title}]] (${e.type})`).join("\n");
  return {
    en: `Bring the topic page “${topic}” up to date with these new entries:\n${list}`,
    de: `Bring die Themenseite „${topic}“ mit diesen neuen Einträgen auf Stand:\n${list}`,
  };
}

/**
 * Topic pages: a topic (type `concept`) collects new material on its own. Off: no hook, no skill, no
 * tool; the pages and their sections stay plain Markdown.
 */
export const topicsPlugin = definePlugin({
  id: "topics",
  kind: "feature",
  label: () => t("Topic pages"),
  help: () => t("Your topics collect new material on their own: current state, what is new, contradictions and open questions."),
  icon: "library",
  version: "1.0.0",
  edition: "oss",
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  spendsAi: true,
  contributes: {
    skills: [
      {
        id: "topic",
        command: "thema",
        icon: "o-concept",
        tint: "#A78BFA",
        label: () => t("Update topic"),
        help: () => t("Brings a topic page up to date with the newest material."),
        ask: () => t("Which topic should I bring up to date?"),
        instructions: {
          en: "Skill topic: bring a topic page (type concept) up to date. Read the topic with note_read, then read the new entries named in the request and search for anything else recent about the topic. Then call topic_update once: state = where the topic stands now in three to six sentences; new_points = one line per new entry, starting with its [[Title]] and saying what it adds; contradictions = where sources disagree, with [[links]] (empty list if none); questions = what is still open. Never use note_edit on a topic page, never touch the user's own notes and never create a topic yourself: if the material points to a new topic, name it in your answer as a proposal.",
          de: "Fähigkeit Thema pflegen: Bring eine Themenseite (Typ concept) auf Stand. Lies das Thema mit note_read, dann die im Auftrag genannten neuen Einträge, und suche weiteres Neues zum Thema. Rufe danach einmal topic_update auf: state = wo das Thema jetzt steht, in drei bis sechs Sätzen; new_points = eine Zeile je neuem Eintrag, beginnend mit seinem [[Titel]], und was er beiträgt; contradictions = wo Quellen sich widersprechen, mit [[Links]] (leere Liste, wenn keine); questions = was noch offen ist. Nutze bei einer Themenseite nie note_edit, fass die eigenen Notizen des Nutzers nie an und lege nie selbst ein Thema an: Deutet das Material auf ein neues Thema, nenne es in deiner Antwort als Vorschlag.",
        },
      },
    ],
    tools: [{ name: "topic_update", risk: "write" }],
    hooks: { onItemProcessed: {} },
    sections: TOPIC_SECTIONS,
  },
});
