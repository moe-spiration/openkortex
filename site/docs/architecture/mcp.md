---
title: MCP server
description: How the headless MCP server is built: transports, authentication, the repository seam, enrichment and the agents guide.
---

# MCP server

`@kortex/mcp-server` exposes the vault to external AI agents over the
[Model Context Protocol](https://modelcontextprotocol.io). It needs no app in front of it. Full reference,
including every environment variable: [packages/mcp-server/README.md](repo:packages/mcp-server/README.md).

```text
agent ──stdio──────────────┐
agent ──HTTP + Bearer──────┤  tools (Zod) ──► BrainRepository ──► SupabaseBrainRepository ──► kortex.*
agent ──HTTP + OAuth 2.1───┘                                  └─► InMemoryBrainRepository (tests, dry runs)
```

## Exactly six tools

`brain_search`, `brain_get_item`, `brain_save_item`, `brain_organize`, `brain_log_agent_memory` and
`brain_manage_tasks`. The number is a deliberate rule: new abilities are added as **actions** of an existing
tool (for example `turn_into_object` is an action of `brain_organize`), as filters, or as virtual items such
as `agents.md`, never as a seventh tool. Arguments and results: [MCP tools](../reference/mcp-tools.md). What a
token may call: [MCP scopes](mcp-scopes.md).

## Transports

| Transport | Use | Auth |
| --- | --- | --- |
| **stdio** (default) | an agent on the same computer starts the process | none needed: whoever can start it already has the credentials |
| **HTTP** on `127.0.0.1:3333/mcp` | local clients that speak HTTP | static bearer token (`MCP_BEARER_TOKEN`, at least 16 characters, compared in constant time) |
| **Remote HTTP** | Claude (web, desktop, mobile) and other remote clients | OAuth 2.1 with protected-resource metadata, dynamic client registration, PKCE and rotating refresh tokens; users sign in with their account on the server's own page |

The HTTP transport is stateless: a fresh server per request, JSON responses, request bodies up to 4 MB.
`GET /healthz` answers without auth for uptime checks.

## Data access

Each request runs as one user. Remote OAuth requests carry that user's identity, and every query runs under
row level security, with no service role involved. The local modes are single-user (`KORTEX_USER_ID`) and
either mint a short-lived user JWT (preferred, RLS applies) or use the service-role key (RLS bypassed; the
repository filters by `user_id` explicitly).

## AI in the server

- **Search** embeds the query with the user's pinned embedding model and runs the hybrid search; without an
  embedder it uses full text and says so in the result (`mode: "fulltext"`).
- **Organizer** (optional, `KORTEX_MCP_ORGANIZE=1`): after a save, the same ai-core pipeline as the web
  ingest runs on the item. Otherwise the web server's background sweep enriches agent saves a little later.
  The agent's title, slug and Markdown are never changed.

Both use the same routing resolver as the web app and respect the same gates (source switches, daily budget,
auto-place threshold).

## The agents guide

`src/agents-guide.ts` builds one guide from the database constants: vault folders and what goes where, item
types, domain objects with their fields, the frontmatter of a file, every tool with an example call, and the
user's live folder index. Tests compare its tool list with the registered tools, so it cannot drift. It is
served as the resource `kortex://agents.md`, as `brain_get_item { "id": "agents.md" }`, written into the
vault by the Markdown sync, and kept as `agents.md` at the repository root for code agents.

## Errors

Invalid input and "not found" come back as MCP tool errors (`isError: true`) with a message the agent can
act on. All results are JSON text.
