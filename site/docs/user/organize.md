---
title: Organize
description: How the inbox files entries, how to steer it, and how folders, tags, objects and the archive work.
---

# Organize

You do not have to organize anything. The AI files what it is sure about and leaves the rest for a quick
look. This page shows how to steer it when you want to.

## The inbox

Every new capture arrives in the **Inbox**. While the pipeline works on it, the entry shows its progress
(reading, summarizing, filing). Then one of two things happens:

- **Filed automatically:** the organizer was confident enough. The entry moves to its folder, with tags
  and a summary, and leaves the inbox.
- **Waiting for review:** the organizer was unsure. The entry stays in the inbox under *To review*, with the
  folder it proposes.

Work through the inbox with the keyboard: `J` and `K` move between entries, `Enter` accepts the proposal,
`E` picks another target folder, `T` edits tags, `O` turns the entry into an object, `X` archives and
`Backspace` deletes.

## How sure is sure enough

Settings, Behavior, **File automatically**:

| Choice | Files on its own from |
| --- | --- |
| Generous | 50 % confidence |
| Balanced (default) | 70 % confidence |
| Cautious | 85 % confidence |
| Always review | never; everything waits in the inbox |

Two more switches sit next to it: **Tag automatically** (hierarchical tags for new entries) and
**Auto-clustering** (bundles similar entries into clusters).

## Folders

Create folders and sub-folders wherever you like, in the vault tree of the sidebar or in the Markdown folder
on your computer. Move an entry by dragging it or with the target menu.

> **Note:** An entry you placed yourself is marked as a manual placement. From then on the AI never moves
> it, whatever it would propose. This also holds for files you create outside `00_Inbox` in the Markdown
> folder.

## Tags

Tags are hierarchical: `fitness/running` is a child of `fitness`, and filtering by `fitness` includes it.
The AI reuses tags you already have before it invents new ones. The **Hashtags** view lists every tag with
its count.

## Sensitive folders and tags

Mark a folder as sensitive with the switch on its folder page, or a tag with the lock in the **Hashtags**
view. A sensitive folder covers its sub-folders, a sensitive tag its subtags. Entries there:

- are never sent to an AI model: no summary, no tags, no text recognition; a capture is kept as saved,
- get no search vectors (marking drops the existing ones), so the agent and related entries do not find them,
- stay out of the briefing, the digests (reminders included), radar and the impulses on Home,
- get the same treatment when they arrive through the Markdown folder or from an MCP agent.

If OpenKortex cannot read the marks for a moment, it runs no AI on your entries rather than risk sending a
sensitive one.

The entries themselves, their files in the vault and your own full-text search stay as they are. Unmarking
lets the AI work on new captures there again; the search vectors that were dropped do not come back on their
own.

## Objects

People, projects, organizations, topics (`concept`), tools, assets and goals are **objects**: entries in
`70_Objects/<Type>/` with typed fields. You can create one directly, or turn any entry into one (`O` in the
inbox, or from the entry's menu). The pipeline also recognizes people and organizations mentioned in your
captures and links them.

People, organizations and projects are **living dossiers**. The agent keeps two sections current:
*Where things stand* and *Open points*. A third section, *My notes*, is never touched by the agent. From
the dossier you can update it, create a briefing or draft a mail.

Topics are **[topic pages](topics.md)**: new entries that fit are collected on their own and the agent keeps the
state, what is new, contradictions and open questions current. Decisions have their own
[journal](decisions.md) with follow-ups.

## Favorites, archive and delete

- **Favorites** pin entries to the sidebar.
- **Archive** takes an entry out of every list and out of the Markdown folder, without deleting it. The
  Archive view brings it back.
- **Delete** removes it. Its file in the Markdown folder is moved into the vault's trash folder
  (`.kortex/trash/`), not erased.

## Duplicates

The same link, video, book, file or object never becomes two entries; a second capture is merged into the
first. When the AI only suspects that two entries mean the same thing (similar content), it suggests a merge
instead of doing it.
