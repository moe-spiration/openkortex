---
title: Plugin API
description: The planned plugin system: a typed manifest, what a plugin can contribute, switching on and off, and safety rules.
status: planned
---

# Plugin API

This page describes the direction of the plugin system. It is a design under discussion; nothing here is
built yet, and names will change.

## Goals

- Turn the seams that exist today (types, adapters, skills, MCP) into one way of adding a feature.
- Let every account switch features on and off, with their own settings.
- Keep OpenKortex safe on every platform: no foreign code loaded at runtime in the first stage.
- Keep the data portable: switching a plugin off never hides or locks your entries; they stay Markdown.

## A plugin is a module with a manifest

```ts
// sketch, not final
interface OpenKortexPlugin {
  id: string;                          // "topics", "file-memory"
  kind: "feature" | "connector";
  label: () => string;
  icon: string;
  version: string;
  platforms: PlatformMatrix;           // web, Windows, Android, iOS, extension
  settings?: ZodSchema;                // stored per account
  contributes: {
    types?: TypeRegistryEntry[];       // new item types
    adapters?: AdapterFactory[];       // new sources
    skills?: AgentSkill[];             // agent skills and slash commands
    tools?: AgentTool[];               // agent tools, each with a risk class
    hooks?: { onItemProcessed?; onSchedule? };  // run as background agent jobs
    sections?: PageSection[];          // sections on entry pages
    mcp?: { virtualItems?; organizeActions? }; // exposed to agents, without a seventh tool
    connection?: ConnectionSpec;       // an account at another service (OAuth, MCP, API)
  };
}
```

## What the core would provide

1. **A catalog** of all bundled plugins, from which the type registry, the adapter registry, the agent skills
   and the settings pages are derived.
2. **Per-account state**: on or off, plus the plugin's settings.
3. **Hooks**: after an entry is processed, active plugins get a call; anything that needs AI becomes an
   agent job. Standing orders could then also run on events ("after every meeting").
4. **Risk classes** for agent tools: `read`, `write`, `external`, `money`, `deadline`. The last three would
   always be proposals, even when the agent may act on its own.
5. **Sensitive areas**: folders and tags marked sensitive are never sent to a model and never feed summaries
   or briefings.
6. **Off means off**: a plugin that is off contributes no hooks, skills, sections or jobs; its types stay
   registered so its entries remain valid and readable.

## Stages

| Stage | What |
| --- | --- |
| 1 | bundled plugins from the repository, switched on and off per account; existing features move onto the API first to prove it |
| 2 | declarative plugins installable at runtime without code: skills and templates as Markdown, standing orders, connectors to remote MCP servers |

Loading arbitrary code in a sandbox is not planned.

## Get involved

If you want to build a plugin, open an issue and describe it. The concrete needs of real plugins shape this
API more than anything else.
