import type { KortexClient } from "@kortex/db";
import { declaredConnectors, offeredTools, textOf, type DeclarativeStore, type DeclaredConnector, type DeclaredToolDef } from "@kortex/plugins";
import { t } from "@/i18n";
import { connectionIo } from "../connections/io";
import { callTool, type ConnectionIo } from "../connections/remote-mcp";
import { declaredConnectionPlugin, specFor } from "../connections/service";
import { loadDeclarative } from "./declarative";

/*
 * The tools of declarative connectors for the agent (packages/plugins/src/declarative.ts). A tool
 * declared "read" runs when the agent calls it; every other tool is "external": the agent can only
 * propose it, and it runs when the user confirms (server/chat/agent.ts, action "connector_call").
 * A connector marked read only (the default) offers its read tools only. The manifest decides which
 * tools exist; a tool the server offers but the manifest does not name is never called.
 */

type Ctx = { client: KortexClient; userId: string };

export interface OfferedTool {
  provider: string;
  connector: string;
  tool: DeclaredToolDef;
}

/** Every tool the agent may call or propose for this account (enabled plugins only). */
export const offeredDeclaredTools = (store: DeclarativeStore): OfferedTool[] =>
  declaredConnectors(store).flatMap((d) => offeredTools(d.connector).map((tool) => ({ provider: d.provider, connector: textOf(d.connector.label), tool })));

/** Text of an MCP tool result for the model (text parts, else JSON), cut to `max` characters. */
export function resultText(result: unknown, max = 8_000): string {
  const r = result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  const parts = Array.isArray(r.content) ? (r.content as Record<string, unknown>[]) : [];
  const text = parts
    .map((p) => (typeof p.text === "string" ? p.text : ""))
    .filter(Boolean)
    .join("\n");
  const out = text || JSON.stringify(r.structuredContent ?? result ?? null);
  return out.length > max ? `${out.slice(0, max)} …` : out;
}

function find(store: DeclarativeStore, provider: string, name: string): { d: DeclaredConnector; tool: DeclaredToolDef } | null {
  const d = declaredConnectors(store).find((x) => x.provider === provider);
  const tool = d ? offeredTools(d.connector).find((x) => x.name === name) : undefined;
  return d && tool ? { d, tool } : null;
}

/**
 * Calls one declared tool as the user. `mode` "read" only runs a tool declared read (the agent's own
 * call); "confirmed" also runs an external one (the user confirmed the proposal). The manifest is read
 * again here, so a plugin switched off meanwhile never runs.
 */
export async function callDeclaredTool(
  ctx: Ctx,
  provider: string,
  name: string,
  args: Record<string, unknown>,
  mode: "read" | "confirmed",
  io: ConnectionIo = connectionIo(provider),
  store?: DeclarativeStore,
): Promise<string> {
  const found = find(store ?? (await loadDeclarative(ctx.client, ctx.userId)), provider, name);
  if (!found) throw new Error(t("This tool is not offered (plugin off or tool not declared)."));
  if (mode === "read" && found.tool.risk !== "read") throw new Error(t("This tool changes something outside and needs the user's confirmation."));
  const spec = specFor(declaredConnectionPlugin(found.d));
  const result = await callTool(io, spec, ctx.userId, name, args);
  return resultText(result);
}
