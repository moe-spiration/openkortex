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
| `10_Notes/Decisions/` | `decision` (decision journal) |
| `20_Meetings/` | `meeting` |
| `30_Clippings/` | clippings; typed sub-folders such as `Movies`, `Products`, `Places`, `Inspiration`, `Sessions` |
| `40_AI_Memories/` | `ai_chat`; sub-folders `Prompts`, `Snippets` |
| `50_Recipes/` | `recipe` |
| `60_Documents/` | documents; sub-folders `Books`, `Receipts`, `Cases`, `Files` (folder cards of the [file memory](../user/file-memory.md)) |
| `70_Objects/<Type>/` | domain objects: `People`, `Projects`, `Organizations`, `Concepts`, `Tools`, `Assets`, `Goals` |
| `90_Digests/` | `digest` |
| any other folder | `note`, unless the frontmatter says otherwise |
| `00_Inbox/Dropzone/` | the drop folder: files handed to Kortex; `Doppelt/` (English accounts: `Duplicates/`) keeps copies of files Kortex already has |
| `.kortex/` | the sync's state, lock, trash, the originals index and `settings.json`; not content. `.kortex/plugins/*.json` are your [declarative plugins](../plugins/declarative-plugin.md) (read by the sync, never written) |

File names are the entry's slug: `<slug>.md`. Agent memories are named `YYYY-MM-DD_topic-slug.md`. A filed
document carries the name of its original (see below).

## Originals

The original of an entry (a PDF, image, audio file or mail) lies **next to its `.md` with the same name**, and
the entry embeds it:

```text
60_Documents/2026-11-14 Invoice ACME Television.md    # the entry; its body embeds ![[2026-11-14 Invoice ACME Television.pdf]]
60_Documents/2026-11-14 Invoice ACME Television.pdf   # the original
```

The two stay together: when the `.md` is moved or renamed the original follows, and when the original is
moved or renamed (it is found again by its hash) the entry follows it. A file dropped into the drop folder
is named by the **filing template**, by default `{date} {kind} {counterparty} {subject}`: the document date
(else the arrival date), the kind (invoice, letter, contract ...), the other party and a subject of at most
six words. Names are Windows-safe and at most 120 characters with the extension; a taken name gets ` (2)`.
The template can be changed in the settings (Vault folder card).

## Source references

A file is never named by an absolute path of one computer. Metadata names it by a **source reference**,
`<source>:<path inside the source>`:

| Reference | Meaning |
| --- | --- |
| `vault:60_Documents/2026-11-14 Invoice ACME Television.pdf` | a file in the vault itself |
| `onedrive:Documents/Insurance/Policy.pdf` | a file in another configured source folder |

`vault` is always the vault. Other sources are mapped to a folder per computer in the sync's
`KORTEX_SOURCES` setting (`onedrive=C:\Users\me\OneDrive;nas=\\nas\share`), so a second computer only
needs its own mapping. Paths use forward slashes and may not contain `.` or `..` segments. The parser and
resolver live in `@kortex/db` (`source-ref.ts`) and are shared by web, mobile, MCP and the sync.

## Metadata keys of the folder

| Key | Content |
| --- | --- |
| `metadata.original` | `{ ref, hash, size_bytes, mime_type, confirmed_at, placed_by }`: the original next to the entry; `confirmed_at` is set once the sync found the same bytes in the folder as in Storage; `placed_by` (`dropzone`, `sync`, `cleanup`) marks a file Kortex put there itself (only such a file follows its entry); `missing_since` is set when the file disappeared from the folder |
| `metadata.original_name` | the file name the original arrived with |
| `metadata.filing_hint` | what the organizer recognized for the name: `document_date`, `kind`, `counterparty`, `subject` |
| `metadata.filing` | the last filing step: `{ state, from, to, at, by }` |
| `metadata.duplicates` | copies of the same file kept in `Doppelt/`: `[{ ref, name, at, state }]` |

All of them live in the frontmatter, so the folder alone carries them.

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
| `## Highlights` with `- > quote · p. 12 <!-- highlight:<id> -->` lines | the entry's highlights from the reader, kept in step with the highlight index; a note to a highlight is the indented line below it |
| `## Where things stand`, `## Open points`, `## My notes` | the sections of a living dossier (person, organization, project) |
| a fenced `mermaid` block | a diagram, drawn by the editor |

Sections that code reads are written in the account's language and read in English and German.

## `.kortex/settings.json`

The sync mirrors the account's settings into `.kortex/settings.json` (language, accent, theme, organizer
switches and threshold, taxonomy, connectors, AI routing, budget, habits, vault options, plugins). It holds no
keys or tokens. Together with the Markdown files and the originals it makes the folder a complete copy of the
account.

## agents.md

The sync writes `agents.md` into the root of the vault: the agents guide plus the current folder index. It is
not an entry and is overwritten on changes.
