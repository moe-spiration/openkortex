---
title: Apps
description: What the Windows app, the Android app and the browser extension do, and their shortcuts.
---

# Apps

All apps talk to the same server and show the same vault. How to install and connect them is in
[Install the apps](../install/apps.md); this page is about using them.

## Windows app

The Windows app shows the web app in its own window and adds what only a desktop app can do.

| Feature | How |
| --- | --- |
| **Quick capture** | `Alt+Space` anywhere opens a small launcher. Type a thought to capture it, ask a question, start with `?` to search the vault, or with `>` to run a saved prompt. It can grab the text you selected in another app and paste an answer back into it. |
| **Meeting notes without a bot** | Records your microphone and the system audio (what the others say) at the same time, transcribes live, and writes a meeting note with speakers, summary, decisions and tasks. A floating HUD shows the live transcript and coaching hints; it shrinks to a small pill while you work. |
| **Hidden from screen sharing** | The HUD, the pill and the launcher are excluded from screen capture, so the people in a call do not see them. |
| **Reminders** | Windows notifications for due reminders. |
| **Vault folder** | Keeps a Markdown folder on the PC in sync with the server (see [Vault](vault.md)), including a drop folder for files. |
| **Tray** | Start or stop a recording, open the launcher or the settings. |

Recording keys: `Ctrl+Shift+R` start or stop, `Ctrl+Shift+H` HUD on or off, `Ctrl+Shift+N` a note with a
timestamp. A recording stops by itself after ten minutes of silence or four hours. Without an account it
can still record and keep the audio on the PC only.

## Android app

| Feature | How |
| --- | --- |
| **Share sheet** | *Share* in any app, then OpenKortex: links, text, photos and files. |
| **Voice** | Hold the orb to talk (push to talk); the memo is transcribed and its tasks are pulled out. |
| **Capture** | notes, links, photos and voice from one capture sheet. |
| **Entries and inbox** | browse, search and open everything; edit notes in the mobile editor. |
| **Ask** | ask your knowledge, with sources. |
| **Widgets** | home screen widgets for quick capture and for what is due today. |
| **Offline** | captures made without network wait in a queue and are sent later. |

iOS is prepared in the code, but there is no iOS build yet.

## Browser extension

Works in Chrome, Edge and other Chromium browsers, and in Firefox.

| Feature | How |
| --- | --- |
| **Clip** | `Alt+K` or the toolbar icon: the page, a video, a selection or a screenshot. Pick a folder or let the server choose, add tags and a note. *Autosave* saves on the first click without a form. |
| **Highlight** | Select text on any page to save it as a highlight, in one of four colors, with a note. Highlights come back when you visit the page again. |
| **Ask about the page** | The side panel (`Alt+S`) shows the page's highlights and related entries from your vault, and answers questions about the page or your library. |
| **AI chats** | On ChatGPT and Claude, save a whole conversation or a single answer as clean Markdown. |
| **Tab manager** | `Alt+T`: save the tabs of a window as a session, sort them by drag and drop, open them again later. Sessions are entries in your vault. |
| **Prompts** | Your saved prompts, ready to paste. |

Captures that cannot be sent right away are queued and retried; the options page shows the history and the
queue.
