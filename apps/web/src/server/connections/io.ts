import { getServerDeps } from "@/server/deps";
import type { ConnectionIo } from "./remote-mcp";
import { sdkMcpPort } from "./sdk";
import { supabaseConnectionStore } from "./store";

/** The real outside world of one remote-MCP connector: its row in external_connections (service role) and the MCP SDK. */
export function connectionIo(provider: string): ConnectionIo {
  const deps = getServerDeps();
  return { store: supabaseConnectionStore(() => deps.clients.service(), provider), mcp: sdkMcpPort, now: () => new Date() };
}
