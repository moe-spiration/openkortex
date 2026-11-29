---
title: Topic pages
description: Topics that keep themselves current: new entries are collected by meaning and tags, and the agent updates the state, what is new, contradictions and open questions at most once a day.
---

# Topic pages

A **topic** is an object of the type `concept`, shown as *Topic* in the apps (`70_Objects/Concepts/` in the
vault). With the plugin **Topic pages** on (Settings > Plugins, on by default) every topic is a page that keeps
itself current.

## What happens on its own

When a new entry has been processed, OpenKortex checks whether it fits one of your topics:

- **by meaning**: the entry's text is close to the topic's text (embedding proximity), or
- **by tags**: the entry carries a tag below one of the topic's tags (`ai/mcp` for a topic tagged `ai`), or a
  tag segment equal to the topic's title.

A fitting entry is noted as *new* on the topic. Once a day at most, the agent then updates the topic page as a
background job within the plugin's share of the AI budget. It writes four sections:

| Section | Content |
| --- | --- |
| **Current state** | what is known now, in a few sentences |
| **New since last time** | one line per new entry, with a `[[link]]` to it |
| **Contradictions** | where sources disagree |
| **Open questions** | what is still unclear |

A fifth section, **My notes**, belongs to you. The agent never writes there. Headings are written in your
language (German: *Stand*, *Neu seit letztem Mal*, *Widersprüche*, *Offene Fragen*, *Eigene Notizen*) and read in
both, so the page looks the same in the vault and in Obsidian.

The panel **Topic page** in the entry shows how many entries belong to the topic and how many are new. **Update
topic** (or `/topic` in the Orbit bar) asks the agent to bring the page up to date right away.

## “Doesn't belong”

Each entry in the panel has a **Doesn't belong** button. It takes the entry off the topic, removes its lines from
the agent's sections (your own notes stay as they are) and never assigns it to this topic again. Every exclusion
makes the assignment of that topic a little stricter: after a few, a tag alone is no longer enough, the entry
also has to be close in meaning.

## Rules

- Only you create topics. The agent may suggest a topic in an answer, but it does not create one.
- Entries in sensitive folders or with sensitive tags never feed a topic
  (see [Organize](organize.md#sensitive-folders-and-tags)).
- The list of linked, new and excluded entries is stored in the topic's properties (`metadata.topic`); the
  content stays plain Markdown.
- Switching the plugin off stops the collecting and the updates. Your topics and their pages stay.

Agents connected over MCP find the sections in the agents guide and are told to leave *My notes* alone.
