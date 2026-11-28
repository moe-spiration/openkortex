import { AsyncLocalStorage } from "node:async_hooks";
import { ApiError } from "../api-error";
import type { ServerDeps } from "../deps";
import {
  budgetDay,
  budgetMessage,
  loadBudgetStatus,
  usageRow,
  usdPerEurOf,
  usdToEur,
  type BudgetStatus,
  type UsageEntry,
} from "@kortex/ai-core";

export { budgetDay, budgetMessage, DEFAULT_DAILY_BUDGET_EUR, type BudgetStatus, type UsageEntry } from "@kortex/ai-core";

/*
 * AI usage per user and day (kortex.ai_usage) and the daily budget (user_settings.
 * daily_ai_budget_eur). Written and read with the service role: users cannot insert or change
 * usage rows themselves (RLS), so they cannot talk their spend down.
 */

/** Metering needs the service role; without it usage is not recorded (warned once). */
let warnedNoService = false;
function serviceOrNull(deps: Pick<ServerDeps, "clients" | "env" | "log">) {
  if (!deps.env.supabaseServiceRoleKey) {
    if (!warnedNoService) deps.log.error("limits: SUPABASE_SERVICE_ROLE_KEY fehlt, KI-Verbrauch wird nicht gemessen", null);
    warnedNoService = true;
    return null;
  }
  return deps.clients.service();
}

/** Stores one metered call. Never throws: a failed write is logged (the call already happened). */
export async function recordUsage(deps: Pick<ServerDeps, "clients" | "env" | "log" | "now">, e: UsageEntry): Promise<void> {
  const service = serviceOrNull(deps);
  if (!service) return;
  try {
    const { error } = await service.from("ai_usage").insert(usageRow(e, budgetDay(deps.env.raw, deps.now())));
    if (error) throw new Error(error.message);
  } catch (err) {
    deps.log.error("limits: recordUsage failed", err);
  }
}

/** Today's spend vs. the user's daily budget. */
export async function budgetStatus(deps: Pick<ServerDeps, "clients" | "env" | "log" | "now">, userId: string): Promise<BudgetStatus | null> {
  const service = serviceOrNull(deps);
  if (!service) return null;
  return loadBudgetStatus(service, userId, deps.env.raw, deps.now());
}

/** Throws `budget_exceeded` (402) when today's spend reached the budget. */
export async function checkBudget(deps: Pick<ServerDeps, "clients" | "env" | "log" | "now">, userId: string): Promise<BudgetStatus | null> {
  const s = await budgetStatus(deps, userId);
  if (s?.exceeded)
    throw new ApiError("budget_exceeded", budgetMessage(s), {
      details: { spent_eur: round2(s.spentEur), budget_eur: s.budgetEur, day: s.day },
    });
  return s;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// --- Request context: who pays for the AI calls made while handling this request ----------------

export interface UsageContext {
  userId: string;
  /**
   * The plugin the work belongs to (packages/plugins). Its calls are stored with the task
   * "<task>@<plugin>", so the plugin's share of the daily budget can be checked.
   */
  plugin?: string;
}

/** The task name stored in kortex.ai_usage for a call made inside `ctx`. */
export const usageTask = (task: string, ctx: UsageContext | undefined): string => (ctx?.plugin ? `${task}@${ctx.plugin}` : task);

/**
 * True when a plugin may not spend more today: the daily budget is used up (the hard limit), or the
 * plugin has used its share of it (`share` 0..1, from its settings). Unknown spend never blocks,
 * unless `failClosed` (a plugin that spends on its own schedule, like the digital twin): then a
 * budget that cannot be read (database error) counts as used up.
 */
export async function pluginBudgetExceeded(
  deps: Pick<ServerDeps, "clients" | "env" | "log" | "now">,
  userId: string,
  pluginId: string,
  share: number,
  opts: { failClosed?: boolean } = {},
): Promise<boolean> {
  // Without the service key nothing is metered at all (same for every plugin); a failed read is unknown.
  const service = serviceOrNull(deps);
  if (!service) return false;
  const unknown = opts.failClosed === true;
  const status = await budgetStatus(deps, userId).catch(() => null);
  if (!status) return unknown;
  if (status.exceeded) return true;
  if (share >= 1) return false;
  if (share <= 0) return true;
  const { data, error } = await service
    .from("ai_usage")
    .select("cost_usd")
    .eq("user_id", userId)
    .eq("day", status.day)
    .like("task", `%@${pluginId}`)
    .limit(20_000);
  if (error) return unknown;
  const spentUsd = (data ?? []).reduce((sum, r) => sum + (Number((r as { cost_usd: unknown }).cost_usd) || 0), 0);
  return usdToEur(spentUsd, usdPerEurOf(deps.env.raw)) >= status.budgetEur * share;
}

const storage = new AsyncLocalStorage<UsageContext>();

/** Runs `fn` with `ctx` as the payer of every metered AI call started inside it. */
export function withUsageContext<T>(ctx: UsageContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function currentUsageContext(): UsageContext | undefined {
  return storage.getStore();
}
