---
title: Add an item type
description: Register a new kind of entry with its folder, icon, metadata schema and status, and the three places that must agree.
---

# Add an item type

Item types are defined in one place: [packages/db/src/type-registry.ts](repo:packages/db/src/type-registry.ts).
Each entry says what the type is called, which Lucide icon it has, which vault folder it lives in, which
fields its `metadata` may have (a Zod schema), and optionally a status lifecycle (`metadata.status`) and the
external ids used to find duplicates.

Everything else derives from the registry: the list of types, the system folders, the Markdown sync's
folder-to-type inference and the MCP server's object validation. There are no extra tables: the fields live
in `metadata` (JSON) and in the file's frontmatter.

## Steps

1. **Registry:** add the entry to `TYPE_REGISTRY`, and to `NEW_TYPED_TYPES` if it gets its own folder.
2. **Migration:** a new migration extends the `knowledge_items_type_check` constraint and adds the folder to
   `kortex._bootstrap_user`, so new and existing users get it. `type-registry.test.ts` reads the migrations and
   fails if the registry and the database disagree.
3. **Web:** add the type to `UI_TYPE` in `apps/web/src/lib/supabase/mapping.ts` (the compiler tells you), and
   describe its folder in the agents guide (`SYSTEM_FOLDER_GUIDE` in
   `packages/mcp-server/src/agents-guide.ts`).
4. **Translations:** the label and status names go through `@kortex/i18n`; add the German entries.
5. **Apps:** check where types are listed or filtered on Android and in the extension.
6. **Docs:** add the type to the relevant pages (for example [Capture](../user/capture.md) and
   [Data model](../architecture/data-model.md)).

## Status and fields

- `metadata.status` is the type's own lifecycle (a book is *want to read*, *reading* or *read*). It is not the
  column `status`, which is the pipeline state.
- All typed entries may also have `rating` (0 to 10) and `feedback` (free text).
- Fields should be plain values a person can read and edit in the frontmatter: strings, numbers, short lists.

## How captures get the type

- By the client's `typeHint` (the share sheet's "save as recipe", the typed capture in the app).
- By URL rules in the registry (a Goodreads page is a book, an IMDb title a film).
- By an adapter that knows the source (see [Write an ingestion adapter](ingestion-adapter.md)).
- By the folder a file is saved into in the Markdown folder.
