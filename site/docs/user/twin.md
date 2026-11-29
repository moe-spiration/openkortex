---
title: Digital twin
description: Pages about you under 40_AI_Memories/Twin, every statement with sources and confidence, and at most three hints a week. Off by default.
---

# Digital twin

The **digital twin** is a small set of pages in which OpenKortex writes down what it has learned about you from
your own entries: who you are, what you keep working on, how you think and what changed. Every statement names
its sources and how sure the twin is. The plugin **Digital twin** (Settings > Plugins) is **off by default**; it
spends AI budget and only runs once you switch it on.

## The pages

The pages live in `40_AI_Memories/Twin/` as ordinary Markdown entries:

| Page | Holds |
| --- | --- |
| Profile | roles, values and what matters to you now; also this week's hints |
| Topics | the topics you keep coming back to and where each stands |
| Ways of thinking | how you think and decide: patterns, preferences, recurring assumptions |
| Evolution | what changed over the last weeks and months |
| Exclusions | what the twin must never use |

Each statement is one line in the section **What the twin sees**, for example
`Prefers short written plans (Sources: [[Plan A]] · Confidence: high)`. A statement without a source is never
written. Confidence is `high`, `medium` or `low`; high needs several sources. There are no scores.

## You win

- **Change a line** and the twin keeps your version.
- **Delete a line** and the twin never writes that statement again.
- **My notes** on every page is yours alone; the twin reads it and never writes it.
- **Exclusions:** write topics, words or `[[entries]]` into **Do not use** on the Exclusions page. Statements and
  hints that touch them are dropped, whatever the model proposes.
- Entries marked sensitive are never read for the twin.

## When it updates

Once a week, on the digest day, a background agent job brings the pages up to date within the plugin's share of
the daily AI budget. You can also run it yourself with `/twin` in the Orbit bar (web and Windows). The change is
logged in the agent's history and can be undone there.

## Hints

The twin gives **at most three hints a week**, each with its sources:

| Kind | Example |
| --- | --- |
| Connection | two entries that touch the same question without linking to each other |
| Blind spot | something you mention often but never act on |
| Goals and activity | where your goals and what you actually do drift apart (only with a goals connector) |
| Lesson from a decision | what a [decision](decisions.md) review taught you |

Hints show on the Home page (web and Windows) with **Helpful** and **Not helpful**. Your votes are stored; a kind
you keep rating as not helpful stops appearing. Hints are never pushed as notifications. On Android and in the
vault they are in the section **Hints this week** of the Profile page.

While the twin is on, it replaces the impulses (Recommendations) of Insights.

## Graph

The graph view has a **Twin** button while the plugin is on: it puts the twin pages in the middle and shows
the entries they draw on around them (`/graph?center=twin`).

## Agents

Over MCP the twin is only visible to a token with the scope `twin` (see [MCP scopes](../architecture/mcp-scopes.md));
`brain_get_item` with id `twin.md` returns a short read-only summary. Agents never write twin pages.

## Off

With the plugin off there is no weekly job, no `/twin`, no hints and no `twin.md`. The pages stay as plain
Markdown entries; delete them if you no longer want them.
