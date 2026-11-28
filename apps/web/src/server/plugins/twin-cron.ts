import { byLocale } from "@kortex/i18n";
import { budgetShare, TWIN_JOB, TWIN_PLUGIN, twinJobPrompt } from "@kortex/plugins";
import { t } from "@/i18n";
import { runWithLocale } from "@/i18n/server";
import { createJob, runJob } from "../agent/jobs";
import type { AuthContext } from "../auth";
import { claim, finish, localTime, weekKey } from "../cron/digest";
import type { ServerDeps } from "../deps";
import { inChunks } from "../id-chunks";
import { pluginBudgetExceeded } from "../limits/usage";
import { localeOfSettings } from "../locale";
import { getUserSettings } from "../repo";
import { loadPluginsStates, userPlugins } from "./state";
import { ensureTwinPages } from "./twin";

/*
 * Weekly update of the digital twin (plugin "twin", onSchedule job "twin_update"). Runs along with the
 * hourly digest cron (POST /api/cron/digest), so no extra scheduled task is needed. For every
 * allowlisted user with the twin switched on (it is opt-in) whose digest day has come (Monday when
 * none is set) and whose local hour reached KORTEX_DIGEST_HOUR, one run per ISO week is claimed in
 * kortex.cron_runs. The run is an agent job (skill "twin", autonomy "self": the pages change at once
 * and can be undone) within the plugin's share of the daily AI budget.
 */

export interface TwinCronRun {
  user_id: string;
  period: string;
  status: "started" | "skipped" | "error";
  job_id?: string;
  reason?: string;
}

export async function runTwinUpdates(deps: ServerDeps, opts: { limit?: number; force?: boolean } = {}): Promise<TwinCronRun[]> {
  const svc = deps.clients.service();
  const now = deps.now();
  const timeZone = deps.env.raw.KORTEX_TIMEZONE?.trim() || "Europe/Berlin";
  const configured = Number(deps.env.raw.KORTEX_DIGEST_HOUR?.trim() || 7);
  const hourFrom = Number.isInteger(configured) && configured >= 0 && configured <= 23 ? configured : 7;
  const local = localTime(now, timeZone);
  if (!opts.force && local.hour < hourFrom) return [];
  const period = weekKey(local.date);

  const { data: users, error } = await svc.from("allowed_users").select("user_id").order("user_id").limit(1000);
  if (error) throw new Error(`cron twin: load allowlist: ${error.message}`);
  const ids = (users ?? []).map((u) => u.user_id as string);
  if (!ids.length) return [];
  const states = await loadPluginsStates(svc, ids);
  const on = ids.filter((id) => userPlugins(states.get(id) ?? {}).enabled(TWIN_PLUGIN));
  if (!on.length) return [];
  const { data: settings, error: sErr } = await inChunks(on, (slice) => svc.from("user_settings").select("user_id,weekly_digest_day").in("user_id", slice));
  if (sErr) throw new Error(`cron twin: load settings: ${sErr.message}`);
  const dayOf = new Map((settings ?? []).map((s) => [s.user_id as string, s.weekly_digest_day as number | null]));
  const due = on.filter((id) => opts.force || (dayOf.get(id) ?? 1) === local.weekday);

  const runs: TwinCronRun[] = [];
  let started = 0;
  for (const userId of due) {
    if (started >= (opts.limit ?? 10)) break;
    if (!(await claim(svc, TWIN_JOB, userId, period, now, false))) continue;
    started++;
    try {
      const plugin = userPlugins(states.get(userId) ?? {}).get(TWIN_PLUGIN);
      if (await pluginBudgetExceeded(deps, userId, TWIN_PLUGIN, plugin ? budgetShare(plugin) : 1, { failClosed: true }).catch(() => true)) {
        await finish(svc, TWIN_JOB, userId, period, deps.now(), { status: "error", error: "budget_exceeded" });
        runs.push({ user_id: userId, period, status: "skipped", reason: "budget_exceeded" });
        continue;
      }
      const auth: AuthContext = { userId, mode: "api_token", client: svc };
      const userSettings = await getUserSettings(svc, userId);
      const jobId = await runWithLocale(localeOfSettings(userSettings), async () => {
        await ensureTwinPages(auth);
        const job = await createJob(auth, { prompt: byLocale(twinJobPrompt()), title: t("Digital twin"), skill: "twin", autonomy: "self", origin: "plugin", plugin_id: TWIN_PLUGIN });
        await runJob(deps, auth, job.id);
        return job.id;
      });
      await finish(svc, TWIN_JOB, userId, period, deps.now(), { status: "done", result: { job_id: jobId } });
      runs.push({ user_id: userId, period, status: "started", job_id: jobId });
    } catch (err) {
      deps.log.error(`cron twin ${userId}`, err);
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 2000);
      await finish(svc, TWIN_JOB, userId, period, deps.now(), { status: "error", error: message }).catch(() => {});
      runs.push({ user_id: userId, period, status: "error", reason: message });
    }
  }
  return runs;
}
