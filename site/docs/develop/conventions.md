---
title: Conventions
description: The rules every change follows: languages, migrations, single sources, models, platforms, tests and docs.
---

# Conventions

## Languages

Every visible text is English in the code and goes through `@kortex/i18n`: `t("English source")`, `tn` for
plurals, `tx` for a context, `byLocale` for prompts. The German translation lives in
`<workspace>/src/i18n/de/*.json`. `pnpm i18n:check` (part of `pnpm check`) fails on a missing, unused or
conflicting German entry. The language of an account is `user_settings.locale` (`en` or `de`); before
sign-in the browser or device language decides. Tests run in German. Markdown that code parses later (for
example the `## Tasks` section) is written in the user's language and read in both. Rules:
[packages/i18n/README.md](repo:packages/i18n/README.md).

## Database

- Changes are new files in `packages/db/supabase/migrations`, never edits of old ones.
- A migration must work on an empty database: the self-hosting stack applies all of them in order.
- Every table has `user_id` and row level security (`(select auth.uid()) = user_id`, `TO authenticated`).
- Server code with the service role filters by `user_id` explicitly.
- Everything lives in the `kortex` schema.

## Single sources

Some questions have exactly one answer in the code. Use it, do not build a second one.

| Question | Source |
| --- | --- |
| Which item types exist, their folders, fields and statuses | `packages/db/src/type-registry.ts` |
| Is this a duplicate, and how to merge it | `packages/db/src/dedup.ts` |
| Which model serves a task | `packages/db/src/routing.ts` and ai-core's router |
| What agents should know about the vault | `packages/mcp-server/src/agents-guide.ts` |

## Models and providers

No model id is hardcoded: not in code, not in environment defaults, not in docs. A model comes from the
user's routing or from Auto. At most three AI keys are needed (Anthropic, OpenRouter, Eden AI); other
provider keys are optional overrides and nothing may require them. OpenRouter requests always carry
`data_collection: "deny"`. Embeddings are always 1536 dimensions.

## Markdown stays portable

`content_md` is always clean Markdown. Type-specific fields go into `metadata` (and the frontmatter), not
into new tables. Never store user knowledge only as JSON.

## Respect the user

- An item with `is_manual_placement = true` keeps its folder; the organizer never moves it.
- The user's title and body are not rewritten by the pipeline.
- What the agent changes can be undone.

## No fixed servers or accounts

Addresses come from the environment or from the user's choice on first start. The apps have no built-in
server.

## All platforms

A change that affects more than one app (web, Windows, Android, iOS, browser extension) is ported and
adapted to every affected one before it counts as done. Shared logic goes into `packages/*` first; apps wire
it up in their own way (the Windows app shows the web app plus native windows, Android has its own React
Native screens, the extension has popup and side panel).

## Tests

- `pnpm check` must be green. Do not skip or disable a failing test to get there.
- Server logic is tested with in-memory fakes and mock models; tests never call a real AI provider.
- Shared rules have tests that enforce them (for example: a new type must also be in the database check and
  in the bootstrap folders).

## The MCP server keeps six tools

New abilities become actions of existing tools, filters or virtual items, never a seventh tool. See
[MCP server](../architecture/mcp.md).

## Documentation

A change that adds or changes a feature, a setting, a setup step, an API, an MCP tool, an item type or an
extension point updates the matching page in `site/docs` in the same pull request. See
[Writing the docs](docs.md).
