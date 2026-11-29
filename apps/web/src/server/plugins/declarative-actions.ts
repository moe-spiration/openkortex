"use server";

import type { DeclarativeStore } from "@kortex/plugins";
import { t } from "@/i18n";
import { runAction, type ActionResult } from "@/server/settings/run";
import { connectionIo } from "../connections/io";
import { installDeclarative, loadDeclarative, removeDeclarative, setDeclarativeEnabled } from "./declarative";

/* Server actions of Settings > Plugins for plugins without code (upload, switch, remove). */

const ID = /^[a-z][a-z0-9-]{1,23}$/;
const idOrFail = (id: unknown): string => {
  if (typeof id !== "string" || !ID.test(id)) throw new Error(t("Invalid request"));
  return id;
};

export async function getDeclarativePlugins(): Promise<ActionResult<DeclarativeStore>> {
  return runAction("declarative plugins", (ctx) => loadDeclarative(ctx.client, ctx.userId));
}

/** "Add plugin (file)": the JSON text of the file. */
export async function installDeclarativePlugin(text: string): Promise<ActionResult<DeclarativeStore>> {
  return runAction("declarative plugin install", (ctx) => installDeclarative(ctx, String(text ?? ""), new Date()));
}

export async function setDeclarativePluginEnabled(id: string, enabled: boolean): Promise<ActionResult<DeclarativeStore>> {
  return runAction("declarative plugin switch", (ctx) => setDeclarativeEnabled(ctx, idOrFail(id), enabled === true));
}

export async function removeDeclarativePlugin(id: string): Promise<ActionResult<DeclarativeStore>> {
  return runAction("declarative plugin remove", (ctx) => removeDeclarative(ctx, idOrFail(id), (provider) => connectionIo(provider).store.remove(ctx.userId)));
}
