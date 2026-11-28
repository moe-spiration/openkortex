---
title: Codebase tour
description: What lives where in the monorepo, and the files you will touch most often.
---

# Codebase tour

```text
apps/
  web/          Next.js 15 (App Router, React 19): the workspace UI and every API route
  desktop/      Tauri v2: Windows app (React UI + Rust core)
  mobile/       Expo (React Native): Android app, iOS prepared
  extension/    WXT (Manifest V3): browser extension
packages/
  db/           Supabase migrations, typed client, type registry, dedup, routing, shared domain logic
  ai-core/      AI gateway, model routing, ingestion adapters, organizer, chunker, embeddings
  md-sync/      two-way Markdown sync daemon
  mcp-server/   MCP server (stdio, HTTP, OAuth)
  ui/           shared React components, block editor, design tokens, readers
  theme-packs/  cover art and backgrounds
  i18n/         English source texts, German translation, locale handling
selfhost/       Docker Compose installation (init script, migrate, setup)
site/           website, documentation (site/docs) and the in-browser demo
scripts/        repository tools: i18n check, denylist, backfills, notices, precommit
```

Every package and app has its own README with the details; start there before changing it.

## apps/web

| Path | What |
| --- | --- |
| `src/app/(workspace)/*` | the pages: home, inbox, tasks, journal, agent, spaces, objects, vault, notes, graph, flashcards, insights, settings ... |
| `src/app/api/**` | route files; they only wire dependencies and call `src/server` |
| `src/server/*` | all server logic, tested with an in-memory fake Supabase and mock models: `ingest`, `chat` (copilot and agent), `agent`, `search`, `digest`, `cron`, `settings`, `sync`, `mobile` ... |
| `src/lib/workspace-data.ts` | the one data seam between live data and the components (mock mode uses the same shapes) |
| `src/lib/api/actions.ts` | server actions behind the optimistic stores |
| `src/components/shell/*` | sidebar, Orbit bar, command palette, overlays |

## packages/ai-core

| Path | What |
| --- | --- |
| `src/adapters/*` | one ingestion adapter per kind of source; `index.ts` builds the default registry with priorities |
| `src/adapters/future/*` | slots for adapters that are not built yet |
| `src/pipeline/ingest.ts` | the pipeline: adapter, organizer, chunker, embeddings |
| `src/enrichment/*` | auto-organizer, chunker, embeddings |
| `src/router/*` | model router, Auto selection, live router, re-embed |
| `src/providers/*` | Anthropic, OpenRouter and Eden AI clients |
| `src/prompts/*` | prompts, in English and German |

## packages/db

| Path | What |
| --- | --- |
| `supabase/migrations/*` | the schema, one file per change |
| `src/type-registry.ts` | every item type |
| `src/dedup.ts` | duplicate detection and merging |
| `src/routing.ts` | AI routing types, schemas, defaults |
| `src/domain.ts` | statuses, priorities, system folders, storage buckets |
| `src/tasks.ts`, `src/task-section.ts` | task fields and the `## Tasks` section in notes |

## Where a feature usually touches

A typical user-facing feature touches shared logic in a package first (`db`, `ai-core` or `ui`), then the web
route or page, then the other apps that show it (Windows shows the web app, so it often comes for free;
Android has its own screens), and finally the translations and the docs. See
[Conventions](conventions.md).
