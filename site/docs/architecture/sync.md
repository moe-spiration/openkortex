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
- Ignored: dot-folders, `*.tmp`, conflict copies, non-Markdown files and the generated `agents.md`.

## Enrichment of local files

Files written into the ingest folders (by default `40_AI_Memories/`) run through the same ai-core pipeline as
the API (in service mode): organizer, chunks, embeddings. Only summary, tags, entities, status, metadata and
chunks are written back; the title and body stay as written. The same gates apply as for the API (source
switches, daily budget, auto-place threshold). In token mode the server enriches what comes in through
`/api/ingest`, for example files from the drop folder.

## Tasks in files

Tasks with a source entry are rendered into that entry as a `## Tasks` section with hidden markers
(`<!-- task:<id> -->`). The sync re-renders the section when a task changes and applies a section edited in
the file back to the tasks. The rendering is a fixed point, so the two never loop.

## Status

Each daemon reports a heartbeat to `kortex.sync_status` (device, vault path, version, state, last sync,
errors, pending work). The web app's settings show it per device.
