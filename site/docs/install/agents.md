---
title: Connect AI agents
description: Give Claude, Claude Code, Cursor and other MCP clients read and write access to your vault.
---

# Connect AI agents

The MCP server lets AI agents search, read and save in your vault with six tools (see
[MCP tools](../reference/mcp-tools.md)). Every agent works as your account and sees only your data.

## Claude (remote connector)

With an https address the MCP server runs at `https://<your address>/mcp`.

1. In Claude open Settings, Connectors, *Add custom connector*.
2. Enter `https://kortex.example.com/mcp`.
3. Sign in with your OpenKortex email and password on the page that opens.

The connector uses OAuth 2.1 (with dynamic client registration and PKCE). Only accounts on the access list
can sign in, and every request runs under your account's row level security. On the self-hosted stack only
the owner account may connect.

## Claude Code, Claude Desktop, Cursor (local)

For agents on the same computer the MCP server can run as a local process over **stdio**: the agent starts
it, there is no network and no token. It can also run as a local **HTTP** server on `127.0.0.1` with a bearer
token. Settings, MCP server in the web app shows the ready-made configuration to copy (for example the
`mcpServers` block for `claude_desktop_config.json`). The details, including all environment variables, are
in [packages/mcp-server/README.md](repo:packages/mcp-server/README.md).

## What agents should read first

Agents get a routing guide, `agents.md`: the vault folders and what goes where, the item types, the domain
objects with their fields, the frontmatter of a file, every tool with an example call, and your current
folder index. It is the MCP resource `kortex://agents.md` and also `brain_get_item` with id `agents.md`. The
Markdown sync writes the same guide into the root of your vault folder for agents that read files directly.

## Good habits for agents

- Search (`brain_search`) before answering from memory.
- Save durable results with `brain_save_item`; leave `folder_path` empty to let the organizer file it.
- Log a session's decisions and next steps with `brain_log_agent_memory`; it lands in `40_AI_Memories`.
- Use `brain_manage_tasks` for tasks instead of writing them into notes.
