---
title: Write
description: The block editor, wiki links, backlinks, sub-pages, covers and the AI actions on a note.
---

# Write

Every entry opens in a block editor that stores plain Markdown.

## The editor

- Type `/` for block commands: headings, lists, to-dos, quotes, code, tables, images, dividers and more.
- Markdown shortcuts work as you type (`#`, `-`, `1.`, `>`, three backticks).
- Paste a link or an image; drop a file to attach it.
- Diagrams written as Mermaid code blocks are drawn in place.

Whatever you write is saved as clean Markdown with YAML frontmatter, so it reads the same in the app, in
the Markdown folder and in any other editor.

## Links and backlinks

Write `[[` or `@` and the name of another entry to link it. The link stays a plain `[[Wiki link]]` (or
`[[Target|Alias]]`) in the file. When you ask about a note, the entries it links to are read as context too.
Every entry shows, at its foot, the entries that link to it and the ones the AI found related. The
**Graph** draws the whole network: entries, objects and how they connect.

## Sub-pages and covers

An entry can hold sub-pages (a book its chapters, a mail its attachments, a project its notes). Long lists
show a cover image per entry; the cover comes from the source (an article's image), from a theme pack, or
from your own picture.

## Tasks inside notes

The pipeline pulls tasks out of voice memos, meetings, mails and notes. They appear on the **Tasks** board
and, in the entry they came from, as a `## Tasks` section of checklist lines. The two stay in step: tick a
line in the note (in the app or in the Markdown file) and the task is done on the board, and the other way
round. See [Tasks and journal](tasks-and-journal.md).

## AI on a note

From the Orbit bar or the editor you can ask the AI to work on the open entry:

| Action | Result |
| --- | --- |
| Rewrite | the text in better shape, or following your own instruction |
| Summarize | a short summary |
| Outline | the structure as a list |
| Tasks | tasks found in the text, added to the board |
| Flashcards | question and answer cards for spaced repetition |

You can also select a passage and give your own instruction. Changes the AI makes to an existing entry can
be undone.

## The scratchpad

A quick place for loose text that is not yet a note: open it from the title bar or the Orbit bar. Turn its
content into a note when it is worth keeping.
