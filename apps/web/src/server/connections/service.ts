import { t } from "@/i18n";
import type { KortexClient } from "@kortex/db";
import { catalog, declaredConnectionPlugin, declaredConnectors, isDeclaredProvider, splitRef, type ConnectionReference, type KortexPlugin, type RemoteConnectionDecl } from "@kortex/plugins";
import { loadDeclarative } from "../plugins/declarative";
import { cleanServerUrl, toolErrorText } from "@/lib/griply";
import {
  callTool,
  connectionStatus,
  disconnect,
  finishConnect,
  listTools,
  startConnect,
  type ConnectionIo,
  type ConnectionStatus,
  type RemoteMcpSpec,
} from "./remote-mcp";

/*
 * Connectors that are a remote MCP server declared in their manifest (`connection`, packages/plugins).
 * Which ones exist is the build's catalog; this file only knows the generic flow: sign in, read
 * references (contracts, amounts) and nothing else. Read only: no tool that changes something there is
 * ever called from here. Griply keeps its own service (server/griply) with the same shared client.
 */

export type ConnectionPlugin = KortexPlugin & { connection: RemoteConnectionDecl };
export { declaredConnectionPlugin };

/** The connector of this build for a provider id, or null. */
export function connectionPlugin(provider: string): ConnectionPlugin | null {
  const p = catalog().find((x) => x.connection?.provider === provider);
  return p ? (p as ConnectionPlugin) : null;
}

/** The connector for a provider id: one of this build, else an enabled declarative one of the user. */
export async function connectionPluginFor(client: KortexClient, userId: string, provider: string): Promise<ConnectionPlugin | null> {
  const bundled = connectionPlugin(provider);
  if (bundled) return bundled;
  if (!isDeclaredProvider(provider)) return null;
  const d = declaredConnectors(await loadDeclarative(client, userId)).find((x) => x.provider === provider);
  return d ? declaredConnectionPlugin(d) : null;
}

/** The fixed server address of a declarative connector (its manifest), or null for a bundled one. */
export async function declaredServerUrl(client: KortexClient, userId: string, provider: string): Promise<string | null> {
  if (!isDeclaredProvider(provider)) return null;
  return declaredConnectors(await loadDeclarative(client, userId)).find((x) => x.provider === provider)?.connector.url ?? null;
}

/** Every connector of this build that signs in over the generic flow. */
export const connectionPlugins = (): ConnectionPlugin[] => catalog().filter((p): p is ConnectionPlugin => !!p.connection);

const refCache = new Map<string, { at: number; tools: string[]; refs: Map<string, ConnectionReference> }>();
/** Per user and provider: references no search found, with the time of the last try. */
const missCache = new Map<string, Map<string, number>>();
/** Per user and provider: when the plain listing last ran. */
const listedAt = new Map<string, number>();
const TTL_MS = 5 * 60_000;
const key = (provider: string, userId: string) => `${provider}:${userId}`;

export function specFor(plugin: ConnectionPlugin): RemoteMcpSpec {
  const tool = plugin.label();
  const writeTools = plugin.connection.writeTools ?? [];
  return {
    callbackPath: `/api/connections/${plugin.connection.provider}/callback`,
    accessOf: (names) => (writeTools.some((w) => names.includes(w)) ? "write" : "read"),
    // Same SSRF guard as Griply: https only, no IP, no localhost/.local/.internal, no dotless host.
    cleanUrl: cleanServerUrl,
    errorText: toolErrorText,
    messages: {
      badUrl: () => t("That is not a server address (it starts with https://)."),
      noSignInPage: () => t("{tool} did not answer with a sign-in page.", { tool }),
      notCompleted: () => t("{tool} did not complete the sign-in.", { tool }),
      expiredStart: () => t("This sign-in is no longer valid. Start it again in the settings."),
      notConnected: () => t("{tool} is not connected. Connect it under Settings > Connectors.", { tool }),
      readOnly: () => t("{tool} allows Kortex to read only.", { tool }),
      toolError: (error) => t("{tool} answered with an error: {error}", { tool, error }),
      signInExpired: () => t("The sign-in at {tool} has expired. Connect again under Settings > Connectors.", { tool }),
    },
    onChange: (userId) => {
      const k = key(plugin.connection.provider, userId);
      refCache.delete(k);
      missCache.delete(k);
      listedAt.delete(k);
    },
  };
}

export const statusOfConnection = (io: ConnectionIo, userId: string): Promise<ConnectionStatus> => connectionStatus(io, userId);
export const startConnection = (io: ConnectionIo, plugin: ConnectionPlugin, userId: string, input: string, origin: string) => startConnect(io, specFor(plugin), userId, input, origin);
export const finishConnection = (io: ConnectionIo, plugin: ConnectionPlugin, userId: string, code: string, state: string) => finishConnect(io, specFor(plugin), userId, code, state);
export const removeConnection = (io: ConnectionIo, plugin: ConnectionPlugin, userId: string) => disconnect(io, specFor(plugin), userId);

/**
 * References matching a free text (empty: what the tool lists first). Every search tool of the manifest
 * that the server offers is called; the answers are merged. Every reference seen is kept for five
 * minutes, so stored references on a page resolve without a call each time.
 */
export async function searchReferences(io: ConnectionIo, plugin: ConnectionPlugin, userId: string, query: string): Promise<ConnectionReference[]> {
  const spec = specFor(plugin);
  const k = key(plugin.connection.provider, userId);
  const now = io.now().getTime();
  let entry = refCache.get(k);
  if (!entry || now - entry.at >= TTL_MS) {
    entry = { at: now, tools: await listTools(io, spec, userId), refs: new Map() };
    refCache.set(k, entry);
  }
  const q = query.trim().slice(0, 100);
  const out = new Map<string, ConnectionReference>();
  for (const s of plugin.connection.search) {
    if (!entry.tools.includes(s.tool)) continue;
    const result = await callTool(io, spec, userId, s.tool, s.args(q));
    for (const r of plugin.connection.parse(result, plugin.connection.provider)) {
      out.set(r.ref, r);
      entry.refs.set(r.ref, r);
    }
  }
  return [...out.values()];
}

/** At most this many searches by id per call for references the first listing did not contain. */
const LOOKUPS_PER_CALL = 5;

/**
 * Stored references as the tool has them now. A reference not seen in five minutes triggers one listing
 * (it shows only what the tool lists first, often 20 entries); one still missing is then searched by
 * its id, a few per call. A reference that no search found is not asked for again for five minutes,
 * so a page with a deleted contract does not call the tool on every view.
 */
export async function resolveReferences(io: ConnectionIo, plugin: ConnectionPlugin, userId: string, refs: readonly string[]): Promise<Record<string, ConnectionReference>> {
  const mine = [...new Set(refs.filter((r) => r.startsWith(`${plugin.connection.provider}:`)))].slice(0, 50);
  const k = key(plugin.connection.provider, userId);
  const now = () => io.now().getTime();
  const fresh = () => {
    const e = refCache.get(k);
    return e && now() - e.at < TTL_MS ? e : null;
  };
  const misses = missCache.get(k) ?? new Map<string, number>();
  missCache.set(k, misses);
  const unknown = () => mine.filter((r) => !fresh()?.refs.has(r) && !(now() - (misses.get(r) ?? -Infinity) < TTL_MS));
  const listed = listedAt.get(k);
  if (unknown().length && !(listed !== undefined && now() - listed < TTL_MS && fresh())) {
    await searchReferences(io, plugin, userId, "");
    listedAt.set(k, now());
  }
  for (const r of unknown().slice(0, LOOKUPS_PER_CALL)) {
    const id = splitRef(r)?.id;
    if (id) await searchReferences(io, plugin, userId, id);
    if (!fresh()?.refs.has(r)) misses.set(r, now());
  }
  if (misses.size > 500) misses.clear();
  const e = fresh();
  return Object.fromEntries(mine.flatMap((r) => (e?.refs.has(r) ? [[r, e.refs.get(r)!]] : [])));
}

/** Tests only. */
export function clearReferenceCache(): void {
  refCache.clear();
  missCache.clear();
  listedAt.clear();
}
