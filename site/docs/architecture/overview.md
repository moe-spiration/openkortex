---
title: Architecture overview
description: The parts of OpenKortex, how a capture travels through them, and the rules that shape the design.
---

# Architecture overview

OpenKortex is a TypeScript monorepo (pnpm workspaces and Turborepo) with four apps, a handful of shared
packages and one database. Everything a client does goes through the web server's API or, for agents,
through the MCP server; both talk to Supabase (Postgres) with row level security.

## The parts

```text
                ┌────────────── clients ──────────────┐
                │ web app   Windows   Android   browser│
                │ (Next.js) (Tauri)   (Expo)    (WXT)  │
                └───────┬──────────────────────────────┘
                        │ HTTPS: cookie, user JWT or personal token
                        ▼
   AI agents ──MCP──► mcp-server ──┐        ┌── web server (Next.js API routes)
                                   │        │   ingest · chat/agent · search · cron
                                   ▼        ▼          │
                             Supabase: Postgres + pgvector, Auth, PostgREST,
                             Realtime, Storage (schema "kortex", RLS everywhere)
                                   ▲                   │
                                   │ Realtime + REST   ▼
                              md-sync daemon      ai-core pipeline ──► AI providers
                                   │              (adapters, organizer,     (Anthropic,
                                   ▼               chunks, embeddings)       OpenRouter, Eden AI)
                          ~/KortexVault/*.md
```

| Part | Code | Role |
| --- | --- | --- |
| Web app and API | `apps/web` | the main UI and every server route: ingest, chat and agent, search, settings, mobile endpoints, cron jobs |
| Windows app | `apps/desktop` | Tauri v2 shell around the web app, plus native windows (quick capture, meeting HUD) and a Rust core for audio, shortcuts and the vault sidecar |
| Android app | `apps/mobile` | Expo (React Native) app; reads entries directly from Supabase, sends captures to the API |
| Browser extension | `apps/extension` | WXT, Manifest V3: clipper, highlighter, chat export, tab manager |
| Database | `packages/db` | migrations, typed client, type registry, dedup, routing schema, shared domain logic |
| AI core | `packages/ai-core` | the multi-provider AI gateway, model routing, ingestion adapters, enrichment |
| Markdown sync | `packages/md-sync` | two-way sync between the database and a local folder |
| MCP server | `packages/mcp-server` | six tools for external agents, stdio and HTTP, OAuth for remote clients |
| UI | `packages/ui`, `packages/theme-packs` | shared components, editor, design tokens, cover art |
| Languages | `packages/i18n` | English source texts, German translation, locale handling |

## How a capture travels

1. A client sends it to `POST /api/ingest` (a web clip, a note, a highlight, an AI chat or a file).
2. The server checks access, rate limit, daily budget and whether that kind of source is switched on.
3. The dedup module looks for the same item; a duplicate is merged and the request ends there.
4. Otherwise an entry is written right away with status `inbox` (optimistic: the client can show it at once),
   and a job is queued.
5. The job runs the ai-core pipeline: the matching adapter extracts the content, the organizer adds summary,
   tags, entities, tasks and a folder, the text is split into chunks and embedded.
6. The entry, its chunks and its tasks are written; Realtime tells every open client and the Markdown sync,
   which writes the file.

Details: [Ingestion](ingestion.md).

## Design rules

These rules come from the project's engineering guidelines and explain many decisions:

- **Lean and snappy.** Optimistic UI, typed queries and RPCs, small pluggable adapters instead of big
  frameworks.
- **Portable Markdown.** The body of every entry is clean Markdown; type fields live in YAML frontmatter and
  in a `metadata` JSON column, never in extra tables only the app can read.
- **Respect manual placement.** Whatever the user placed by hand, the AI does not move.
- **Multi-tenant from day one.** Every table has `user_id` and row level security; server code that uses the
  service role filters by `user_id` explicitly.
- **No hardcoded models.** Models come from the user's routing or from Auto (see [AI routing](ai-routing.md)).
- **One source per concern.** One type registry, one dedup module, one routing schema, used by every entry
  point.
- **Every platform.** A change that affects several apps is done on all of them before it counts as done.

## Where to go next

- [Data model](data-model.md): tables, types, folders, frontmatter.
- [Ingestion](ingestion.md): the pipeline and its adapters.
- [AI routing](ai-routing.md): providers, tasks, Auto, embeddings.
- [Markdown sync](sync.md) and [MCP server](mcp.md).
- [Security and privacy](security.md).
