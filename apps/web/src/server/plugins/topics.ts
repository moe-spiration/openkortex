import { byLocale } from "@kortex/i18n";
import type { Json } from "@kortex/db";
import {
  TOPIC_MAX_PER_ITEM,
  TOPIC_MIN_SIMILARITY,
  TOPIC_SKIP_TYPES,
  TOPIC_TYPE,
  excludeFromTopic,
  matchTopics,
  removeTopicLinks,
  topicJobPrompt,
  topicState,
  updateDue,
  withPending,
  withTopicState,
  type TopicCandidate,
} from "@kortex/plugins";
import { t } from "@/i18n";
import { localDay } from "@/lib/reminders";
import type { AuthContext } from "../auth";
import { updateNoteFor, type NoteCtx } from "../notes/service";
import { getItem, updateItem } from "../repo";
import type { ItemHook } from "./hooks";

/**
 * "Doesn't belong" on an entry of a topic page: the entry leaves the topic for good (it is remembered
 * in `metadata.topic.excluded`, which also raises the bar for new assignments), and the lines of the
 * agent's sections that link to it go. The user's own notes stay as they are.
 */
export async function excludeFromTopicFor(ctx: NoteCtx, topicId: string, itemId: string): Promise<{ contentMd: string }> {
  const topic = await getItem(ctx.client, ctx.userId, topicId, ["id", "type", "content_md", "metadata"] as const);
  if (!topic || topic.type !== TOPIC_TYPE) throw new Error(t("Topic not found"));
  const entry = await getItem(ctx.client, ctx.userId, itemId, ["id", "title"] as const);
  const before = topic.content_md ?? "";
  const next = entry ? removeTopicLinks(before, entry.title) : before;
  await updateItem(ctx.client, ctx.userId, topicId, { metadata: withTopicState(topic.metadata, excludeFromTopic(topicState(topic.metadata), itemId)) as unknown as Json });
  if (next !== before) await updateNoteFor(ctx, topicId, { contentMd: next });
  return { contentMd: next };
}

/*
 * Topic pages, server side (plugin "topics", packages/plugins/src/bundled/topics.ts). The item hook
 * runs after a new entry was enriched (sensitive entries never get here, see hooks.ts):
 *   1. cheap filter inline: embedding proximity (RPC kortex.topic_similarity, migration
 *      20261128210000; without it tags only) and tags against the user's topics;
 *   2. the entry waits in the topic's metadata (`metadata.topic.pending`);
 *   3. at most once per day and topic, the AI update is queued as an agent job (skill "topic",
 *      autonomy "self": the sections change at once and can be undone) within the plugin's budget share.
 * Topics are only created by the user; this never creates one.
 */

/** How many topics are compared per entry (the newest first). */
const TOPIC_LIMIT = 200;

interface TopicRow {
  id: string;
  title: string;
  tags: string[] | null;
  metadata: Json | null;
}

/** Similarity of the entry to each topic; empty when the function is missing (older database) or fails. */
async function similarities(auth: AuthContext, itemId: string): Promise<Map<string, number>> {
  const { data, error } = await auth.client.rpc("topic_similarity" as never, {
    p_user_id: auth.userId,
    p_item_id: itemId,
    p_min_similarity: TOPIC_MIN_SIMILARITY - 0.15,
    p_limit: 10,
  } as never);
  if (error || !Array.isArray(data)) return new Map();
  return new Map((data as { topic_id: string; similarity: number }[]).map((r) => [r.topic_id, Number(r.similarity) || 0]));
}

async function loadTopics(auth: AuthContext): Promise<TopicRow[]> {
  const { data, error } = await auth.client
    .from("knowledge_items")
    .select("id,title,tags,metadata")
    .eq("user_id", auth.userId)
    .eq("type", TOPIC_TYPE)
    .neq("status", "archived")
    .order("updated_at", { ascending: false })
    .limit(TOPIC_LIMIT);
  return error ? [] : ((data ?? []) as TopicRow[]);
}

/** Titles and types of the waiting entries, for the job's request. */
async function entriesOf(auth: AuthContext, ids: readonly string[]): Promise<{ title: string; type: string }[]> {
  if (!ids.length) return [];
  const { data, error } = await auth.client.from("knowledge_items").select("id,title,type").eq("user_id", auth.userId).in("id", [...ids]).limit(30);
  return error ? [] : ((data ?? []) as { title: string; type: string }[]);
}

export const topicsHook: ItemHook = async ({ deps, auth, item, enqueue }) => {
  if (TOPIC_SKIP_TYPES.includes(item.type)) return;
  const topics = await loadTopics(auth);
  if (!topics.length) return;
  const candidates: TopicCandidate[] = topics.map((r) => ({ id: r.id, title: r.title, tags: r.tags ?? [], metadata: r.metadata }));
  const matches = matchTopics(item, candidates, await similarities(auth, item.id), TOPIC_MAX_PER_ITEM);
  if (!matches.length) return;
  const today = localDay(deps.now().toISOString());
  for (const m of matches) {
    const row = topics.find((r) => r.id === m.id)!;
    const waiting = withPending(topicState(row.metadata), item.id);
    const due = updateDue(waiting, today);
    const state = due ? { ...waiting, queued_on: today } : waiting;
    const { error } = await auth.client
      .from("knowledge_items")
      .update({ metadata: withTopicState(row.metadata, state) as unknown as Json })
      .eq("user_id", auth.userId)
      .eq("id", row.id);
    if (error) {
      deps.log.error(`topics: assign ${item.id} to ${row.id}`, error);
      continue;
    }
    if (!due) continue;
    const entries = await entriesOf(auth, state.pending);
    const job = await enqueue({ prompt: byLocale(topicJobPrompt(row.title, entries)).slice(0, 4000), title: row.title, skill: "topic", autonomy: "self" });
    // Budget share used up: the entries keep waiting; the next one (or tomorrow) queues the update again.
    if (!job) {
      await auth.client
        .from("knowledge_items")
        .update({ metadata: withTopicState(row.metadata, waiting) as unknown as Json })
        .eq("user_id", auth.userId)
        .eq("id", row.id);
    }
  }
};
