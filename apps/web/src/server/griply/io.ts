import { feature, t } from "@/i18n";
import type { KortexClient } from "@kortex/db";
import { getServerDeps } from "@/server/deps";
import { loadPluginsState, userPlugins } from "../plugins/state";
import { sdkMcpPort } from "../connections/sdk";
import type { GriplyIo } from "./service";
import { supabaseConnectionStore } from "../connections/store";

/** The real outside world of the Griply connection: the table (service role) and the MCP SDK. */
export function griplyIo(): GriplyIo {
  // The open-source edition has no Griply hand-over (product.json features.griply = false).
  if (!feature("griply")) throw new Error(t("Griply is not part of this edition"));
  const deps = getServerDeps();
  return { store: supabaseConnectionStore(() => deps.clients.service()), mcp: sdkMcpPort, now: () => new Date() };
}

/** True while the user has the Griply connector on (a plugin, packages/plugins; on by default). */
export async function griplyOn(c: { client: KortexClient; userId: string }): Promise<boolean> {
  if (!feature("griply")) return false;
  return userPlugins(await loadPluginsState(c.client, c.userId).catch(() => ({}))).enabled("griply");
}

/** Off means off: no hand-over and no live read while the connector is switched off. */
export async function assertGriplyOn(c: { client: KortexClient; userId: string }): Promise<void> {
  if (!(await griplyOn(c))) throw new Error(t("Griply is switched off (Settings, Connectors)."));
}
