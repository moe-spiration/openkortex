---
title: Plugin API
description: Bundled plugins with a typed manifest: what a plugin contributes, how it is switched on and off per account, and the safety rules every plugin runs under.
---

# Plugin API

A plugin is a module in the repository with a typed manifest. It bundles the seams OpenKortex already has
(item types, ingestion adapters, agent skills, agent tools, scheduled work) and adds hooks, managed Markdown
sections and a share of the AI budget. Every account switches each plugin on or off and changes its settings
in **Settings > Plugins** (features) or **Settings > Connectors** (connections to other services).

No code is loaded at runtime: plugins are compiled into the apps like the rest of OpenKortex, and a new plugin
goes in by pull request.

The package is `packages/plugins` (`@kortex/plugins`). It is pure and client-safe, so the web app, Android,
the MCP server and the tests read the same manifests.

## The bundled plugins

| Plugin | Kind | What it does | Default |
| --- | --- | --- | --- |
| `dossiers` | feature | **Living dossiers**: the agent skill that keeps a person, project or organization page up to date in managed sections | on |
| `topics` | feature | **[Topic pages](../user/topics.md)**: collects new entries for your topics (`concept`) by meaning and tags and updates the page at most once a day | on |
| `decisions` | feature | **[Decision journal](../user/decisions.md)**: the item type `decision` with follow-ups after three and six months | on |
| `twin` | feature | **[Digital twin](../user/twin.md)**: pages about you with sources and confidence, a weekly update job and at most three hints a week; replaces the impulses | off |
| `radar` | feature | **Radar**: watches the pages you mark and notes in the entry what changed | on |
| `briefing` | feature | **Briefing**: the morning sentence on the home page | on |
| `digest` | feature | **Digests**: the weekly and monthly digest in `90_Digests` | on |
| `possessions` | feature | **[Possessions](../user/possessions.md)**: asset fields, a purchase photo becomes an asset with its receipt, the warranty reminder, the claim skill | on |
| `cases` | feature | **[Cases](../user/cases.md)**: the item type `case` with status, deadline and the managed section *Draft* | on |

The capture switches (web, PDF, YouTube and the other sources) stay where they were and are now called
**Capture types**.

## The manifest

```ts
import { definePlugin } from "@kortex/plugins";

export const radarPlugin = definePlugin({
  id: "radar",
  kind: "feature",                       // "feature" | "connector"
  label: () => t("Radar"),
  help: () => t("Watches the pages you mark and notes in the entry what changed."),
  icon: "radar",                         // Lucide icon name
  version: "1.0.0",
  edition: "oss",
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  spendsAi: true,                        // adds a budget share to its settings
  settings: z.object({ /* every field with a default */ }),
  contributes: {
    hooks: { onSchedule: { cadence: "hourly", jobs: ["radar"] } },
    sections: [{ key: "changes", headings: { en: "Changes", de: "Änderungen" }, owner: "plugin" }],
  },
});
```

Fields:

| Field | Meaning |
| --- | --- |
| `id` | lowercase slug, the key in the account's plugin state |
| `kind` | `feature` shows under Settings > Plugins, `connector` under Settings > Connectors |
| `platforms` | where the plugin does something; `mcp: true` lists it in the agents guide |
| `defaultEnabled` | the switch before the user touched it (missing means on) |
| `requires` | plugins that must be on for this one to run |
| `replacesByDefault`, `probe` | connectors only: once the account is seen connected, the named plugins are off by default (the user's own choice still wins) |
| `connection` | connectors only: a remote MCP server the user signs in to with OAuth (provider id, the tools that mean "may change", the search tools for references and a parser); the web app brings the sign-in card, the callback `/api/connections/<provider>/callback` and the read-only **References** box on cases and assets |
| `spendsAi` | the plugin spends AI money and gets a budget share |
| `settings`, `settingsLabels` | a Zod object; the settings form is generated from it (switches, numbers, choices) |
| `contributes.types` | item types from the [type registry](item-type.md) the plugin introduces |
| `contributes.adapters` | [ingestion adapter](ingestion-adapter.md) ids |
| `contributes.skills` | agent skills: a tile, a slash command and instructions for the model |
| `contributes.tools` | agent tools, each with a risk class |
| `contributes.hooks` | `onItemProcessed` and `onSchedule` |
| `contributes.sections` | managed Markdown sections inside entries |

The manifest is data. What a contribution does on the server (a hook, a cron job, a tool) is bound by id in
`apps/web/src/server/plugins` and the agent's tool list; tests check that both sides name the same plugins,
tools and jobs.

## Catalog and derived lists

`catalog()` returns every plugin of the build. The agent's skill tiles and slash commands, the settings pages
and the plugin section of the agents guide are derived from it. A plugin that is off loses its tile and its
slash command.

## Per-account state

The state lives in `kortex.user_settings.plugins`:

```json
{ "radar": { "enabled": false }, "briefing": { "settings": { "budget_share_pct": 40 } } }
```

Only what the user changed is stored; everything else comes from the manifest. Reading never fails: an
unknown plugin id, a value that does not validate and a database without the column (an older schema) all fall
back to the defaults. The settings route accepts only plugins of the build, a boolean switch and settings
their schema allows.

Helpers: `parsePluginsState`, `resolveSettings`, `resolveAll(state, context)` (on the client) and
`pluginsFor(ctx)` (on the server, which also knows which connectors are connected).

## Hooks

- **`onSchedule`**: work on the server's hourly cron. The cron skips every account where the plugin is off.
  Radar and the digests run this way.
- **`onItemProcessed`**: runs after an entry has been enriched. The cheap filter (`types`) runs inline; work
  that needs a model is queued as an agent job within the plugin's budget share. Nothing a hook does can fail
  the capture. Topic pages use it: the inline filter matches the entry to topics by embedding proximity
  (`kortex.topic_similarity`, tags only when the function is missing) and by tags, and the page update runs as an
  agent job at most once a day per topic.

Standing orders of the agent use the same moment: an order like "When a receipt arrives, file it under
Finance" or "With the tag #client, add a task to follow up" runs as an agent job when a matching entry
arrives (at most ten times per order and day). See [Agent](../user/agent.md#standing-orders).

## Risk classes

Every agent tool carries one class. The decision is made in one place (`riskDecision`):

| Class | Meaning | Agent may only read | Agent asks | Agent may act on its own |
| --- | --- | --- | --- | --- |
| `read` | changes nothing | runs | runs | runs |
| `write` | changes your own vault, undoable | not offered | proposal | runs |
| `external` | something leaves OpenKortex | not offered | proposal | proposal |
| `money` | a payment or an amount booked somewhere | not offered | proposal | proposal |
| `deadline` | a due date you are then bound to | not offered | proposal | proposal |

A task with a due date is therefore always a proposal you confirm, even when the agent may act on its own.

## Sensitive areas

Folders and tags can be marked sensitive (see [Organize](../user/organize.md#sensitive-folders-and-tags)). An
entry in a sensitive folder, below one, or with a sensitive tag (or a subtag of it):

- gets no embeddings and no model call when it is captured (no summary, no tags, no OCR; it is kept as saved),
- is left out of the agent's context, the briefing, the weekly digest, radar and the impulses on the home page,
- is not given to plugin hooks or item-triggered standing orders,
- is not enriched when it arrives through the Markdown folder or an MCP agent either.

The check fails closed: when the marks cannot be read, no AI work runs (a capture is retried, an answer goes
without vault sources). Only a database without the columns counts as "nothing is sensitive".

Marking drops the entry's existing search vectors. The entry itself, its file in the vault and your own
full-text search stay as they are.

## Managed sections

A plugin writes its results into `## Heading` sections of a normal entry, never into a format of its own. Each
section has an owner: `plugin` sections are kept up to date by code, `user` sections (such as "My notes") are
never written by code. Headings are written in the user's language and read in both, so the entry shows the
same on every platform, in the vault and in Obsidian. `packages/plugins/src/sections.ts` finds, replaces and
appends sections; the living dossier is its first user.

Agents connected over MCP read the sections in the agents guide and are told which ones to leave alone.

## Budget share

A plugin with `spendsAi` gets the setting **Share of the daily AI budget** (0 to 100 percent, default 100).
Its background work (cron runs, agent jobs it queues or whose skill it brings, the briefing sentence) stops for
the day once it has used its share. The account's daily budget stays the hard
limit for everything together.

## Off means off

A plugin that is off runs no hooks or cron jobs, offers no skills or slash commands, writes no sections and is
not named in the agents guide. Its item types stay registered, so its entries stay valid and readable.
Switching a plugin off or removing it never deletes entries. The six MCP tools stay the same whichever plugins
are on.

## Add a plugin

1. Write the manifest in `packages/plugins/src/bundled/<id>.ts` and add it to the catalog.
2. Put every visible text through `t()` and add the German entries (`pnpm i18n:check`).
3. Bind what runs on the server by id: a cron job, an `ITEM_HOOKS` entry, an agent tool with its risk class.
4. Write results as managed sections.
5. Run `pnpm check`; the consistency tests tell you which side is missing.

The step-by-step guide is [Write a bundled plugin](bundled-plugin.md).

## Plugins without code

A [declarative plugin](declarative-plugin.md) is one JSON file that adds agent skills, entry templates and
connectors to remote MCP servers to one account, from the folder `.kortex/plugins/` or an upload in the
settings. It runs no code: the format only has text, numbers and switches, and the validator refuses
anything else. Its connector tools follow the same risk classes (`read` runs, everything else is
`external` and always a proposal). Loading arbitrary code, in a sandbox or otherwise, is not planned.

## Get involved

If you want to build a plugin, open an issue and describe it. Real plugins shape this API more than anything
else.
