---
title: Find and ask
description: Search by words and by meaning, the command palette, the copilot with sources, graph, flashcards and insights.
---

# Find and ask

## Search

Search combines two methods: **full text** (the words you type, weighted by title, tags and body) and
**meaning** (embeddings: entries about the same thing, even in other words or another language). The
results of both are merged into one list. Filters narrow it by type, folder or tag. Without an AI key for
embeddings, search falls back to full text.

## Command palette

`Ctrl+K` opens the palette from anywhere. It finds entries, jumps to views (Inbox, Tasks, Journal, Graph,
Settings ...) and runs actions (new note, record a voice note, switch the theme). If what you typed is a
question, the palette hands it to the agent.

## Ask your knowledge

Switch the Orbit bar to *Ask* (`Tab`) and ask in plain language. The copilot searches your vault, reads the
entries that fit and answers with numbered sources you can open. It can ask about:

- the **open note** (what does this article say about pricing?),
- a **folder** or cluster (what did I collect about running shoes?),
- the **whole vault** (what did I decide about sync conflicts last month?).

The copilot works only on your vault; it does not search the web. When it should change something, it
proposes the change first (see [Agent](agent.md)).

## Graph

The **Graph** shows every entry and object as a node and every link, backlink and AI relation as an edge.
Press `/` to search for a node; click one to open it.

## Flashcards

Turn any note into flashcards (from the Orbit bar on the open note). The **Cards** view shows the cards that
are due across all notes, with spaced repetition: rate each card *again*, *hard*, *good* or *easy*. The
cards also live in the note as a Markdown section, so an edit in the file updates them.

## Insights

**Insights** sums up your vault over a week, month or longer: what you captured, from which sources, which
themes grew, and a few suggestions drawn from it.

## Rediscover

The daily stack on **Today** brings back older entries worth a second look. Open one (`O`), put it off
(`S`) or turn it into a flashcard (`F`).
