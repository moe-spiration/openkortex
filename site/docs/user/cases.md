---
title: Cases
description: Matters with a counterparty (a claim, a dispute, an application) as entries with status, deadline and reference number; documents as sub-pages, the deadline as a task proposal.
---

# Cases

A **case** is an entry of the type `case` in `60_Documents/Cases/`: a matter with a counterparty that runs for
a while, such as an insurance claim, a dispute with a landlord or an application at an office. The plugin
**Cases** (Settings > Plugins) is on by default.

## Fields

| Property | Meaning |
| --- | --- |
| `status` | `open`, `waiting` or `closed` |
| `deadline` | the next deadline (`YYYY-MM-DD`) |
| `counterparty` | who the matter is with |
| `reference_number` | their reference |
| `external_refs` | references to contracts or amounts in a connected tool |

## Documents

The documents of a case are sub-pages of it (letters, photos, receipts) or `[[wiki links]]` to entries that
live elsewhere. A draft (a letter, a reply) goes into the managed section **Draft** (German *Entwurf*) of the
case; the agent writes there, the rest of the page is yours.

## The deadline

A case with a deadline that is not closed shows on the [tasks board](tasks.md) as a **suggestion**:
*Deadline: <title>*, due on the deadline. **Take over** creates the task (linked to the case), **Dismiss**
hides it for good. Nothing is created without your click.

## Amounts are references

A case holds no amounts of its own. When a tool that knows the numbers (a finance tool with an MCP server) is
connected as a connector, the case shows a **References** box: search a contract or a booked amount there and
attach it. The case stores only the reference (`<provider>:<kind>:<id>`); the name, the amount and the next
date are read live each time and never copied into the vault. Without the connection the references show as
plain text.

## MCP

Agents create cases with `brain_save_item` and `type: "case"`. A token with the MCP scope `receipts` may only
read and save receipts and cases (see [MCP scopes](../architecture/mcp-scopes.md)).
