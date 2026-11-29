---
title: Ingest API
description: POST /api/ingest: authentication, the four JSON kinds, file uploads, the answer and the errors.
---

# Ingest API

`POST /api/ingest` is how every app and script sends a capture. The schemas are in
`apps/web/src/server/ingest/contract.ts`; the browser extension's client in `apps/extension/src/lib/api.ts`
is tested against the route.

## Authentication

```http
POST https://kortex.example.com/api/ingest
Authorization: Bearer kx_…
Content-Type: application/json
```

Use a personal token (Settings, Connectors, Personal API tokens), a Supabase user JWT, or the session cookie
of the web app. `GET /api/ingest` with the same header answers `200` and serves as a connection test;
`GET /api/ingest?item_id=<id>` returns the state of one item.

## JSON kinds

Every JSON body has a `kind`. All kinds accept `client` (`{ name, version }`), `captured_at` (ISO 8601),
`summary_level` (`concise` or `detailed`) and an `idempotency_key` (8 to 128 characters, one per capture,
reused by every retry).

### note

```json
{ "kind": "note", "content_md": "Call the bank about the card", "tags": ["finance"] }
```

| Field | Meaning |
| --- | --- |
| `content_md` | the text, required |
| `title` | optional; otherwise taken from the text |
| `folder_path` | optional; set means manual placement, absent means the organizer files it |
| `tags` | without `#` |
| `type_hint` | any item type, for example `recipe` |

### web_clip

| Field | Meaning |
| --- | --- |
| `url`, `title` | required |
| `description`, `image_url`, `site_name` | what the client saw on the page |
| `note` | your note, placed above the clipped content |
| `folder_path`, `tags`, `type_hint` | as for `note` |
| `transcript` | a transcript the client already has (`text`, `lang`, `source`, optional timed `segments`) |
| `media` | what the client knows about a video or podcast (`kind`, `provider`, `duration_sec`, `channel`, `published_at`) |

The same URL is never saved twice; a second clip is merged into the first.

### highlight

| Field | Meaning |
| --- | --- |
| `url`, `page_title`, `quote_text` | required |
| `note_text`, `color` | optional |
| `locator` | how to find the passage again: the quote with prefix and suffix, text offsets and a DOM range |

Creates or reuses a bookmark item for the URL and adds the highlight to it.

### ai_chat

| Field | Meaning |
| --- | --- |
| `platform` | `chatgpt` or `claude` |
| `scope` | `chat` (the whole conversation) or `answer` (one answer) |
| `url`, `title`, `content_md`, `message_count` | the conversation as Markdown |
| `folder_path` | always `40_AI_Memories` |
| `tags` | optional |

## File upload

`multipart/form-data` with a `file` (PDF, EPUB, images, audio; up to 50 MB) and optional `folder_path`, `tags`
(comma list or repeated), `title` and `note`. For an image, `type_hint=receipt` reads it as a receipt, and
`purchase=1` also creates an asset from it once it is read (see [Possessions](../user/possessions.md)).

```bash
curl -H "Authorization: Bearer $KORTEX_TOKEN" \
     -F file=@paper.pdf -F tags=research \
     https://kortex.example.com/api/ingest
```

## The answer

```json
{ "ok": true, "item_id": "…", "status": "inbox", "folder_path": "00_Inbox",
  "auto_routed": true, "duplicate": false, "queued": true }
```

`duplicate: true` means the capture was merged into the existing `item_id` and nothing was queued. A queued
item moves to `processing` and then `processed` (or `error`); poll `GET /api/ingest?item_id=` or watch it
over Realtime.

## Errors

Errors look like `{ "ok": false, "error": { "code", "message", "details"? } }`:

| Code | Status | Meaning |
| --- | --- | --- |
| `invalid_request` | 400, 413 | the body does not match a kind, or is too large |
| `unauthorized` | 401, 403 | no or a wrong credential, or the account is not on the access list |
| `rate_limited` | 429 | too many requests, or the daily AI budget is used up |
| `not_configured` | 503 | the server misses a required setting |
| `server_error` | 500 | something else went wrong |

Requests from browser extensions (`chrome-extension://`, `moz-extension://`) get CORS headers.
