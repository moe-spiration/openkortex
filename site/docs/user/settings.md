---
title: Settings
description: Profile, appearance, behavior, AI models and budget, connectors and tokens, vault, MCP, notifications and access.
---

# Settings

The settings belong to your account, so they follow you to every device (a few, such as text size, are per
device).

| Section | What you set there |
| --- | --- |
| **Profile** | display name, picture, email, time zone (used for "today", briefings and reviews), language of the interface and the AI's answers, the onboarding again |
| **Appearance** | look (Calm or Vivid), light or dark or follow the system, accent color, theme pack (covers and backgrounds), compact sidebar, cover images in lists, reduced motion |
| **Behavior** | file automatically (how sure the AI must be), tag automatically, auto-clustering, the day for the weekly review and digest |
| **AI models & routing** | which provider and model does which task, or *Auto*; the daily AI budget |
| **Connectors** | which kinds of sources the inbox accepts; personal API tokens; connecting the Windows app |
| **Capture and hotkeys** | the orb's behavior, voice questions, all keyboard shortcuts |
| **Vault and sync** | status of the Markdown sync per device, conflict handling |
| **MCP server** | how to connect Claude Desktop, Claude Code or Cursor; tokens for the HTTP mode |
| **Notifications** | hints for reminders and watched pages |
| **Privacy and access** | who may use this server (owner and admins), the access list |

## AI models and routing

OpenKortex splits its AI work into tasks: summarize, auto-organize, chat and reasoning, meeting coach,
vision and OCR, audio transcription, document parsing and embeddings. For each task you choose a provider
and a model, or **Auto**, which picks the best model for cost and performance from the providers' current
catalogs (cost-efficient, balanced or maximum quality). Only providers with a key on the server are offered.
Details: [AI routing](../architecture/ai-routing.md).

## Daily AI budget

Every account has an upper limit for AI costs per day (2 EUR unless changed). When it is used up, AI
features stop until midnight. The Markdown sync and agent saves that were held back are processed once the
budget allows it again.

## Personal API tokens

Tokens (`kx_…`) let the browser extension, the Windows app and your own scripts send captures. Create one
under Connectors, give it a name (for example "Laptop Chrome"), copy it once; the server stores only a hash.
Revoke it there at any time. A token works only for your account.

## Sources for the inbox

Each kind of source (web clips, videos, podcasts, AI chats ...) can be switched off. A source that is off is
refused on capture in every app. Typed thoughts and voice notes always work.

## Access

OpenKortex is invite-only. The owner (and admins) put emails on the access list; the invited person then
creates an account with that email on the sign-in page. See [Operations](../install/operations.md) before
inviting people on a public address.
