"use server";

import type { TwinHint, TwinVote } from "@kortex/plugins";
import { t } from "@/i18n";
import { runAction, type ActionResult } from "@/server/settings/run";
import { detectConnected, loadPluginsState } from "./state";
import { rateTwinHint, twinHintsFor } from "./twin";

/**
 * The connectors whose connection changes a plugin default (Settings > Plugins shows the default
 * the server uses). Everything else the page resolves from the stored state and the manifests.
 */
export async function getPluginContext(): Promise<ActionResult<{ connected: string[] }>> {
  return runAction("plugin context", async (ctx) => {
    const state = await loadPluginsState(ctx.client, ctx.userId);
    return { connected: [...(await detectConnected(ctx, state, new Date()))] };
  });
}

/** Home ("Today"): this week's hints of the digital twin; `on` is false (and nothing loads) while it is off. */
export async function getTwinHints(): Promise<ActionResult<{ on: boolean; week: string; hints: TwinHint[] }>> {
  return runAction("twin hints", (ctx) => twinHintsFor(ctx));
}

/** "Helpful" / "not helpful" on a twin hint (null takes the vote back); the votes steer the next update. */
export async function rateTwinHintAction(week: string, hintId: string, vote: TwinVote | null): Promise<ActionResult<TwinHint[]>> {
  return runAction("rate twin hint", async (ctx) => {
    if (!/^\d{4}-W\d{2}$/.test(week) || hintId.length > 40 || (vote !== null && vote !== "helpful" && vote !== "not_helpful")) throw new Error(t("Invalid request"));
    return rateTwinHint(ctx, week, hintId, vote);
  });
}
