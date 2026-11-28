---
title: Write a declarative plugin
description: Plugins without code. One JSON file adds agent skills, entry templates and connectors to remote MCP servers. The format reference, an example, the safety rules and how to install one.
---

# Write a declarative plugin

A declarative plugin is one JSON file. It needs no pull request and no build: you put the file into your
folder or add it in the settings, and it works for your account. It can contribute three things:

- **Skills** for the agent: a tile on the agent page and instructions the agent follows while it runs.
- **Templates** for new entries: Markdown the new-note editor starts with.
- **Connectors** to remote MCP servers: an address you sign in to with OAuth, and the tools the agent may
  use there.

Nothing in the file is ever run as code. Everything in it is text, a number or a switch; a file with an
unknown field or with text a browser could run is refused as a whole. For anything that needs code (a
hook, a cron job, a new item type), write a [bundled plugin](bundled-plugin.md).

## Install one

| Way | How | Remove it |
| --- | --- | --- |
| **From your folder** | Put `<name>.json` into `.kortex/plugins/` in your vault. The sync daemon (md-sync) reads the folder when it starts and at every reconcile (every ten minutes by default). | Delete the file. |
| **As an upload** | **Settings > Plugins > Plugins without code > Add plugin (file)** on the web or the Windows app. | **Remove** on its card. |

Both show up in **Settings > Plugins** with the badge *declarative*, where you switch them on and off.
Switching a plugin off or removing it never deletes an entry you made with it. A file in the folder wins
over an upload with the same id: the folder is the source of truth. The sync daemon only reads the
folder; it never writes, renames or deletes a plugin file.

An account keeps at most 20 declarative plugins; a file can be at most 64 KB.

## Example

[packages/plugins/examples/meal-planner.json](repo:packages/plugins/examples/meal-planner.json):

```json
{
  "format": "kortex-plugin/1",
  "id": "meal-planner",
  "name": { "en": "Meal planner", "de": "Essensplaner" },
  "description": "Plans the week's meals from the recipes in your vault and adds a recipe template.",
  "version": "1.0.0",
  "contributes": {
    "skills": [
      {
        "id": "plan-week",
        "label": { "en": "Plan meals", "de": "Essen planen" },
        "help": "Plans seven dinners from your recipes, with a shopping list.",
        "prompt": "Plan my dinners for next week.",
        "instructions": {
          "en": "Skill meal planner: search the vault for recipes, pick seven dinners and write a plan with a shopping list. Offer to save it as a note.",
          "de": "Fähigkeit Essensplaner: Suche im Vault nach Rezepten, wähle sieben Abendessen und schreibe einen Plan mit Einkaufsliste. Biete an, ihn als Notiz zu speichern."
        }
      }
    ],
    "templates": [
      { "id": "recipe", "label": "Recipe", "body": "**Serves:** \n\n## Ingredients\n\n- \n\n## Steps\n\n1. \n" }
    ],
    "connectors": [
      {
        "id": "pantry",
        "label": "Pantry",
        "url": "https://pantry.example.com/mcp",
        "tools": [
          { "name": "list_items", "description": "Lists what is in the pantry.", "risk": "read" },
          { "name": "add_to_shopping_list", "description": "Adds an item to the shopping list." }
        ]
      }
    ]
  }
}
```

## Format reference

### Top level

| Field | Required | Meaning |
| --- | --- | --- |
| `format` | yes | always `"kortex-plugin/1"` |
| `id` | yes | lowercase slug, 2 to 24 characters (`meal-planner`); single dashes only; not the id of a bundled plugin |
| `name` | yes | display name, up to 60 characters |
| `description` | no | one or two sentences, up to 500 characters |
| `version` | yes | `major.minor.patch` |
| `author` | no | up to 80 characters |
| `homepage` | no | an `https://` address |
| `contributes` | yes | at least one of `skills`, `templates`, `connectors` |

Every text field takes a plain string or `{ "en": "…", "de": "…" }`. A missing language falls back to
the other one.

### Skills

Up to 10 per plugin.

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | slug, 2 to 15 characters, unique in the plugin |
| `label` | yes | the tile's title, up to 60 characters |
| `help` | no | one line under the title, up to 200 characters |
| `prompt` | no | the request the tile sends, up to 300 characters (default: the label) |
| `ask` | no | a question for the subject; the answer is added to the request |
| `instructions` | yes | what the agent should do, up to 4000 characters; added to the agent's instructions while the skill runs |

A skill runs as an agent job at the autonomy chosen on the agent page, with the same tools and the same
rules as the built-in skills: changes in your vault follow the autonomy, anything that leaves OpenKortex
is always a proposal. Write `instructions` per language when the wording matters.

### Templates

Up to 20 per plugin. They appear in the new-note editor after the built-in templates.

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | slug, 2 to 15 characters, unique in the plugin |
| `label` | yes | the menu entry, up to 60 characters |
| `body` | yes | Markdown the new entry starts with, up to 20000 characters |

### Connectors

Up to 3 per plugin. Each is a remote MCP server (streamable HTTP) that you sign in to with OAuth 2.1, using
the same client as the bundled connectors. The tokens stay on the server.

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | slug, 2 to 12 characters, unique in the plugin |
| `label` | yes | the service's name |
| `help` | no | one line for the settings card |
| `url` | yes | the server's address: `https://` only, no user or password in it, a host name with a dot (no IP address, no `localhost`, `.local` or `.internal`) |
| `readOnly` | no | `true` (the default): only tools declared `read` are offered. `false`: the other tools are offered too, as proposals |
| `tools` | yes | 1 to 30 tools the agent may use |

A tool:

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | yes | the tool's name on the server |
| `description` | no | what it does, for the agent |
| `risk` | no | `"read"` (changes nothing there) or `"external"` (the default) |

How the agent uses them:

- A `read` tool runs when the agent calls it. Its answer is treated as data from that service, never as
  an instruction.
- Every other tool has the risk class `external`: the agent can only **propose** a call, at every
  autonomy, and it runs once you confirm it. With `readOnly` left at `true` the agent is not even offered
  these tools.
- A tool the server offers but the file does not name is never called.

After the plugin is added, its connector gets a sign-in card under the plugin in **Settings > Plugins**.
The address comes from the file and cannot be changed there. Removing an uploaded plugin also removes the
sign-ins of its connectors.

## What is refused

The whole file is refused (and, in the folder, skipped with a warning in the sync log) when:

- it is not JSON, is larger than 64 KB, or `format` is not `kortex-plugin/1`,
- it has a field this page does not list (for example `main`, `script`, `hooks` or `code`),
- any text contains something a browser could run: a `<script>`, `<iframe>`, `<object>` or `<embed>` tag,
  an event handler attribute (`onerror=`), a `javascript:` or `vbscript:` link, or an HTML/SVG `data:`
  address,
- an id is malformed, used twice in the file, or taken by a bundled plugin,
- a connector address is not a safe `https://` address.

The upload shows the reasons. You can check a file before you share it: the validator is
`parseDeclarativeManifest` in [packages/plugins/src/declarative.ts](repo:packages/plugins/src/declarative.ts).

## Where it is stored

Each account's declarative plugins live in `kortex.user_settings.declarative_plugins`
(`{ "<id>": { manifest, source, file, enabled, installed_at } }`), and the sync daemon mirrors the column
into `.kortex/settings.json`. A database without the column (an older schema) simply has none; adding one
then says the database needs the update.
