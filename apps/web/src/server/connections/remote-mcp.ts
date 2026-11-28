import { randomBytes } from "node:crypto";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { PRODUCT_NAME } from "@/i18n";

/*
 * The external MCP client (plan 2026-11-25, sections 2 and 7: "Kortex als Client"). Kortex is an OAuth
 * client of a remote MCP server the user signs in to (streamable HTTP, OAuth 2.1 with discovery,
 * dynamic client registration and PKCE through the MCP SDK). Shared by every connector that is a remote
 * MCP server: Griply (server/griply) and, in the private edition, the finance tool. Tokens stay on the
 * server in kortex.external_connections.secrets (service role); the table and the MCP calls are behind
 * two seams (`ConnectionStore`, `McpPort`), so tests run without network.
 *
 * What a connector differs in (its words, its callback, how it reads the access level) comes in as
 * `RemoteMcpSpec`; the flow is the same for all.
 */

export interface ConnectionSecrets {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  verifier?: string;
  state?: string;
  redirect?: string;
}

export interface ConnectionRow {
  server_url: string;
  status: "pending" | "connected";
  access: "read" | "write" | null;
  secrets: ConnectionSecrets;
  connected_at: string | null;
}

export interface ConnectionStore {
  read(userId: string): Promise<ConnectionRow | null>;
  save(userId: string, row: ConnectionRow): Promise<void>;
  remove(userId: string): Promise<void>;
}

/** The MCP side: sign-in steps and tool calls. The real one wraps the MCP SDK (connections/sdk.ts). */
export interface McpPort {
  auth(provider: OAuthClientProvider, options: { serverUrl: string; authorizationCode?: string }): Promise<"AUTHORIZED" | "REDIRECT">;
  tools(serverUrl: string, provider: OAuthClientProvider): Promise<string[]>;
  call(serverUrl: string, provider: OAuthClientProvider, name: string, args: Record<string, unknown>): Promise<unknown>;
}

export interface ConnectionIo {
  store: ConnectionStore;
  mcp: McpPort;
  now(): Date;
}

export interface ConnectionStatus {
  state: "off" | "pending" | "connected";
  serverUrl: string | null;
  access: "read" | "write" | null;
  connectedAt: string | null;
}

/** What one connector brings to the shared flow. Messages are functions, so they are read in the language of the request. */
export interface RemoteMcpSpec {
  /** Where the tool sends the browser back (`/api/connections/<provider>/callback`). */
  callbackPath: string;
  /** The access level, read off the tools the server offers this sign-in. */
  accessOf(tools: string[]): "read" | "write";
  /** The cleaned server address, or null when the input is no valid address. */
  cleanUrl(input: string): string | null;
  /** Reads a tool result: the error text of a failed call, else null. */
  errorText(result: unknown): string | null | undefined;
  messages: {
    badUrl(): string;
    noSignInPage(): string;
    notCompleted(): string;
    expiredStart(): string;
    notConnected(): string;
    readOnly(): string;
    toolError(error: string): string;
    signInExpired(): string;
  };
  /** Called whenever the connection changes (to drop caches). */
  onChange?(userId: string): void;
}

/** OAuth client state of one user, kept in the connection row. */
export class RowProvider implements OAuthClientProvider {
  authorizationUrl: URL | undefined;
  constructor(
    private readonly io: ConnectionIo,
    private readonly userId: string,
    readonly row: ConnectionRow,
  ) {}
  private persist() {
    return this.io.store.save(this.userId, this.row);
  }
  get redirectUrl() {
    return this.row.secrets.redirect;
  }
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: PRODUCT_NAME,
      redirect_uris: this.row.secrets.redirect ? [this.row.secrets.redirect] : [],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  state() {
    return this.row.secrets.state ?? "";
  }
  clientInformation() {
    return this.row.secrets.client;
  }
  async saveClientInformation(client: OAuthClientInformationMixed) {
    this.row.secrets.client = client;
    await this.persist();
  }
  tokens() {
    return this.row.secrets.tokens;
  }
  async saveTokens(tokens: OAuthTokens) {
    this.row.secrets.tokens = tokens;
    await this.persist();
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  async saveCodeVerifier(verifier: string) {
    this.row.secrets.verifier = verifier;
    await this.persist();
  }
  codeVerifier() {
    return this.row.secrets.verifier ?? "";
  }
  async invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery") {
    if (scope === "all" || scope === "client") delete this.row.secrets.client;
    if (scope === "all" || scope === "tokens") delete this.row.secrets.tokens;
    if (scope === "all" || scope === "verifier") delete this.row.secrets.verifier;
    await this.persist();
  }
}

export const statusOf = (row: ConnectionRow | null): ConnectionStatus =>
  row
    ? { state: row.status, serverUrl: row.server_url, access: row.access, connectedAt: row.connected_at }
    : { state: "off", serverUrl: null, access: null, connectedAt: null };

export async function connectionStatus(io: ConnectionIo, userId: string): Promise<ConnectionStatus> {
  return statusOf(await io.store.read(userId));
}

async function markConnected(io: ConnectionIo, spec: RemoteMcpSpec, userId: string, provider: RowProvider): Promise<ConnectionStatus> {
  const row = provider.row;
  row.access = await io.mcp
    .tools(row.server_url, provider)
    .then((names) => spec.accessOf(names))
    .catch(() => "read" as const);
  row.status = "connected";
  row.connected_at = io.now().toISOString();
  delete row.secrets.verifier;
  delete row.secrets.state;
  await io.store.save(userId, row);
  spec.onChange?.(userId);
  return statusOf(row);
}

/**
 * Step 1: remember the server address and get the address of the tool's sign-in page. `origin` is the
 * address of this Kortex (the sign-in comes back to `origin + spec.callbackPath`).
 */
export async function startConnect(io: ConnectionIo, spec: RemoteMcpSpec, userId: string, input: string, origin: string): Promise<{ url: string | null; status: ConnectionStatus }> {
  const serverUrl = spec.cleanUrl(input);
  if (!serverUrl) throw new Error(spec.messages.badUrl());
  const redirect = `${origin.replace(/\/+$/, "")}${spec.callbackPath}`;
  const old = await io.store.read(userId);
  // The same server and the same way back: keep the registration, so the tool lists Kortex only once.
  const client = old && old.server_url === serverUrl && old.secrets.redirect === redirect ? old.secrets.client : undefined;
  const row: ConnectionRow = {
    server_url: serverUrl,
    status: "pending",
    access: null,
    connected_at: null,
    secrets: { redirect, state: randomBytes(24).toString("base64url"), ...(client ? { client } : {}) },
  };
  await io.store.save(userId, row);
  spec.onChange?.(userId);
  const provider = new RowProvider(io, userId, row);
  const result = await io.mcp.auth(provider, { serverUrl });
  if (result === "AUTHORIZED") return { url: null, status: await markConnected(io, spec, userId, provider) };
  if (!provider.authorizationUrl) throw new Error(spec.messages.noSignInPage());
  return { url: provider.authorizationUrl.toString(), status: statusOf(row) };
}

/** Step 2: the tool sent the user back with a code. */
export async function finishConnect(io: ConnectionIo, spec: RemoteMcpSpec, userId: string, code: string, state: string): Promise<ConnectionStatus> {
  const row = await io.store.read(userId);
  if (!row || row.status !== "pending" || !row.secrets.state || row.secrets.state !== state || !code) {
    throw new Error(spec.messages.expiredStart());
  }
  const provider = new RowProvider(io, userId, row);
  const result = await io.mcp.auth(provider, { serverUrl: row.server_url, authorizationCode: code });
  if (result !== "AUTHORIZED") throw new Error(spec.messages.notCompleted());
  return markConnected(io, spec, userId, provider);
}

export async function disconnect(io: ConnectionIo, spec: RemoteMcpSpec, userId: string): Promise<ConnectionStatus> {
  await io.store.remove(userId);
  spec.onChange?.(userId);
  return statusOf(null);
}

const isUnauthorized = (err: unknown) => err instanceof Error && (err.name === "UnauthorizedError" || /unauthorized|invalid_grant|invalid_token/i.test(err.message));

/** The tool names the server offers the connected user (to call only what exists). */
export async function listTools(io: ConnectionIo, spec: RemoteMcpSpec, userId: string): Promise<string[]> {
  const row = await io.store.read(userId);
  if (!row || row.status !== "connected") throw new Error(spec.messages.notConnected());
  return io.mcp.tools(row.server_url, new RowProvider(io, userId, row));
}

/** One tool call as the connected user. A sign-in that no longer works sets the connection back to "sign in again". */
export async function callTool(io: ConnectionIo, spec: RemoteMcpSpec, userId: string, name: string, args: Record<string, unknown>, need?: "write"): Promise<unknown> {
  const row = await io.store.read(userId);
  if (!row || row.status !== "connected") throw new Error(spec.messages.notConnected());
  if (need === "write" && row.access !== "write") throw new Error(spec.messages.readOnly());
  const provider = new RowProvider(io, userId, row);
  try {
    const result = await io.mcp.call(row.server_url, provider, name, args);
    const failed = spec.errorText(result);
    if (failed) throw new Error(spec.messages.toolError(failed.slice(0, 300)));
    return result;
  } catch (err) {
    if (!isUnauthorized(err)) throw err;
    row.status = "pending";
    delete row.secrets.tokens;
    await io.store.save(userId, row);
    spec.onChange?.(userId);
    throw new Error(spec.messages.signInExpired());
  }
}
