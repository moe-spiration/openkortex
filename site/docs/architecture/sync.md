---
title: Markdown sync
description: How md-sync keeps the database and a local folder in step: modes, state machine, safety rules and enrichment.
---

# Markdown sync

`@kortex/md-sync` is a daemon that keeps the user's entries and a local folder (`~/KortexVault` by default)
in step, in both directions. It watches the folder with `chokidar`, parses files with `gray-matter`, and
listens to database changes over Supabase Realtime. Source and full reference:
[packages/md-sync/README.md](repo:packages/md-sync/README.md).

## Two ways to run it

| Mode | Where | How it authenticates |
| --- | --- | --- |
| **Token mode** | the Windows app starts it as a sidecar | a personal token (scope `sync`) traded at `POST /api/sync/session` for a one-hour user JWT; everything runs under row level security; no AI keys on the PC |
| **Service mode** | a server, or development | `pnpm --filter @kortex/md-sync start` with the service-role key; never on a user's PC |

Only one daemon may run per vault (`<vault>/.kortex/daemon.lock`).

## How it decides

Every item is compared three ways: the local file, the remote row and the **base**, the last version both
sides agreed on (kept in a state file, falling back to the checksum in the file's frontmatter). The checksum
is a SHA-256 over the body and the frontmatter (without `updated_at` and `checksum`).

| Local vs base | Remote vs base | Action |
| --- | --- | --- |
| same | same | nothing |
| changed | same | push the file to the database |
| same | changed | pull the row into the file (and move or rename it if the folder or slug changed) |
| changed | changed | conflict: the newer wins; the loser is kept as `<slug>.conflict-<timestamp>.md` (local only) |
| same | deleted or archived | move the file to `.kortex/trash/` |
| changed | deleted or archived | push: the local edit revives the item |
| deleted | same | archive the remote item |
| deleted | changed | pull: the remote edit recreates the file |

The daemon reacts to file events, to Realtime changes and to a full reconcile on start, after every Realtime
reconnect and every ten minutes. Its own writes are recognized, so they never echo back.

Writes are atomic (a temp file, then rename), so an editor never sees half a file.

## Safety rules

- Removals by the daemon go to `.kortex/trash/`; it never unlinks user content.
- If the vault folder disappears, deletions are not propagated. More than 50 deletions at once are held
  back.
- A file with broken YAML is skipped and never overwritten.
- New files without an id get one; copies (same id twice) become new items; a foreign id gets a fresh one.
- Files in the root move into `00_Inbox`; new folders create `folders` rows for every level.
- New files outside the inbox and every local move set `is_manual_placement`.
- Ignored: dot-folders, `*.tmp`, conflict copies and the generated `agents.md`. Non-Markdown files are not
  entries; the original keeper looks after them (see Originals below).

## Enrichment of local files

Files written into the ingest folders (by default `40_AI_Memories/`) run through the same ai-core pipeline as
the API (in service mode): organizer, chunks, embeddings. Only summary, tags, entities, status, metadata and
chunks are written back; the title and body stay as written. The same gates apply as for the API (source
switches, daily budget, auto-place threshold). In token mode the server enriches what comes in through
`/api/ingest`, for example files from the drop folder.

## Originals

The **original keeper** (`packages/md-sync/src/originals.ts`) carries the originals of entries (PDF, images,
audio, mails) in the folder, next to their `.md` with the same name:

- **Filing:** a file from the drop folder waits until its entry is ready, then it is renamed after the
  filing template (`@kortex/db` `filing.ts`) and moved next to the entry, which gets the same name. Below
  `auto_place_threshold` it stays and the apps ask where to put it. The web sends "undo" and "place" as
  requests in the entry's metadata; the keeper carries them out.
- **Fetch:** originals that exist only in Storage (phone, web, mail) are fetched for entries of the last
  `KORTEX_SYNC_ORIGINALS_DAYS` days (default 30), next to the entry's `.md` and named after it. A fetch never
  renames or moves the entry; only `metadata.original` and the embed line are written. Renaming after the
  template and moving into a type folder happen only for files from the drop folder.
  `KORTEX_SYNC_ORIGINALS=0` turns the keeper off.
- **Pairs:** when an `.md` moves, an original that Kortex placed follows (`metadata.original.placed_by`); a
  file you put there yourself is never moved. When an original moves or is renamed it is found again by its
  hash, among files that changed since it was last seen and that no other entry names, and the entry follows.
- **In the background:** the first sweep runs a few seconds after start, later ones at most once a minute,
  so the daemon, the drop folder and the status never wait for it.
- **Checks:** binaries are compared by size and modification time and hashed again only when those changed
  (`.kortex/originals.json`).
- **Storage:** the server keeps the original until the keeper has confirmed it in the folder
  (`metadata.original.confirmed_at`), which it does only after comparing the Storage object with the file.
  Afterwards Storage is a display cache: a daily job keeps what arrived or was confirmed in the last `days`
  days plus the recently opened originals up to `max_mb` (`user_settings.vault_options.display_cache`,
  bookkeeping in `kortex.original_cache`) and removes the rest from Storage. A copy is removed only when the
  keeper found the same bytes in the folder within the last three days (`verified_at`, `verified_hash`) and
  Storage holds them too (`storage_hash`); any doubt keeps it. An original that disappears from the folder
  loses its confirmation at once (`missing_since`), so Storage keeps the only copy; it is not fetched back on
  its own. When someone opens a removed original, the keeper uploads it again.
- **Duplicates:** a dropped file with a known hash goes to `00_Inbox/Dropzone/Doppelt/` and is listed on the
  existing entry (`metadata.duplicates`); it moves to `.kortex/trash/` only on the user's click.
- **Sources:** references are source relative (`vault:...`, `onedrive:...`); `KORTEX_SOURCES` maps a source to
  a folder on this computer.

The keeper never overwrites or deletes a file; a taken name gets ` (2)`.

**Cleanup helper:** `pnpm --filter @kortex/md-sync originals` lists what an old account would gain: originals
that only exist in Storage (also ones that went missing from the folder), copied next to their entries and
named after them. `-- --apply` copies them. It is additive (it never deletes, overwrites or moves a file) and needs the daemon to be stopped. Try it
on a copy of the vault first.

## Move test

`pnpm --filter @kortex/md-sync move-test -- --vault <folder>` checks that the folder alone is enough to move
an account: it builds a fresh Kortex from a **copy** of the folder and compares every entry (id, title, type,
folder, metadata, text), every original (present, same hash), every source reference (valid, no absolute
paths), the highlights and `.kortex/settings.json`. The given folder is never written to. By default the new
Kortex is in memory; with `KORTEX_MOVE_TEST_SUPABASE_URL`, `KORTEX_MOVE_TEST_SERVICE_KEY` and
`KORTEX_MOVE_TEST_USER_ID` it is an empty self-hosted instance with the migrations applied. The test refuses
an account that already has entries. Exit code 0 is green, 1 lists the problems.

## Tasks in files

Tasks with a source entry are rendered into that entry as a `## Tasks` section with hidden markers
(`<!-- task:<id> -->`). The sync re-renders the section when a task changes and applies a section edited in
the file back to the tasks. The rendering is a fixed point, so the two never loop.

## Status

Each daemon reports a heartbeat to `kortex.sync_status` (device, vault path, version, state, last sync,
errors, pending work). The web app's settings show it per device.
