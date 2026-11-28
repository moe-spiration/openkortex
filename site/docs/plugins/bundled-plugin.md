---
title: Write a bundled plugin
description: A step-by-step guide for plugin authors: the manifest, what a plugin can contribute, hooks, risk classes, the sensitive rule, managed sections, the budget share, i18n and the tests that keep both sides in step.
---

# Write a bundled plugin

A bundled plugin is TypeScript code in this repository. It is compiled into the apps like everything
else and goes in by pull request. Use it when your feature needs code: a hook, a cron job, an agent
tool, a new item type. If it only needs prompt text, templates or a connection to an MCP server, a
[declarative plugin](declarative-plugin.md) is enough and needs no pull request.

The reference for every manifest field is the [plugin API](plugin-api.md). This page walks through
building one.

## 1. The manifest

Create `packages/plugins/src/bundled/<id>.ts`. The id is a lowercase slug (`[a-z][a-z0-9-]*`), the key
of the plugin in every account's state.

```ts
import { t } from "@kortex/i18n";
import { z } from "zod";
import "../i18n";
import { definePlugin } from "../manifest";

export const readingPlugin = definePlugin({
  id: "reading",
  kind: "feature",                 // "connector" shows under Settings > Connectors
  label: () => t("Reading list"),
  help: () => t("Collects what you want to read and reminds you once a week."),
  icon: "book-open",               // Lucide icon name
  version: "1.0.0",
  edition: "oss",
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  defaultEnabled: false,           // opt-in; missing means on
  spendsAi: true,                  // adds a budget share setting
  settings: z.object({
    weekday: z.number().int().min(0).max(6).default(1),
  }),
  settingsLabels: { weekday: { label: () => t("Reminder day") } },
  contributes: {
    hooks: { onItemProcessed: { types: ["article"] }, onSchedule: { cadence: "weekly", jobs: ["reading_digest"] } },
    sections: [{ key: "reading", headings: { en: "Reading", de: "Lesen" }, owner: "plugin" }],
  },
});
```

Then add it to `OSS_PLUGINS` in `packages/plugins/src/catalog.ts`. The settings page, the agent's skill
tiles and slash commands, the agents guide for MCP clients and the switch on Android are all derived
from the catalog: there is no second list to maintain.

Rules for the manifest:

- **Labels are functions** (`label: () => t("…")`), so they are read in the language of the request.
- **Every setting has a default.** The settings form is generated from the Zod object (switches,
  numbers, choices, lists of lines). Reading never fails: an invalid stored value falls back to its
  default.
- **Data only.** The manifest says *what* the plugin contributes. What runs is bound on the server by id
  (next step).

## 2. What a plugin can contribute

| Contribution | What you write | Where it is bound |
| --- | --- | --- |
| `types` | an entry of the [type registry](item-type.md) (folder, icon, metadata schema, status) | the registry; types stay registered when the plugin is off |
| `adapters` | an [ingestion adapter](ingestion-adapter.md) id | `packages/ai-core/src/adapters` |
| `skills` | a tile, a slash command, `instructions` (`en` and `de`) for the agent | derived from the manifest |
| `tools` | an agent tool name with its risk class | `TOOL_RISK` and the tool in `apps/web/src/server/chat/agent-tools.ts` |
| `hooks.onItemProcessed` | a type filter | `ITEM_HOOKS` in `apps/web/src/server/plugins/hooks.ts` |
| `hooks.onSchedule` | a cadence and cron job ids | the cron handler in `apps/web/src/server/cron` |
| `sections` | managed Markdown sections with their headings | `packages/plugins/src/sections.ts` |
| `connection` (connectors) | a remote MCP server with OAuth: provider, write tools, search tools, parser | `apps/web/src/server/connections` |

## 3. Hooks

**`onItemProcessed`** runs after an entry was enriched. Your implementation gets the entry (id, title,
type, folder, tags), the plugin's resolved state and `enqueue`:

```ts
export const ITEM_HOOKS = {
  reading: async ({ item, enqueue }) => {
    if (!item.tags.includes("#toread")) return;          // cheap filter: inline
    await enqueue({ prompt: `Add "${item.title}" to the reading list.`, skill: "reading", autonomy: "self" });
  },
};
```

- Keep the inline part cheap (no model call). Work that needs a model is an agent job through
  `enqueue`; it runs in the background and counts against the plugin's budget share.
- Nothing a hook does can fail the capture: errors are logged, the entry is saved anyway.
- The hook never sees sensitive entries (next section).

**`onSchedule`** jobs run on the server's hourly cron. The cron skips every account where the plugin is
off and every account whose plugin share of the AI budget is used up.

## 4. Risk classes

Every agent tool has one class, decided in one place (`riskDecision` in `packages/plugins/src/risk.ts`):

| Class | Use it for | Effect |
| --- | --- | --- |
| `read` | the tool changes nothing | runs at every autonomy |
| `write` | it changes the user's vault and can be undone | proposal at "ask", runs at "self" |
| `external` | something leaves OpenKortex (a mail, a call to another service) | always a proposal |
| `money` | a payment or a booked amount | always a proposal |
| `deadline` | a due date the user is then bound to | always a proposal |

Pick the strictest class that fits. A `write` tool returns what is needed to undo it.

## 5. The sensitive rule

Folders and tags can be marked sensitive. An entry in a sensitive folder or with a sensitive tag gets no
model call and no embeddings. Your plugin must keep that promise:

- Hooks and item-triggered standing orders never receive sensitive entries (the core filters them).
- If your code reads entries itself (a cron job, a context builder for the agent), filter them with the
  sensitive sets (`withoutSensitive` in `apps/web/src/server/sensitive.ts`).
- The check fails closed: if the marks cannot be read, skip the AI work instead of running it.

## 6. Managed sections

Write results into `## Heading` sections of a normal entry, never into a format of your own. Declare
each section with its headings in both languages and its owner:

- `owner: "plugin"`: your code keeps it up to date (replace it as a whole).
- `owner: "user"`: only the user writes it ("My notes"); code never touches it.

Use the helpers in `packages/plugins/src/sections.ts` to find, replace and append sections. Headings
are written in the user's language and read in both. The entry then looks the same on the web, on the
phone, in the vault and in Obsidian, with no extra UI.

## 7. Budget share

With `spendsAi: true` the plugin gets the setting *Share of the daily AI budget* (0 to 100 percent).
Model calls made inside its jobs are counted for the plugin; when the share is used up, its background
work waits until the next day. The account's daily budget stays the hard limit.

## 8. Text and languages

Every visible text is English in the code and goes through `t()` from `@kortex/i18n`; prompt text for the
agent is written per language (`instructions: { en, de }`). Add the German entries to
`packages/plugins/src/i18n/de/plugins.json` (and to the app's catalog for texts in app code).
`pnpm i18n:check` fails on a missing or unused entry.

## 9. Tests

Consistency tests catch a plugin that is only half wired:

- `packages/plugins/src/plugins.test.ts`: unique ids, versions, skills, tools and cron jobs across all
  plugins, only registered types, OSS plugins outside `src/private`.
- `apps/web/src/server/__tests__/agent-jobs.test.ts`: every agent tool has a risk class, a plugin tool
  has the class of its manifest, `ITEM_HOOKS` and the manifests list the same plugins.
- Your own tests for the hook, the job and the sections, with the fake Supabase client of
  `apps/web/src/server/__tests__/fake-supabase.ts`.

Then run `pnpm check` (typecheck, lint, tests, i18n). Tests run in German, so assertions on texts use the
German catalog.

## 10. Off means off

Check that your plugin behaves when it is off: no hook, no cron work, no skill tile, no section updates,
no mention in the agents guide. Its item types stay registered and its entries stay readable. Switching
a plugin off or removing it never deletes an entry.
