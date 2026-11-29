import { getLocale } from "@kortex/i18n";
import { TYPE_REGISTRY, validateTypeMetadata } from "@kortex/db";
import { DECISION_TYPE, decisionDefaults, decisionMarkdown, reminderAfterDone } from "@kortex/plugins";
import { z } from "zod";
import { localDay } from "@/lib/reminders";
import { getItem } from "../repo";
import { createNoteFor, type NoteCtx } from "../notes/service";

/*
 * Decision journal, server side (plugin "decisions", packages/plugins/src/bundled/decisions.ts).
 * One place creates a decision for the web (server action) and the phone (POST /api/mobile/notes with
 * `decision`): type `decision` in 10_Notes/Decisions, the frame in metadata, the follow-ups after 3
 * and 6 months as `review_dates` with the first one as the reminder, and the review section in the body.
 */

const item = z.string().trim().min(1).max(500);

export const DecisionInputSchema = z.object({
  /** Client-generated uuid (optimistic UI keeps its id). */
  id: z.uuid().optional(),
  title: z.string().trim().min(1).max(300),
  /** Free text above the review section: what the decision is about. */
  context: z.string().max(20_000).optional(),
  options: z.array(item).max(20).optional(),
  assumptions: z.array(item).max(20).optional(),
  expectation: z.string().trim().min(1).max(5_000).optional(),
  confidence: z.number().int().min(0).max(100).optional(),
  decided_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type DecisionInput = z.infer<typeof DecisionInputSchema>;

/** Creates a decision with its follow-ups. */
export async function createDecisionFor(ctx: NoteCtx, input: DecisionInput, now = new Date()): Promise<{ id: string; path: string }> {
  const { id, title, context, ...frame } = DecisionInputSchema.parse(input);
  const given = Object.fromEntries(Object.entries(frame).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length)));
  const { metadata, remind_at } = decisionDefaults(given, localDay(now.toISOString()));
  const valid = validateTypeMetadata(DECISION_TYPE, metadata);
  if (!valid.ok) throw new Error(valid.error);
  return createNoteFor(ctx, {
    ...(id ? { id } : {}),
    title,
    contentMd: decisionMarkdown(getLocale(), context),
    folderPath: TYPE_REGISTRY.decision.folder,
    type: "decision",
    metadata: valid.metadata,
    remindAt: remind_at,
  });
}

/**
 * The reminder to store when the user sets one to `requested`: a decision's done reminder (null)
 * moves on to its next review day; everything else is stored as asked.
 */
export async function reminderToStore(ctx: NoteCtx, id: string, requested: string | null, now = new Date()): Promise<string | null> {
  if (requested !== null) return requested;
  const cur = await getItem(ctx.client, ctx.userId, id, ["type", "metadata", "remind_at"] as const);
  if (!cur || cur.type !== DECISION_TYPE) return null;
  // Past today and past the reminder being done, so the same review never comes back.
  const today = localDay(now.toISOString());
  const current = cur.remind_at ? localDay(cur.remind_at) : today;
  return reminderAfterDone(cur.type, cur.metadata, current > today ? current : today);
}
