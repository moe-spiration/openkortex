---
title: Core concepts
description: Entries, the inbox, folders, types, objects, tags, links and the AI pipeline in a few minutes.
---

# Core concepts

A few ideas carry the whole system. Once they are clear, every screen and every API makes sense.

## Fire and forget

Capturing must cost no thought. You drop something in from wherever you are (browser, phone, desktop,
mail, an agent) and leave. Sorting, summarizing and linking happen afterwards, in the background. The
second principle is **zero setup by default, full control by choice**: everything works without
configuring anything, and everything the AI decides can be overruled by hand.

## Entries

Everything you keep is an **entry** (in the code: a knowledge item). An entry has a title, a Markdown body,
a type, a folder, tags and metadata. It is stored once in the database and mirrored as one `.md` file.
Entries can have sub-pages (a mail with its attachments, a book with its chapters), highlights (marked
passages of a web page) and tasks (action items pulled out of the text).

## The inbox

New captures land in the **Inbox** (`00_Inbox`). The AI pipeline reads each one, writes a summary, picks
tags, extracts people, projects and tasks, and proposes a folder. When it is sure enough, it files the
entry right away. When it is not, the entry waits in the inbox with the proposed folder until you confirm
it. How sure "sure enough" is can be set (see [Settings](user/settings.md)).

## Folders and the vault

All entries together form the **vault**: a tree of folders that is the same in the app and on disk. A fresh
vault starts with numbered system folders:

| Folder | Holds |
| --- | --- |
| `00_Inbox` | new, not yet sorted captures |
| `10_Notes` | your notes; `10_Notes/Daily` holds one journal page per day |
| `20_Meetings` | meeting notes and transcripts |
| `30_Clippings` | web pages, videos, products, places, inspiration |
| `40_AI_Memories` | chats with AI assistants, agent memories, prompts, snippets |
| `50_Recipes` | recipes |
| `60_Documents` | PDFs, books, receipts and other documents |
| `70_Objects` | people, projects, organizations and the other domain objects |
| `90_Digests` | weekly digests |

Below these you create any folders and sub-folders you like.

**Manual placement wins.** When you put an entry into a folder yourself, it is marked as manually placed,
and the AI organizer never moves it again. Only entries that arrived through the inbox are filed by the AI.

## Types

Every entry has a **type**: note, article, video, podcast, book, recipe, voice memo, meeting, AI chat,
receipt, place, product and more. The type decides how a capture is read (a YouTube link is transcribed, a
recipe gets ingredients and steps, a receipt gets amount and date), which folder it goes to and which
fields its metadata has. All types are defined in one registry, see [Data model](architecture/data-model.md).

## Objects

Seven types are **domain objects**: `person`, `project`, `organization`, `concept`, `tool`, `asset` and
`goal`. They live in `70_Objects/<Type>/` and are ordinary Markdown files whose fields sit in the
frontmatter. People, organizations and projects are **living dossiers**: the agent keeps a "Where things
stand" and an "Open points" section up to date, while a "My notes" section is yours alone. There are no
extra tables for objects; the Markdown file is the object.

## Tags and links

Tags are hierarchical text (`fitness/running`, `ai/mcp`); a search for `ai` also finds `ai/mcp`. Entries
link to each other with `[[Wiki links]]`, and every entry shows the entries that link to it (backlinks).
The AI adds related entries on its own. The graph view draws all of it.

## Markdown stays the truth you can carry

Whatever you write is stored as clean Markdown with YAML frontmatter. The Markdown sync keeps a local
folder in step with the server in both directions, so you can open the vault in Obsidian, VS Code or any
editor, put it under Git, or move it to another server. Switch OpenKortex off and the folder still works.

## The AI pipeline

```text
capture ──► adapter (reads the source) ──► organizer (summary, tags, entities, tasks, folder)
        ──► chunks + embeddings (search by meaning) ──► entry updated, file synced
```

Which model does which task is chosen per task in the settings; nothing is fixed in the code. Without any
AI key, capturing and writing still work; summaries, search by meaning and the copilot do not. Details:
[Ingestion](architecture/ingestion.md) and [AI routing](architecture/ai-routing.md).

## Agents

Two kinds of agents work with the vault:

- **The built-in agent** in the web app answers questions with sources, runs jobs in the background and
  carries out standing orders ("every morning at 6, ..."). It proposes changes and only applies them when
  you allow it. See [Agent](user/agent.md).
- **External agents** such as Claude connect over the MCP server with six tools: search, read, save,
  organize, tasks and memory. See [Connect AI agents](install/agents.md).
