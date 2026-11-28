---
title: Data model
description: The kortex schema, the type registry, system folders, objects, metadata and how they map to files.
---

# Data model

All data lives in Postgres, in its own schema `kortex` (nothing in `public`), so OpenKortex can share a
Supabase instance with other apps. Every table carries `user_id` and has row level security. Migrations are in
[packages/db/supabase/migrations](repo:packages/db/supabase/migrations/) and must work on an empty database.

## Main tables

| Table | Holds |
| --- | --- |
| `knowledge_items` | every entry: title, slug, `content_md`, type, status, folder, tags, summary, entities, related items, `metadata` (JSON), parent item, manual-placement flag, dedup keys, timestamps |
| `folders` | the vault tree (`parent_id`), including the system folders |
| `tags` | tags with usage counts |
| `item_chunks` | text chunks of each entry with a `vector(1536)` embedding and a weighted full-text vector |
| `item_highlights` | highlights from web pages, with a locator to find them again |
| `action_items` | tasks: title, status, due date, priority, timeframe, context, project, source entry |
| `user_settings` | per-user settings: AI routing, embedding lock, budget, locale, connectors, thresholds |
| `ingest_jobs` | queued and running ingest work |
| `agent_jobs`, `agent_standing_orders` | background jobs of the agent and their schedules |
| `ai_model_catalog` | cached model lists of the providers (shared, read-only for users) |
| `ai_usage` | one row per model call with tokens and estimated cost |
| `api_tokens` | personal tokens (`kx_…`), stored as hashes |
| `sync_status` | heartbeat of each Markdown sync daemon per device |
| `allowed_users`, `allowlist_invites` | who may use the server |

New users are set up by `kortex.bootstrap_user()`, called by the app after sign-in (there is no trigger on
`auth.users`, which may be shared). It creates the settings row and the system folders and is idempotent.

## Status and lifecycle

The column `status` is the **pipeline state**: `inbox`, `processing`, `processed`, `error` and `archived`.
A type's own lifecycle (a book *want to read* / *reading* / *read*, a product *wishlist* / *owned*) lives in
`metadata.status` and is defined by the type registry.

## The type registry

[packages/db/src/type-registry.ts](repo:packages/db/src/type-registry.ts) is the single source for item
types. Each entry has a label, a Lucide icon, its home folder in the vault, a Zod schema for its `metadata`,
an optional `metadata.status` enum and the keys used to find duplicates (an ISBN, an IMDb id, a mail's
message id). Everything else is derived from it: the list of types, the system folders, the folder-to-type
inference of the Markdown sync and the validation of objects in the MCP server.

Examples of typed entries:

| Type | Folder | `metadata.status` | Fields |
| --- | --- | --- | --- |
| `book` | `60_Documents/Books` | want_to_read, reading, read | author, isbn, themes, rating |
| `movie` | `30_Clippings/Movies` | to_watch, watched | kind, year, genres, director, cast, imdb_id |
| `product` | `30_Clippings/Products` | wishlist, owned | price, currency, shop, specs |
| `place` | `30_Clippings/Places` | | category, location |
| `receipt` | `60_Documents/Receipts` | | amount, currency, date, issuer, category, tax |
| `prompt` | `40_AI_Memories/Prompts` | | variables, use case |
| `session` | `30_Clippings/Sessions` | | tabs, saved at |

Adding a type is described in [Add an item type](../plugins/item-type.md).

## Domain objects

The seven object types `person`, `project`, `organization`, `concept`, `tool`, `asset` and `goal` live in
`70_Objects/<Type>/` (People, Projects, Organizations, ...). They are knowledge items like any other: the
body is Markdown, the fields are `metadata`. There are no object tables. The MCP action `turn_into_object`
retypes an item and validates its fields strictly against the type's schema.

## Folders and manual placement

A folder is a path such as `30_Clippings/Recipes/Italian`. The system folders are created for every user;
all others are created on demand (by the user, the organizer or the sync). `is_manual_placement = true` on an
item means the user chose its folder; the organizer then never changes `folder_path` or the cluster.

## Duplicates

[packages/db/src/dedup.ts](repo:packages/db/src/dedup.ts) is the one place that decides whether a capture
already exists. It checks, in order: a normalized URL (`source_url_norm`, unique per user), external ids
from the registry, a content hash (text of 80 characters or more, or the bytes of a file), and for objects
and typed entries the normalized title. A duplicate is merged: tags united, metadata gaps filled, different
text appended as a dated addition, sources recorded. Nothing is overwritten. Embedding similarity only
suggests merges. Every entry point uses it: web ingest, MCP, Markdown sync and task extraction.

## Files and storage

Uploaded files go to private storage buckets (`kortex-documents`, `kortex-media`, `kortex-audio`); object
keys start with the owner's user id. The Markdown representation of every item is the file the sync writes;
its format is in [Vault format](../reference/vault-format.md).
