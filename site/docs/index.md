---
title: OpenKortex documentation
description: How OpenKortex works, how to use it, how to install it and how to build on it.
---

# OpenKortex documentation

OpenKortex is an AI-native second brain you host yourself. You drop anything into one inbox: thoughts,
links, articles, PDFs, books, videos, podcasts, recipes, photos, voice memos, meetings and chats with AI
assistants. Background pipelines transcribe, summarize, tag and connect it. Your AI agents read and write
the same knowledge over MCP. And all of it lives as plain Markdown files that you can open, move or take
elsewhere at any time.

> **Tip:** The [live demo](/home) runs the whole web app in your browser with sample data. No account, no
> server, no AI. It is the quickest way to see what these pages describe.

## Find your way

| You want to | Start here |
| --- | --- |
| Understand the ideas behind it | [Core concepts](concepts.md) |
| Use it day to day | [First steps](user/first-steps.md), then [Capture](user/capture.md) |
| Install it on your own server | [Self-hosting](install/index.md) |
| Connect Claude or another agent | [Connect AI agents](install/agents.md) |
| Understand how it is built | [Architecture overview](architecture/overview.md) |
| Change the code | [Development setup](develop/setup.md) |
| Add a source, a type or a plugin | [Extend OpenKortex](plugins/index.md) |
| Look up a tool, an API field or a file format | [Reference](reference/mcp-tools.md) |

## The system in one picture

```text
  Web app      Windows app     Android app     Browser extension
     │              │               │                 │
     └──────────────┴───────┬───────┴─────────────────┘
                            ▼
              Your OpenKortex server (Docker Compose)
          web app + API · AI pipelines · Postgres + pgvector
                 │                              │
                 ▼                              ▼
       Markdown folder (*.md)          MCP server for AI agents
       two-way sync, Obsidian-ready    search · read · save · organize
```

Every app talks to the same server. The server stores each entry once, as Markdown with YAML frontmatter,
and mirrors it to a folder on your computer. There is no OpenKortex cloud: it runs where you install it and
only calls the AI providers you give a key to.

## About these pages

The pages live as Markdown in the repository under [site/docs](repo:site/docs/) and are built into this
website, so they change together with the code. Each page has an edit link at the bottom. Pages marked
**planned** describe something that is not built yet.

The application itself speaks English and German. The documentation is English for now.
