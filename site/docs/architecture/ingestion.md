---
title: Ingestion
description: From a raw capture to a filed, enriched and searchable entry: the API, the queue, adapters, the organizer and the gates.
---

# Ingestion

Ingestion turns a raw capture (a URL, some text or a file) into a finished entry. The logic lives in
`@kortex/ai-core` and is shared by the web server, the Markdown sync and the MCP server.

## Entry points

| Entry | Who uses it | Notes |
| --- | --- | --- |
| `POST /api/ingest` | web app, Windows app, Android app, browser extension, scripts | JSON (`web_clip`, `highlight`, `ai_chat`, `note`) or a multipart file upload; see [Ingest API](../reference/ingest-api.md) |
| inbound mail | the server's mail webhook | one entry per mail, attachments as sub-pages |
| Markdown sync | files written into the vault folder | enrichment of files in configured folders (by default `40_AI_Memories`) |
| MCP `brain_save_item`, `brain_log_agent_memory` | external agents | saved at once; a background sweep enriches them afterwards |

## The request

1. **Auth:** a session cookie (web), a Supabase user JWT (mobile, desktop, MCP) or a personal `kx_` token
   (extension, scripts).
2. **Limits:** the account must be on the access list; a per-user rate limit and the daily AI budget apply.
3. **Source switch:** a type whose source is switched off in the settings is refused.
4. **Dedup:** the capture is checked against existing entries (see [Data model](data-model.md#duplicates)).
   A duplicate is merged and the answer says `duplicate: true`; nothing is queued.
5. **Optimistic row:** the entry is written with status `inbox` and returned at once, so the client can
   show it. An `idempotency_key` from the client makes retries safe.
6. **Job:** a job is written to `kortex.ingest_jobs`. A worker in the web server picks it up.

## The pipeline

```text
RawIngestInput ──► IngestionRegistry.candidates() ──► adapter.extract() ──► ExtractedPayload
      │                 (highest priority first;          (type, Markdown,
      │                  a declining adapter falls         metadata, cover,
      │                  through to the next one)          chunks, file, tasks)
      ▼
  auto-organizer (AI) ──► title, summary, tags, entities, related items, tasks, folder + confidence
      ▼
  chunker ──► embeddings (1536 dims) ──► item_chunks
      ▼
  entry updated (status processed), tasks synced, tags counted, folders created
```

- **Adapters** know one kind of source each: YouTube, podcasts, social shorts, films, recipes, typed
  captures (book, product, place, receipt ...), voice memos, meetings, PDFs, EPUBs, images (vision OCR),
  mail, AI chats, web articles and plain notes. Each has a priority; the first one whose `canHandle()` is
  true and that does not decline wins. How to write one: [Write an ingestion adapter](../plugins/ingestion-adapter.md).
- **The organizer** gets the extracted Markdown plus context (existing folders, tags and objects) and returns
  structured fields. Tags snap to existing ones; projects and goals are matched to existing objects.
- **Placement:** if the item is not manually placed and the organizer's confidence reaches the user's
  threshold, the folder is set. Below it, the target is only proposed in `metadata.placement` and the entry
  waits in the inbox.
- **Never rewritten:** the user's own title and body. The adapter's richer version (for example key
  takeaways) feeds the chunks and `metadata`.

## Failures

A failing model call degrades instead of losing the capture: the entry is saved without enrichment, or
without embeddings, and the warnings are kept in `metadata.ingest`. Failed jobs are retried; after the last
attempt the entry gets status `error` with the reason. Media that would be too expensive for the remaining
daily budget (long transcriptions) is saved without the expensive step.

## Usage

Every model call writes a row to `kortex.ai_usage` with provider, task, model, tokens and an estimated cost.
The daily budget is checked against it.
