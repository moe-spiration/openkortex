"use server";

import { headers } from "next/headers";
import { t } from "@/i18n";
import type { ConnectionReference } from "@kortex/plugins";
import { splitRef } from "@kortex/plugins";
import { validateTypeMetadata, type Json } from "@kortex/db";
import { getItem, updateItem } from "@/server/repo";
import { runAction, type ActionResult } from "@/server/settings/run";
import { loadPluginsState, userPlugins } from "../plugins/state";
import { connectionIo } from "./io";
import type { ConnectionIo, ConnectionStatus } from "./remote-mcp";
import {
  connectionPluginFor,
  connectionPlugins,
  declaredServerUrl,
  removeConnection,
  resolveReferences,
  searchReferences,
  startConnection,
  statusOfConnection,
  type ConnectionPlugin,
} from "./service";

/* Server actions of the generic remote-MCP connectors (Settings > Connectors, references on entries). */

/** A connector of this build, or an enabled declarative one of the user. */
async function pluginOrFail(ctx: { client: Parameters<typeof loadPluginsState>[0]; userId: string }, provider: string): Promise<ConnectionPlugin> {
  const p = typeof provider === "string" ? await connectionPluginFor(ctx.client, ctx.userId, provider) : null;
  if (!p) throw new Error(t("This connector is not part of this edition"));
  return p;
}

async function origin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}

export async function getConnectionStatus(provider: string): Promise<ActionResult<ConnectionStatus>> {
  return runAction("connection status", async (ctx) => statusOfConnection(connectionIo((await pluginOrFail(ctx, provider)).connection.provider), ctx.userId));
}

export async function connectConnection(provider: string, serverUrl: string): Promise<ActionResult<{ url: string | null; status: ConnectionStatus }>> {
  return runAction("connection connect", async (ctx) => {
    const p = await pluginOrFail(ctx, provider);
    // A declarative connector signs in at the address of its manifest only.
    const url = (await declaredServerUrl(ctx.client, ctx.userId, p.connection.provider)) ?? String(serverUrl).slice(0, 500);
    return startConnection(connectionIo(p.connection.provider), p, ctx.userId, url, await origin());
  });
}

export async function disconnectConnection(provider: string): Promise<ActionResult<ConnectionStatus>> {
  return runAction("connection disconnect", async (ctx) => {
    const p = await pluginOrFail(ctx, provider);
    return removeConnection(connectionIo(p.connection.provider), p, ctx.userId);
  });
}

export interface ReferenceConnector {
  provider: string;
  label: string;
  state: ConnectionStatus["state"];
}

/** Connectors that can give references, with their state (switched off ones are left out). */
export async function getReferenceConnectors(): Promise<ActionResult<ReferenceConnector[]>> {
  return runAction("reference connectors", async ({ client, userId }) => {
    const plugins = userPlugins(await loadPluginsState(client, userId).catch(() => ({})));
    const out: ReferenceConnector[] = [];
    for (const p of connectionPlugins()) {
      if (!plugins.enabled(p.id)) continue;
      const status = await statusOfConnection(connectionIo(p.connection.provider), userId).catch(() => null);
      out.push({ provider: p.connection.provider, label: p.label(), state: status?.state ?? "off" });
    }
    return out;
  });
}

async function connected(client: Parameters<typeof loadPluginsState>[0], userId: string, provider: string): Promise<{ p: ConnectionPlugin; io: ConnectionIo } | null> {
  const p = await pluginOrFail({ client, userId }, provider);
  if (!userPlugins(await loadPluginsState(client, userId).catch(() => ({}))).enabled(p.id)) return null;
  const io = connectionIo(p.connection.provider);
  return (await statusOfConnection(io, userId)).state === "connected" ? { p, io } : null;
}

/** Search contracts and amounts in a connected tool (read only). */
export async function findReferences(provider: string, query: string): Promise<ActionResult<ConnectionReference[]>> {
  return runAction("references search", async ({ client, userId }) => {
    const c = await connected(client, userId, provider);
    return c ? searchReferences(c.io, c.p, userId, String(query ?? "")) : [];
  });
}

/** Live values of the references stored on an entry; a tool that is off or not connected gives none. */
export async function getReferences(provider: string, refs: string[]): Promise<ActionResult<Record<string, ConnectionReference>>> {
  return runAction("references read", async ({ client, userId }) => {
    const c = await connected(client, userId, provider);
    return c ? resolveReferences(c.io, c.p, userId, (Array.isArray(refs) ? refs : []).filter((r) => typeof r === "string")) : {};
  });
}

/** Types whose entries may point at contracts and amounts outside. */
const REFERENCE_TYPES = new Set(["case", "asset"]);

/**
 * Stores the references of a case or an asset (metadata.external_refs, only "<provider>:<kind>:<id>"
 * strings: no amount or name is copied). Every other metadata key stays.
 */
export async function setExternalRefs(itemId: string, refs: string[]): Promise<ActionResult<string[]>> {
  return runAction("references save", async ({ client, userId }) => {
    const cur = await getItem(client, userId, itemId, ["type", "metadata"] as const);
    if (!cur || !REFERENCE_TYPES.has(cur.type)) throw new Error(t("Entry not found"));
    const clean = [...new Set((Array.isArray(refs) ? refs : []).filter((r): r is string => typeof r === "string" && !!splitRef(r)))].slice(0, 20);
    const meta = { ...((cur.metadata && typeof cur.metadata === "object" && !Array.isArray(cur.metadata) ? cur.metadata : {}) as Record<string, unknown>) };
    if (clean.length) meta.external_refs = clean;
    else delete meta.external_refs;
    const checked = validateTypeMetadata(cur.type, { external_refs: clean });
    if (!checked.ok) throw new Error(checked.error);
    await updateItem(client, userId, itemId, { metadata: meta as Json });
    return clean;
  });
}
