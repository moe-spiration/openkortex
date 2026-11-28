---
title: Extend OpenKortex
description: The extension points of OpenKortex, from ingestion adapters and item types to bundled plugins.
---

# Extend OpenKortex

OpenKortex was built around a few clean seams. Each of them is one place in the code where new behavior plugs
in without touching the rest. The [plugin API](plugin-api.md) bundles them behind one typed manifest that every
account can switch on and off.

## What you can extend today

| Seam | Where | What it gives you | Guide |
| --- | --- | --- | --- |
| **Plugins** | `packages/plugins` | a feature or connector with its own switch, settings, hooks, skills, tools and managed sections | [Plugin API](plugin-api.md), [Write a bundled plugin](bundled-plugin.md) |
| **Declarative plugins** | a JSON file in `.kortex/plugins/` or an upload | agent skills, entry templates and connectors to MCP servers for one account, without code | [Write a declarative plugin](declarative-plugin.md) |
| **Ingestion adapters** | `packages/ai-core/src/adapters` | a new kind of source (a site, a file format, an import) | [Write an ingestion adapter](ingestion-adapter.md) |
| **Item types** | `packages/db/src/type-registry.ts` | a new kind of entry with its own folder, icon, fields and status | [Add an item type](item-type.md) |
| **Page extractors** | `apps/extension/src/lib/extract` | site-specific reading in the browser extension (covers, transcripts, media) | [apps/extension/README.md](repo:apps/extension/README.md) |
| **Agent skills** | `apps/web/src/lib/agent-skills.ts`, `apps/web/src/server/chat/agent.ts` | a ready-made job for the agent with its own instructions | the code comments |
| **Theme packs** | `packages/theme-packs` | covers and backgrounds | [packages/theme-packs/README.md](repo:packages/theme-packs/README.md) |
| **MCP** | `packages/mcp-server` | your own agents and tools working on the vault from outside | [Connect AI agents](../install/agents.md), [MCP tools](../reference/mcp-tools.md) |
| **The Markdown folder** | your vault | scripts, Obsidian plugins and other tools on plain files | [Vault format](../reference/vault-format.md) |
| **The ingest API** | `POST /api/ingest` | captures from anything that can send HTTP | [Ingest API](../reference/ingest-api.md) |

Plugins, adapters, types, extractors and skills are compiled into the apps. A contribution therefore goes through a
pull request (see [Contributing](../develop/contributing.md)); a fork can of course carry its own. Declarative
plugins are the exception: they are data, not code, and every account adds its own.

## Where it is headed

> **Planned:** Standing orders as part of a declarative plugin. Loading arbitrary code at runtime is not
> planned.
