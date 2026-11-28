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

Files you put into the drop folder (PDFs, images, audio, mails) are taken into the inbox and processed like
any other capture.

## `agents.md`

The sync writes an `agents.md` into the root of the folder: a guide for AI agents that open the vault
directly (Claude Code, Cursor and others), with the folder layout, the types and the current folder index.
It is rewritten when the folder changes; edits to it are overwritten.

## Use it with other tools

- **Obsidian:** open the folder as a vault. Wiki links, tags and frontmatter work as they are.
- **Git:** put the folder under version control for a full history.
- **Any editor or script:** the files are plain text.
