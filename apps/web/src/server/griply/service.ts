import { t } from "@/i18n";
import {
  cleanServerUrl,
  createdTaskId,
  griplyTaskInput,
  nextCursor,
  parseHierarchy,
  toolErrorText,
  toolJson,
  type GriplyOverview,
  type HandoverTask,
  type GriplyLiveTask,
  griplyIdOf,
  parseGriplyTasks,
} from "@/lib/griply";
import {
  callTool,
  connectionStatus,
  disconnect,
  finishConnect,
  startConnect,
  type ConnectionIo,
  type ConnectionSecrets,
  type ConnectionStatus,
  type RemoteMcpSpec,
} from "../connections/remote-mcp";

/*
 * The Griply connection (docs/griply.md). Kortex is an OAuth client of the user's Griply MCP server:
 * the user pastes the server address, signs in at Griply and chooses there what Kortex may do (read,
 * or read and change). The sign-in flow is the shared remote-MCP client (connections/remote-mcp.ts);
 * this file brings Griply's words and tools.
 */

export type { ConnectionRow, ConnectionStore, McpPort } from "../connections/remote-mcp";
export type GriplySecrets = ConnectionSecrets;
export type GriplyIo = ConnectionIo;
export type GriplyStatus = ConnectionStatus;

export const CALLBACK_PATH = "/api/connections/griply/callback";

export const GRIPLY_SPEC: RemoteMcpSpec = {
  callbackPath: CALLBACK_PATH,
  // What the user allowed, read off the tools the server offers this sign-in.
  accessOf: (names) => (names.includes("create_tasks") ? "write" : "read"),
  cleanUrl: cleanServerUrl,
  errorText: toolErrorText,
  messages: {
    badUrl: () => t("That is not a server address. Copy it in Griply under Settings > Integrations > MCP server (it starts with https://)."),
    noSignInPage: () => t("Griply did not answer with a sign-in page."),
    notCompleted: () => t("Griply did not complete the sign-in."),
    expiredStart: () => t("This sign-in is no longer valid. Start it again in the settings."),
    notConnected: () => t("Griply is not connected. Connect it under Settings > Connectors."),
    readOnly: () => t("Griply allows Kortex to read only. Connect again and choose “Read and change” there."),
    toolError: (error) => t("Griply answered with an error: {error}", { error }),
    signInExpired: () => t("The sign-in at Griply has expired. Connect again under Settings > Connectors."),
  },
  onChange: (userId) => {
    overviewCache.delete(userId);
    taskCache.delete(userId);
  },
};

export const griplyStatus = (io: GriplyIo, userId: string): Promise<GriplyStatus> => connectionStatus(io, userId);

/**
 * Step 1: remember the server address and get the address of Griply's sign-in page. `origin` is the
 * address of this Kortex (the sign-in comes back to `origin + CALLBACK_PATH`).
 */
export const startGriplyConnect = (io: GriplyIo, userId: string, input: string, origin: string) => startConnect(io, GRIPLY_SPEC, userId, input, origin);

/** Step 2: Griply sent the user back with a code. */
export const finishGriplyConnect = (io: GriplyIo, userId: string, code: string, state: string) => finishConnect(io, GRIPLY_SPEC, userId, code, state);

export const disconnectGriply = (io: GriplyIo, userId: string) => disconnect(io, GRIPLY_SPEC, userId);

const call = (io: GriplyIo, userId: string, name: string, args: Record<string, unknown>, need?: "write") => callTool(io, GRIPLY_SPEC, userId, name, args, need);

const OVERVIEW_TTL_MS = 5 * 60_000;
const MAX_PAGES = 6;
const overviewCache = new Map<string, { at: number; data: GriplyOverview }>();

/** Life areas with their open goals, projects and habits; cached per user for five minutes. */
export async function griplyOverview(io: GriplyIo, userId: string, fresh = false): Promise<GriplyOverview> {
  const hit = overviewCache.get(userId);
  if (!fresh && hit && io.now().getTime() - hit.at < OVERVIEW_TTL_MS) return hit.data;
  const pages: unknown[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = toolJson(await call(io, userId, "get_hierarchy", cursor ? { cursor } : {}));
    pages.push(page);
    cursor = nextCursor(page);
    if (!cursor) break;
  }
  const data = parseHierarchy(pages);
  overviewCache.set(userId, { at: io.now().getTime(), data });
  return data;
}

/** Creates the task in Griply and returns its id there. Sending the same task twice returns the first one. */
export async function handOverToGriply(io: GriplyIo, userId: string, task: HandoverTask, link?: { lifeAreaId?: string }): Promise<string> {
  const input = { ...griplyTaskInput(task), ...(link?.lifeAreaId ? { lifeAreaId: link.lifeAreaId } : {}) };
  const made = createdTaskId(await call(io, userId, "create_tasks", { tasks: [input] }, "write"));
  if ("error" in made) throw new Error(t("Griply did not create the task: {error}", { error: made.error.slice(0, 300) }));
  return made.id;
}

const TASK_BATCH = 25;
const MAX_TASKS = 200;
const taskCache = new Map<string, { at: number; data: Map<string, GriplyLiveTask> }>();

/**
 * The handed-over tasks as Griply has them now (title, done, date), keyed by "griply:<id>"; read
 * live with get_tasks in batches of 25 and cached per user for five minutes. A reference Griply no
 * longer knows is simply missing from the answer (the board then shows the stored title).
 */
export async function griplyTasks(io: GriplyIo, userId: string, refs: readonly string[], fresh = false): Promise<Map<string, GriplyLiveTask>> {
  const ids = [...new Set(refs.map(griplyIdOf).filter((x): x is string => !!x))].slice(0, MAX_TASKS);
  const hit = taskCache.get(userId);
  const wanted = ids.map((id) => `griply:${id}`);
  if (!fresh && hit && io.now().getTime() - hit.at < OVERVIEW_TTL_MS && wanted.every((r) => hit.data.has(r) || hit.data.has(`missing:${r}`))) {
    return new Map([...hit.data].filter(([k]) => !k.startsWith("missing:")));
  }
  const data = new Map<string, GriplyLiveTask>();
  for (let i = 0; i < ids.length; i += TASK_BATCH) {
    const batch = ids.slice(i, i + TASK_BATCH);
    for (const [ref, task] of parseGriplyTasks(await call(io, userId, "get_tasks", { taskIds: batch }))) data.set(ref, task);
  }
  // Remember what Griply did not know, so the next read within five minutes is not a call again.
  const cached = new Map(data);
  for (const r of wanted) if (!data.has(r)) cached.set(`missing:${r}`, { title: "", done: false, due: null });
  taskCache.set(userId, { at: io.now().getTime(), data: cached });
  return data;
}

/** Tests only. */
export function clearGriplyCache(): void {
  overviewCache.clear();
  taskCache.clear();
}
