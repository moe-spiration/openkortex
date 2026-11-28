---
title: Vault format
description: The folder layout, file names and the YAML frontmatter of every Markdown file in the vault.
---

# Vault format

The vault is a folder of Markdown files with YAML frontmatter. Any tool can read and write it; the Markdown
sync maps it to the database.

## Folders

| Folder | Type of new files |
| --- | --- |
| `00_Inbox/` | `note` (the organizer files them) |
| `10_Notes/` | `note` |
| `10_Notes/Daily/` | `daily_note`, one file per day: `YYYY-MM-DD.md` |
| `20_Meetings/` | `meeting` |
| `30_Clippings/` | clippings; typed sub-folders such as `Movies`, `Products`, `Places`, `Inspiration`, `Sessions` |
| `40_AI_Memories/` | `ai_chat`; sub-folders `Prompts`, `Snippets` |
| `50_Recipes/` | `recipe` |
| `60_Documents/` | documents; sub-folders `Books`, `Receipts` |
| `70_Objects/<Type>/` | domain objects: `People`, `Projects`, `Organizations`, `Concepts`, `Tools`, `Assets`, `Goals` |
| `90_Digests/` | `digest` |
| any other folder | `note`, unless the frontmatter says otherwise |
| `.kortex/` | the sync's state, lock and trash; not content |

File names are the entry's slug: `<slug>.md`. Agent memories are named `YYYY-MM-DD_topic-slug.md`.

## Frontmatter

```yaml
---
id: 7d1f2c3e-…                  # written once by the sync; do not change
title: Dune
type: book
source_platform: manual
source_ref: https://www.goodreads.com/book/show/…   # source_url
folder_path: 60_Documents/Books
parent_item_id: null            # set on sub-pages
icon: book
cover_image: https://…          # cover_image_url
cluster: Reading                # cluster_name
tags: [books/sci-fi, favorites]
entities: [Frank Herbert]
status: processed               # pipeline state: inbox, processing, processed, error, archived
metadata:
  status: read                  # the type's own lifecycle
  author: Frank Herbert
  rating: 9
created_at: 2026-10-01T09:12:00Z
updated_at: 2026-11-20T18:40:00Z
checksum: 3a5b…                 # local_file_hash, maintained by the sync
---
```

All keys map one to one to columns of `kortex.knowledge_items`, except the renamed ones (`source_ref`,
`cover_image`, `cluster`, `checksum`). Missing keys take the column defaults, so a hand-written file needs
only a title and a body. The body below the frontmatter is `content_md`.

## Conventions inside the body

| Convention | Meaning |
| --- | --- |
| `[[Title]]`, `[[Title\|Alias]]` | a link to another entry; shown as a backlink there |
| `#tag/sub` in tags | hierarchical tags |
| `## Tasks` (or `## Aufgaben`) with `- [ ] …` lines and `<!-- task:<id> -->` markers | the entry's tasks, kept in step with the board |
| `## Flashcards` section | the entry's flashcards |
| `## Where things stand`, `## Open points`, `## My notes` | the sections of a living dossier (person, organization, project) |
| a fenced `mermaid` block | a diagram, drawn by the editor |

Sections that code reads are written in the account's language and read in English and German.

## agents.md

The sync writes `agents.md` into the root of the vault: the agents guide plus the current folder index. It is
not an entry and is overwritten on changes.
