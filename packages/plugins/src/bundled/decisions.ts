import { t } from "@kortex/i18n";
import "../i18n";
import { definePlugin } from "../manifest";
import type { SectionDef, SectionLocale } from "../sections";

/*
 * Decision journal (Entscheidungs-Journal, plan 2026-11-25 section 5). A decision is an entry of type
 * `decision` in 10_Notes/Decisions: options, assumptions, expectation, confidence (0-100), the day it
 * was made and the review days live in its metadata (frontmatter). Creating one sets the follow-ups
 * 3 and 6 months later with the existing reminder (`remind_at`): the first review day is the
 * reminder, and marking it done moves the reminder to the next one. The question "How did it turn
 * out?" stands in the section "Review", which only the user fills. Pure, covered by tests.
 */

export const DECISION_TYPE = "decision";

/** The review section; only the user writes it. */
export const DECISION_SECTIONS: readonly SectionDef[] = [{ key: "review", headings: { en: "Review", de: "Rückblick" }, owner: "user" }];

/** Months after the decision at which Kortex asks how it turned out. */
export const REVIEW_MONTHS: readonly number[] = [3, 6];

const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

/** `day` plus `n` calendar months; the 31st becomes the last day of a shorter month. */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

/** The reminder instant of a review day (08:00 in Central Europe, a fixed hour so every client agrees). */
export const reviewInstant = (day: string): string => new Date(`${day}T07:00:00Z`).toISOString();

/** The first review day after `today`, or null when all have passed. */
export function nextReview(metadata: unknown, today: string): string | null {
  const dates = (metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>).review_dates : null) as unknown;
  if (!Array.isArray(dates)) return null;
  return dates.filter(isDay).sort().find((d) => d > today) ?? null;
}

/**
 * What a new decision gets: `decided_at` (today unless given), the review days (3 and 6 months
 * later unless given) and the reminder for the first review that is still ahead.
 */
export function decisionDefaults(metadata: Record<string, unknown> | undefined, today: string): { metadata: Record<string, unknown>; remind_at: string | null } {
  const meta = { ...(metadata ?? {}) };
  const decided = isDay(meta.decided_at) ? meta.decided_at : today;
  meta.decided_at = decided;
  if (!Array.isArray(meta.review_dates) || !meta.review_dates.some(isDay)) meta.review_dates = REVIEW_MONTHS.map((n) => addMonths(decided, n));
  const first = nextReview(meta, today);
  return { metadata: meta, remind_at: first ? reviewInstant(first) : null };
}

/**
 * The reminder after the user marked the current one done: the first review day after `afterDay` (today,
 * or the day of the reminder that was done, whichever is later), or null when it was the last. Only for
 * decisions; any other type is simply cleared.
 */
export function reminderAfterDone(type: string, metadata: unknown, afterDay: string): string | null {
  if (type !== DECISION_TYPE) return null;
  const next = nextReview(metadata, afterDay);
  return next ? reviewInstant(next) : null;
}

/** The question of the follow-up. */
export const reviewQuestion = (): string => t("How did it turn out?");

/** Body of a new decision: the user's context and the review section with its question. */
export function decisionMarkdown(locale: SectionLocale, context = ""): string {
  const head = DECISION_SECTIONS[0]!.headings[locale];
  const question = locale === "de" ? "Wie ist es gekommen?" : "How did it turn out?";
  const text = context.trim();
  return `${text ? `${text}\n\n` : ""}## ${head}\n\n> ${question}\n`;
}

/**
 * Decision journal: the type `decision` with follow-ups after 3 and 6 months. Off: no slash command
 * on the web; the type, its follow-ups and existing decisions stay.
 */
export const decisionsPlugin = definePlugin({
  id: "decisions",
  kind: "feature",
  label: () => t("Decision journal"),
  help: () => t("Write down options, assumptions and how sure you are; after 3 and 6 months Kortex asks how it turned out."),
  icon: "scale",
  version: "1.0.0",
  edition: "oss",
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  contributes: {
    types: ["decision"],
    sections: DECISION_SECTIONS,
  },
});
