---
title: File memory
description: OpenKortex knows the files in folders on your PC (OneDrive, Google Drive, Dropbox, a NAS), finds them in search and the copilot, keeps a card per folder and proposes tidy names, without ever changing a file on its own.
---

# File memory

Most of what you know already lies in files: policies, contracts, scans, photos. The file memory lets OpenKortex
know these files **where they are**. Nothing is copied into the vault and nothing in your folders is changed on
its own: the sync app on the PC reads the folders, and only what you allow reaches the server.

Two plugins work together (Settings > Plugins and Connectors):

- **Local folders** (connector): which folders of the PC Kortex may read, and which of them are sensitive.
- **File memory** (plugin, needs Local folders): how deeply each folder is indexed, the night window for the
  expensive work and its share of the daily AI budget.

Both are off until you switch them on.

## Set up the folders

On the PC, the sync app (md-sync, part of the Windows app) knows the folders by a short **source id**. Set them in
the environment variable `KORTEX_SOURCES`, one `id=path` pair per source, separated by `;`:

```
KORTEX_SOURCES=onedrive=C:\Users\you\OneDrive;nas=\\nas\share
```

A file is then addressed source-relatively, for example `onedrive:Dokumente/Versicherungen/Police.pdf`. The same
reference works on every PC that sets the same source id, whatever the absolute path there.

The scan runs every 30 minutes (`KORTEX_SYNC_FILES_MINUTES`, at least 5) while the sync app runs; type `files` in
its console to start a pass at once. `KORTEX_SYNC_FILES=0` switches the scan off on one PC.

## Index tiers

Each folder gets a tier (Settings > Plugins > File memory > **Index tier per folder**, for example
`onedrive:Dokumente/Versicherungen = 3`). A sub-folder inherits the tier of the closest folder with a rule.

| Tier | What OpenKortex knows | Cost |
| --- | --- | --- |
| 0 | nothing, the folder is ignored | none |
| 1 | name, path, type, size, date; photos also camera and date taken (EXIF) | none |
| 2 | also the full text (PDF, Office, text files), found by meaning and words | embeddings |
| 3 | also OCR of scans and images, a short description and a kind (contract, policy, receipt ...) | vision model, at night |

The default is tier 1. Tier 3 runs only in the night window (**Night work from / until**) and within the plugin's
budget share; a file you ask about can be evaluated at any time.

Protected by default:

- **Sensitive folders** (Local folders > Sensitive folders, for example `onedrive:Gesundheit`; `onedrive/Gesundheit`
  means the same) never go above tier 1: only name and date reach the server, never content, and such files never
  reach a model (copilot, MCP), a folder card or an entry. Saving refuses a line that names no source folder; if a
  stored line is broken, the scan treats every source as sensitive until it is fixed.
- **Online-only files** (OneDrive "Files On-Demand" placeholders) are not downloaded: they stay at tier 1 until
  they are on the PC. The scan reads content only when the file's bytes are on the disk, so it does not trigger a
  download.
- **Data and secrets** stay at tier 1 unless a folder rule says otherwise: JSON, XML, HTML, logs, mails, CSV,
  files with secret-looking names (`.env`, private keys) and software project folders (`package.json`, `.git`,
  `.sln`).

The scan is incremental and resumable: an unchanged file is not read again, and a pass that stops continues
where it left off. A file that disappears from a folder leaves the index only after a complete pass over that
source; when a pass would remove many rows at once (or saw nothing), a second pass has to agree first. A source
that is not reachable (an unplugged drive) keeps its rows.

## Find files

The search lists files next to your entries:

- **Web and Windows:** the command palette shows a **Files** group with the folder, kind and date.
- **Android:** the Library search shows **Files on your computer** under the entries.
- **Copilot:** in brain mode the copilot also cites up to three matching files (never sensitive ones).
- **MCP:** `brain_search` returns `files` next to `results`; `source`, `year` and `tier` filter them. See
  [MCP tools](../reference/mcp-tools.md).

## From file to entry

Opening a file hit, or copilot answers that cite it three times, make the file an **entry**: a note
in the vault with the file's text, its kind and description, and a link to the original (`original.ref`). The
file stays where it is. If the same file was already captured (same content hash), the entries are merged
instead of duplicated.

## Folder cards

For every folder with tier-2 files OpenKortex keeps a **folder card**, an entry of the type `folder_card` under
`60_Documents/Files/<source>/<path>.md`: what lies there, the kinds of documents and the newest files. The sync
app rewrites a card when the folder changes. The section **My notes** belongs to you and is never overwritten.

## Dropped files go next to related files

A file you drop into the dropzone (`00_Inbox/Dropzone`) is normally filed next to its entry in the vault. With
the file memory on, OpenKortex first looks for **related files** in your source folders (same counterparty,
kind or subject) and proposes the folder that holds most of them:

- If it is at least as sure as the organizer's auto-place threshold, the file goes there, renamed after
  your filing template, for example `onedrive:Dokumente/Versicherungen/2026-11-14 Police HUK Hausrat.pdf`. The
  entry stays in the vault and points to it (`original.ref`).
- Below the threshold the file waits in the dropzone and the entry asks **Where to?** with two answers:
  **File here** (the vault type folder, as before) and **Next to related files** (the proposed folder).

Only the dropped file moves. Files already in your folders are never renamed, moved or overwritten; a taken name
gets ` (2)`. Sensitive folders are never proposed. **Undo** moves the file back into the dropzone. Without related
files (at least two in one folder) nothing changes.

## Tidy up (proposals only)

Type `/files` (German `/dateien`) in the Orbit bar, or ask the copilot to tidy a folder. The skill **Tidy up
files** proposes clearer names and places, for example `2024-03-01 Police HUK Hausrat.pdf`. Each proposal waits
for your OK; nothing moves before that.

After your OK the sync app does the rename on its next pass, inside the same source folder, and **never
overwrites** an existing file (then the order fails and says so). An order applies only to the file as it was
proposed: if it was moved or changed since, or the order is older than 7 days, nothing happens. Every confirmed order can be undone: before it
ran it is withdrawn, after it ran the reverse rename is ordered.

## Off

With the plugin off, no files appear in search or the copilot and the scan stops. The index and the folder cards
stay; switching it on again continues from there.
