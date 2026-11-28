import { readTopic, topicState } from "./bundled/topics";
import {
  TWIN_PAGE_TITLES,
  TWIN_STATEMENT_PAGES,
  hintKindLabel,
  pageOwnNotes,
  pageStatements,
  readExclusions,
  type TwinHint,
  type TwinPageKey,
} from "./bundled/twin";

/*
 * Read-only views for outside agents (plan 2026-11-25, sections 6 and 7): virtual items an MCP client
 * reads with brain_get_item like agents.md, so the server keeps exactly six tools.
 *   today.md   what Home ("Today") shows: the stack (due tasks, reminders, inbox), recently filed, hints
 *   topics.md  every topic page with its state line
 *   twin.md    the digital twin in short (only with the twin plugin on and the token's `twin` scope)
 * Agent-facing like the agents guide, so the frame is English; the content is the user's. Pure.
 */

export const VIEW_IDS = ["today.md", "topics.md", "twin.md"] as const;
export type ViewId = (typeof VIEW_IDS)[number];
export const isViewId = (v: string): v is ViewId => (VIEW_IDS as readonly string[]).includes(v);

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}…`);
const link = (title: string) => `[[${oneLine(title).replace(/[[\]|#]/g, "")}]]`;

export interface TodayInput {
  /** YYYY-MM-DD of the user's day. */
  date: string;
  tasks: readonly { id: string; title: string; due: string | null }[];
  reminders: readonly { id: string; title: string; remind_at: string }[];
  inbox: readonly { id: string; title: string }[];
  filed: readonly { id: string; title: string; folder_path: string }[];
  hints: readonly TwinHint[];
}

/** today.md: the same parts as Home, as Markdown with ids, so an agent can open each entry. */
export function renderTodayMd(d: TodayInput): string {
  const out = [`# Today, ${d.date}`, "", "> What needs attention today, as on the Home page. Ids open with brain_get_item; tasks change with brain_manage_tasks.", ""];
  const due = d.tasks.filter((x) => x.due && x.due.slice(0, 10) <= d.date);
  out.push("## Stack", "");
  if (!due.length && !d.reminders.length && !d.inbox.length) out.push("Nothing is due today.", "");
  for (const x of due) out.push(`- Task: ${oneLine(x.title)} (${x.due!.slice(0, 10) < d.date ? `overdue since ${x.due!.slice(0, 10)}` : "due today"}; task id ${x.id})`);
  for (const r of d.reminders) out.push(`- Reminder: ${link(r.title)} (id ${r.id})`);
  for (const i of d.inbox) out.push(`- Inbox: ${link(i.title)} (id ${i.id})`);
  if (due.length || d.reminders.length || d.inbox.length) out.push("");
  out.push("## Recently filed", "");
  if (!d.filed.length) out.push("Nothing new since yesterday.", "");
  else out.push(...d.filed.map((f) => `- ${link(f.title)} in \`${f.folder_path}\` (id ${f.id})`), "");
  if (d.hints.length) {
    out.push("## Hints this week", "");
    for (const h of d.hints) out.push(`- **${hintKindLabel(h.kind, "en")}:** ${oneLine(h.text)}${h.sources.length ? ` (${h.sources.map((s) => link(s.title)).join(", ")})` : ""}`);
    out.push("");
  }
  return out.join("\n");
}

export interface TopicView {
  id: string;
  title: string;
  content_md: string;
  metadata: unknown;
  updated_at: string;
}

/** The first sentence of a topic's "Current state" (its state line), or null. */
export function topicStateLine(md: string): string | null {
  const body = readTopic(md).body.state ?? "";
  const text = oneLine(body.replace(/^[-*+]\s+/gm, "").replace(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g, "$1"));
  if (!text) return null;
  const first = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
  return clip(first, 220);
}

/** topics.md: every topic page with its state line, newest first. */
export function renderTopicsMd(topics: readonly TopicView[]): string {
  const out = ["# Topics", "", "> The user's topic pages (type concept) with where each stands. Read one in full with brain_get_item.", ""];
  if (!topics.length) return [...out, "No topics yet.", ""].join("\n");
  for (const tp of topics) {
    const s = topicState(tp.metadata);
    const line = topicStateLine(tp.content_md);
    const extra = [s.pending.length ? `${s.pending.length} new waiting` : null, s.updated_on ? `updated ${s.updated_on}` : null].filter(Boolean).join(", ");
    out.push(`- ${link(tp.title)} (id ${tp.id})${extra ? `, ${extra}` : ""}: ${line ?? "no state yet"}`);
  }
  out.push("");
  return out.join("\n");
}

export interface TwinPageView {
  id: string;
  key: TwinPageKey;
  content_md: string;
}

/** twin.md: the twin's statements per page, the user's own notes, this week's hints and how many exclusions apply. */
export function renderTwinMd(pages: readonly TwinPageView[], hints: readonly TwinHint[]): string {
  const out = [
    "# Digital twin",
    "",
    "> What Kortex has learned about the user, each statement with its sources and confidence. The user's own notes and exclusions win over the statements. Read-only: never write these pages.",
    "",
  ];
  for (const key of TWIN_STATEMENT_PAGES) {
    const page = pages.find((p) => p.key === key);
    out.push(`## ${TWIN_PAGE_TITLES[key].en}${page ? ` (id ${page.id})` : ""}`, "");
    const lines = page ? pageStatements(page.content_md) : [];
    out.push(...(lines.length ? lines.map((l) => `- ${l}`) : ["No statements yet."]), "");
    const own = page ? pageOwnNotes(page.content_md) : "";
    if (own) out.push("User's own notes:", "", own.replace(/^#{1,2}\s/gm, "### "), "");
  }
  if (hints.length) {
    out.push("## Hints this week", "");
    for (const h of hints) out.push(`- **${hintKindLabel(h.kind, "en")}:** ${oneLine(h.text)}${h.feedback ? ` (user: ${h.feedback.replace("_", " ")})` : ""}`);
    out.push("");
  }
  const ex = pages.find((p) => p.key === "exclusions");
  const n = ex ? readExclusions(ex.content_md) : { phrases: [], titles: [] };
  out.push(`_Exclusions set by the user: ${n.phrases.length + n.titles.length}._`, "");
  return out.join("\n");
}
