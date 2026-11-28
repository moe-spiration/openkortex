---
title: Extend OpenKortex
description: The extension points that exist today, and where a plugin system is headed.
---

# Extend OpenKortex

OpenKortex has no plugin API yet, but it was built around a few clean seams. Each of them is one place in the
code where new behavior plugs in without touching the rest. This section shows how to use them today, and
what the planned plugin system will add.

## What you can extend today

| Seam | Where | What it gives you | Guide |
| --- | --- | --- | --- |
| **Ingestion adapters** | `packages/ai-core/src/adapters` | a new kind of source (a site, a file format, an import) | [Write an ingestion adapter](ingestion-adapter.md) |
| **Item types** | `packages/db/src/type-registry.ts` | a new kind of entry with its own folder, icon, fields and status | [Add an item type](item-type.md) |
| **Page extractors** | `apps/extension/src/lib/extract` | site-specific reading in the browser extension (covers, transcripts, media) | [apps/extension/README.md](repo:apps/extension/README.md) |
| **Agent skills** | `apps/web/src/lib/agent-skills.ts`, `apps/web/src/server/chat/agent.ts` | a ready-made job for the agent with its own instructions | the code comments |
| **Theme packs** | `packages/theme-packs` | covers and backgrounds | [packages/theme-packs/README.md](repo:packages/theme-packs/README.md) |
| **MCP** | `packages/mcp-server` | your own agents and tools working on the vault from outside | [Connect AI agents](../install/agents.md), [MCP tools](../reference/mcp-tools.md) |
| **The Markdown folder** | your vault | scripts, Obsidian plugins and other tools on plain files | [Vault format](../reference/vault-format.md) |
| **The ingest API** | `POST /api/ingest` | captures from anything that can send HTTP | [Ingest API](../reference/ingest-api.md) |

Adapters, types, extractors and skills are compiled into the apps. A contribution therefore goes through a
pull request (see [Contributing](../develop/contributing.md)); a fork can of course carry its own.

## Where it is headed

> **Planned:** A plugin system that bundles these seams behind one typed manifest: a plugin declares the
> types, adapters, agent skills, tools, hooks and settings it contributes, and can be switched on and off per
> account. The first stage keeps plugins as modules in the repository (no foreign code loaded at runtime); a
> later stage adds declarative plugins (skills, templates, standing orders, connectors to MCP servers) that
> can be installed without code. See [Plugin API (planned)](plugin-api.md).

Until that exists, building on the seams above is the supported way, and code written against them is meant
to move into plugins with little change.
