---
title: The Markdown folder
description: Your vault as a folder of .md files on your computer, kept in sync both ways; Obsidian, Git and editors welcome.
---

# The Markdown folder

Every entry exists as a Markdown file. The **Markdown sync** keeps a folder on your computer and the server
in step, in both directions:

- something you capture anywhere appears as a file within seconds;
- a file you write, edit, move or delete in the folder changes the entry on the server.

## Set it up

On Windows the app runs the sync for you: connect the app to your account (Settings, Connectors, Windows
app), then choose the folder under Settings, Vault folder. The web app's settings show whether the sync is
online, when it last ran and on which devices. On other systems, or on a server, the sync runs as a small
service; see [Markdown sync](../architecture/sync.md).

## What a file looks like

```markdown
---
id: 4f0c…
title: Pricing call with the agency
type: meeting
tags: [work/agency, pricing]
status: processed
summary: Agreed on a fixed price for phase one …
---

# Pricing call with the agency

…your notes…

## Tasks

- [ ] Send the signed offer · Due: 2026-12-05 <!-- task:… -->
```

The full format is in [Vault format](../reference/vault-format.md).

## Rules worth knowing

- **New files** get an id written into their frontmatter once. The type follows from the folder
  (`70_Objects/People` is a person, `10_Notes/Daily` a journal page, `50_Recipes` a recipe ...).
- **Files in the root** of the folder are moved into `00_Inbox`.
- **Moving a file** or creating it outside the inbox counts as manual placement: the AI will not move it.
- **Deleting a file** archives its entry on the server (the Archive view brings it back).
- **Deleting in an app:** when an entry is deleted in an app, the sync moves its file into `.kortex/trash/` in the
  vault instead of erasing it. If the vault folder itself disappears, nothing is deleted on the server, and
  more than 50 deletions at once are held back.
- **Broken frontmatter**: the file is skipped and never overwritten; fix it and it syncs again.
- **Both sides changed** (for example while offline): the newer change wins, and the other version is
  kept next to the file as `<name>.conflict-<time>.md`. Conflict copies stay local and are never synced.
- **Archived entries** are not written to the folder.
- Dot-folders (`.obsidian`, `.git`, `.trash`) and non-Markdown files are ignored.

## Drop folder

Files you put into the drop folder (`00_Inbox/Dropzone/`: PDFs, images, audio, mails) are taken into the
inbox and processed like any other capture. Then the **filing assistant** puts the file away:

- It renames the file after the filing template, for example `2026-11-14 Invoice ACME Television.pdf`, and
  moves it next to its entry, which gets the same name. The old name is kept in the entry.
- When Kortex is not sure where the file belongs (below the organizer's auto-place threshold), the file
  stays in the drop folder and the web app asks **Where to?**.
- Home shows **Filed** (the last days) with every step ("filed from ... to ..."), each with **Undo**: the file goes
  back into the drop folder under its old name.
- A file Kortex already has is not imported twice. The copy goes to `Doppelt/` (English accounts:
  `Duplicates/`) and is listed on Home; it is deleted only when you click delete, and even then it goes to
  `.kortex/trash/`.

Nothing is overwritten or deleted on its own.

## Originals

Originals live in the folder, next to their entries (see [Vault format](../reference/vault-format.md)).
Something you upload on the phone or the web, or that arrives by mail, is fetched into the folder by the sync
(for entries of the last 30 days; older ones with the cleanup helper, see
[Markdown sync](../architecture/sync.md)). It lands next to the entry's file and takes its name; the entry
itself is never renamed or moved for it. The server keeps a copy until the sync has confirmed the same file in
the folder; after that its copy is only a **display cache** for the apps: the originals of the last 30 days
plus the ones opened recently, up to a size limit (Settings, Vault folder; it can be switched off). If a file
disappears from the folder, the server keeps its copy.
An older original that you open on the phone is fetched from your computer the next time the sync runs.

## Export as a folder

Settings, Vault folder, **Export as folder** downloads a zip in the vault format: every entry as Markdown, the
originals next to them (up to 100 MB of originals), and `.kortex/settings.json`. `.kortex/export.json` lists
what was left out and why (size limit, only on your computer, name taken). Opened as a vault folder it can
rebuild an account; the vault folder itself always has every original.

## `agents.md`

The sync writes an `agents.md` into the root of the folder: a guide for AI agents that open the vault
directly (Claude Code, Cursor and others), with the folder layout, the types and the current folder index.
It is rewritten when the folder changes; edits to it are overwritten.

## Use it with other tools

- **Obsidian:** open the folder as a vault. Wiki links, tags and frontmatter work as they are.
- **Git:** put the folder under version control for a full history.
- **Any editor or script:** the files are plain text.
