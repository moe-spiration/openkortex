---
title: MCP scopes
description: What a token may do over the MCP server - read, write, sections, receipts and twin - for OAuth sign-ins and personal tokens.
---

# MCP scopes

Every call to the [MCP server](mcp.md) runs with the scopes of its token. The server keeps its six tools for
every token; a call the token lacks the scope for answers with an error that names the missing scope.

| Scope | Allows |
| --- | --- |
| `read` | search and read entries, list tasks |
| `write` | save and change entries, organize, log agent memory, change tasks |
| `sections` | write the agent's own managed sections in daily notes and entries (and nothing else) |
| `receipts` | search, read and save only receipts and [cases](../user/cases.md) |
| `twin` | the profile pages about you in `40_AI_Memories/Twin/`; never part of any other scope |

## Per tool

| Tool | Needs |
| --- | --- |
| `brain_search` | `read`, or `receipts` (then only receipts and cases are searched, and only file-memory files evaluated as one) |
| `brain_get_item` | `read`, or `receipts` for a receipt or a case; anything else answers as not found |
| `brain_save_item` | `write`; a managed section also with `sections`; a receipt or a case also with `receipts` |
| `brain_organize` | `write` |
| `brain_log_agent_memory` | `write` |
| `brain_manage_tasks` | `list` needs `read`, every other action `write` |

Twin pages need `twin` on top, for reading and for writing. The [views](../reference/mcp-tools.md#views) of
`brain_get_item` need `read`; `twin.md` also needs `twin`, and `today.md` adds the twin's hints only with it.

The agents guide (`brain_get_item` with id `agents.md`, or the resource `kortex://agents.md`) is open to
every token, but only with `read` does it carry the live folder index of the vault, and the twin folders
appear in it only with `twin`. Any other token gets the guide without the index.

### Sections

`sections` alone (without `write`) writes only managed sections: a `## ` section that an agent or Kortex keeps
up to date, in a daily note or an entry the token can reach. It never writes a section that belongs to you
(owner `user` in a plugin, such as "My notes" or a decision's "Review", in English or German) and never a twin
page. With `write` any section may be written.

### Duplicates

Saving never creates a duplicate: the same URL, external id, content or object title is merged into the
existing entry. When that entry is outside the token's scopes (another type under `receipts`, a twin page
without `twin`), nothing is merged and the call answers only that such an entry already exists, without any
of its fields.

## OAuth sign-ins

A remote client (Claude and others) asks for scopes when it signs in; the consent page lists what each one
allows, and the twin needs its own tick. Clients that ask for the old scope `kortex` (or for none) get
`read`, `write`, `sections` and `receipts`: the access they had before, without the twin. The same holds for
an issued token whose scope claim names no content scope at all (for example only `offline_access`, or an
empty claim), so no older sign-in is locked out.

## Personal tokens

A personal token (`kx_...`, Settings > Apps, devices and tokens) reaches the MCP server only with MCP scopes,
stored as `mcp:read`, `mcp:write`, `mcp:sections`, `mcp:receipts` and `mcp:twin` next to its other scopes. They
are chosen when the token is created and can be changed later in the list. A token created with MCP scopes
does not also capture into the Inbox unless you tick that too. The server resolves the token through the
database function `kortex.mcp_token_auth`, which returns only the owner and the MCP scopes of an active token
(migration `20261128400200_mcp_scopes.sql`; only signed-in roles may call it, not `anon`). A valid answer is
cached for a minute, so a revoked token stops within a minute; an unknown token is remembered for five seconds. The static bearer token of local HTTP and the stdio
mode keep full access without the twin.
