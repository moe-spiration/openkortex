---
title: Security and privacy
description: Accounts and access, the kinds of credentials, row level security, what leaves your server, and how to report a problem.
---

# Security and privacy

## Where your data goes

Your data stays on your server: the database, the uploaded files and the Markdown folder on your computer.
OpenKortex has no cloud of its own, no telemetry and no built-in server address. The only outbound calls are
the ones you configure:

- the AI providers you give a key to, with the text that a task needs (OpenRouter requests always carry
  `data_collection: deny`);
- fetching the pages, videos and feeds you capture;
- optional services you turn on yourself (for example inbound mail or cover images).

Without an AI key nothing is sent to any model.

## Accounts and access

- Sign-in is Supabase Auth (email and password, optionally magic links with a mail server).
- The server is **invite-only**: an account works only when its email is on the access list. The owner from
  the installation always is.
- Roles: owner and admins manage the access list.

## Credentials

| Credential | Who holds it | What it can do |
| --- | --- | --- |
| session cookie | the web app in your browser | everything you can do in the app, as you |
| Supabase user JWT | Android app, Windows app, MCP OAuth clients | the same, under row level security |
| personal token `kx_…` | browser extension, Windows app, scripts | send captures, and the scopes it was created with (for example sync or ask); stored only as a hash, revocable |
| MCP bearer token | local HTTP MCP clients | the local MCP server's tools, for its one user |
| service-role key | server processes only | bypasses row level security; never on a user's device |

## Row level security

Every table in the `kortex` schema has row level security with `(select auth.uid()) = user_id` for reading
and writing, and `anon` has no grants. Server code that must use the service role (token paths, cron jobs,
the model catalog) filters by `user_id` explicitly. Storage object keys start with the owner's user id, and
the policies check it.

## Agents

The built-in agent works only inside your vault and has no web search. Its level (read only, ask first, on
its own) decides whether it may change anything, and every change it makes can be undone. External agents
connect through the MCP server with their own credentials, which you can revoke.

## The open-source edition

OpenKortex is published under the AGPL-3.0. The release pipeline builds the public downloads from the public
repository; every release carries `SHA256SUMS` and the third-party notices.

## Report a vulnerability

Please do not open a public issue. Report it privately through GitHub's private vulnerability reporting, as
described in [SECURITY.md](repo:SECURITY.md).
