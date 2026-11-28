---
title: MCP tools
description: The six tools of the MCP server with their arguments, actions and behavior.
---

# MCP tools

The MCP server has exactly six tools. All results are JSON text; invalid input and "not found" come back as
tool errors with a message the agent can act on. The source of truth is
[packages/mcp-server/src/tools.ts](repo:packages/mcp-server/src/tools.ts).

## brain_search

Hybrid search (meaning and full text, merged by rank). Without a query it lists the newest items that match
the filters. Returns id, title, snippet, folder, tags and metadata per hit.

| Argument | Meaning |
| --- | --- |
| `query` | words or a question; omit to list by filters |
| `type`, `types` | only these item types |
| `status` | the type's lifecycle status, for example `want_to_read`, `to_watch`, `wishlist` |
| `metadata` | exact match on metadata keys, for example `{"author": "Frank Herbert"}` |
| `folder_path` | this folder and its sub-folders |
| `tags` | all of these tags; `ai` also matches `ai/mcp` |
| `remind_due_by` | items whose reminder is due at or before this ISO 8601 time |
| `unread` | the reading queue: clippings and documents not read, skipped or snoozed |
| `source` | file memory: only files of this source, for example `onedrive` |
| `year` | file memory: only files dated in this year |
| `tier` | file memory: at least this index tier (1 name and date, 2 full text, 3 also OCR and a description) |
| `limit` | 1 to 50, default 10 |

While the [file memory](../user/file-memory.md) is on, the answer also carries `files`: matching files of the
user's PC folders with their source reference (`ref`, for example `onedrive:Dokumente/Police.pdf`; the file
stays there), name, kind, description, date, tier, a snippet and `entry_id` when the file already became an
entry. Sensitive files are never listed. With only `source`, `year` or `tier` the tool lists files alone. The
`read` scope sees every file; a `receipts`-only token only files evaluated as a receipt or a case.

## brain_get_item

One item in full: Markdown, metadata, tags, optionally its highlights.

| Argument | Meaning |
| --- | --- |
| `id` | the item id, `"agents.md"` for the agents guide, or a [view](#views) (`today.md`, `topics.md`, `twin.md`) |
| `include_highlights` | also return highlights |

When the item has an original file, the answer also carries `original`: its source reference (`ref`, for
example `vault:60_Documents/2026-11-14 Invoice ACME Television.pdf`), the `source` and `path` inside it, the
file `name`, `mime_type`, `size_bytes` and `in_folder` (whether the sync has confirmed it in the folder). See
[Vault format](vault-format.md).

## brain_save_item

Creates an item, or updates one when `id` is given. Creating never makes a duplicate: the same URL, external
id, content or object title is merged into the existing item, and the answer names the reason.

| Argument | Meaning |
| --- | --- |
| `id` | update this item instead of creating one; only the given fields change |
| `title` | required when creating |
| `content_md` | clean Markdown body without frontmatter; required when creating, replaces the body on update |
| `type` | default `note` |
| `metadata` | type fields, validated against the type; merged key by key, `null` removes a key |
| `folder_path` | target folder, created if missing; setting it makes the placement manual |
| `source_url` | origin URL (http or https) |
| `tags` | tags to set |
| `remind_at` | ISO 8601 time to resurface the item; `null` clears it |
| `section`, `date` | managed section: `content_md` replaces only the `## <section>` part of the note `id`, or of the daily note of `date` (created if missing); calling it again replaces the same section |

Without `folder_path` the item lands in the inbox (or its type's home folder) and the organizer may file it.

## brain_organize

| Action | Arguments | Effect |
| --- | --- | --- |
| `create_folder` | `folder_path` | creates the folder and missing parents |
| `move_item` | `item_id`, `folder_path` | moves the item; the placement becomes manual |
| `add_tags` | `item_id`, `tags` | adds tags (merged, normalized) |
| `snooze` | `item_id`, `date` | sets a reminder so the item resurfaces then |
| `clear_reminder` | `item_id` | removes the reminder |
| `set_read_status` | `item_id`, `read_status` (`unread`, `read`, `skipped`) | reading state of a clipping or document |
| `turn_into_object` | `item_id`, `object_type`, `metadata` | retypes the item into a domain object in `70_Objects/<Type>`; fields are validated strictly, unknown ones are refused |

## brain_log_agent_memory

Records what an agent worked out in a session, as an `ai_chat` item in `40_AI_Memories` named
`YYYY-MM-DD_topic-slug`, tagged `ai/agent-memory` and `agent/<name>`.

| Argument | Meaning |
| --- | --- |
| `agent_name` | who writes, for example `Claude Code` |
| `topic` | short topic; becomes the title and the file name |
| `summary_md` | the summary in Markdown |
| `decisions` | key decisions |
| `next_steps` | open next steps |

## brain_manage_tasks

| Action | Arguments |
| --- | --- |
| `list` | open and in-progress tasks by due date; `include_done`, filters `project_id`, `timeframe`, `exported` |
| `create` | `title`, optional `due_date`, `priority` (`low`, `medium`, `high`, `urgent`), `timeframe` (`today`, `this_week`, `later` or a day), `context`, `project_id` |
| `update` | `task_id` and any of `title`, `priority`, `due_date`, `timeframe`, `context`, `project_id`, `exported`; `null` clears |
| `complete` | `task_id` |

Creating a task whose title matches an open task returns that task instead of a copy.

## Views

Read-only overviews that `brain_get_item` builds on request. They are not stored entries: they cannot be saved,
searched or changed. The agents guide lists the views the user's plugins allow.

| Id | Shows | Needs |
| --- | --- | --- |
| `today.md` | what the Home page shows: due and overdue tasks, due reminders, the Inbox, entries filed in the last 24 hours; this week's twin hints only with `twin` | scope `read` |
| `topics.md` | every [topic page](../user/topics.md) with its state line | scope `read`, plugin Topic pages on |
| `twin.md` | the [digital twin](../user/twin.md) in short: statements with sources and confidence, the user's own notes, this week's hints | scopes `read` and `twin`, plugin Digital twin on |

A view the token or the plugins do not allow answers like a missing item. "Today" and the week of the hints follow `KORTEX_TIMEZONE`, as in the web app.

## Resource

`kortex://agents.md` (`text/markdown`): the agents guide with the vault layout, types, objects and fields,
frontmatter, tool examples and the live folder index. The same content as `brain_get_item` with id
`agents.md`.
