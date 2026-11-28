---
title: Capture
description: Every way to get something into OpenKortex, and what the server makes of each kind of content.
---

# Capture

Everything you capture goes to the same place: your inbox. Pick whatever is closest at hand.

## Ways in

| Where | How |
| --- | --- |
| **Web app** | Type into the Orbit bar and press Enter. Paste a link and it is clipped. Drag files (PDF, EPUB, images) onto the window. Hold the orb or press `Ctrl+Shift+Space` for a voice note. |
| **Browser extension** | `Alt+K` or the toolbar icon clips the page you are on. Select text to save it as a highlight. On ChatGPT and Claude, a save button exports the conversation as Markdown. A tab manager saves whole windows as sessions. |
| **Android app** | OpenKortex sits in the share sheet: links, text, photos and files from any app. Hold the orb to talk. Widgets on the home screen capture with one tap. |
| **Windows app** | `Alt+Space` opens quick capture from anywhere. The meeting HUD records microphone and system audio, transcribes live and writes the meeting note. |
| **Markdown folder** | A file you save into the vault folder on your computer becomes an entry (see [Vault](vault.md)). |
| **Mail** | Where the server is set up for inbound mail, every account gets a private address. Mail sent or forwarded there becomes an entry; attachments become sub-pages. |
| **AI agents** | Claude and other MCP clients save entries with `brain_save_item` and log what they worked out with `brain_log_agent_memory` (see [Connect AI agents](../install/agents.md)). |
| **Scripts** | `POST /api/ingest` with a personal token (see [Ingest API](../reference/ingest-api.md)). |

## What the server makes of it

Each capture is read by the adapter that fits it best. The adapter decides the type, pulls out the real
content and adds what is special about that kind of source.

| Content | What you get |
| --- | --- |
| Web article | clean Markdown of the article, cover image, summary, key takeaways |
| YouTube and other videos | transcript, chapters where there are any, summary |
| Podcast episode (Spotify, Apple Podcasts) | episode details, transcript where it can be fetched, summary |
| Instagram Reels, TikTok, posts on X | caption, transcript of the audio, what is shown |
| Recipe | ingredients, steps, times, filed in `50_Recipes` |
| Book, film, product, place | typed entry with its fields (author, year, price, location ...) and a status such as *want to read* or *wishlist* |
| PDF and EPUB | text, chapters of a book, summary |
| Photo, screenshot, receipt | text read from the image (OCR), a description, amount and date on a receipt |
| Voice memo | transcript, a clean title, tasks pulled out |
| Meeting | transcript with speakers, summary, decisions, action items |
| Chat with an AI assistant | the conversation as Markdown in `40_AI_Memories` |
| Mail | subject as title, body as Markdown, summary, tasks, attachments as sub-pages |
| Plain note | your text untouched, plus tags, links and tasks |

The title and body you wrote yourself are never rewritten. The AI adds a summary, tags, entities and
metadata next to them.

## Duplicates

Capturing the same link twice does not create a second entry. OpenKortex recognizes the same page (also
with tracking parameters or a different spelling of the address), the same video or book by its id, the
same file by its content, and the same object by its title. The new capture is merged into the existing
entry: new highlights, notes and tags are added, nothing is overwritten. The clipper tells you when a page is already
saved and offers to add to it.

## Offline and failures

The browser extension and the Android app keep a queue: a capture that cannot be sent yet is stored and
sent later with the same id, so it never arrives twice. If the AI step fails, the entry is still saved as
you sent it, the server retries a few times, and an entry that still fails is marked with the reason.
