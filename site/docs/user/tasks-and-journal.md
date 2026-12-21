---
title: Tasks and journal
description: The tasks board, reminders, the daily check-in, the journal with its weekly review, and life areas.
---

# Tasks and journal

## Tasks

The **Tasks** board collects action items from everywhere: pulled out of voice memos, meetings, mails and
notes, created by the agent, written by you, or saved by an external agent over MCP. Drag cards between the
columns; the lanes and your own columns are described in [Tasks board](tasks.md). Each task can carry:

- a **project** or goal it belongs to (a link to that object),
- a **timeframe**: today, this week, later, or a day,
- a **due date** and a **priority**,
- a short **context**: why it exists or where it came from.

A task that came from an entry also stands in that entry as a `## Tasks` checklist, and both stay in step
(see [Write](write.md)). Select tasks and export them to the clipboard, as Markdown or as CSV; exported
tasks are marked as transferred. *Hand to the agent* starts an agent job on a task.

## Reminders

Give an entry or a task a date and it becomes a reminder. **Reminders** lists what is due, what is coming
up this week and the web pages OpenKortex watches for changes. The web app shows a hint while it is open;
the Windows app shows Windows notifications; the Android app has a widget for due reminders and tasks.

## The daily check-in

Today has a short check-in: your energy in five steps and a few lines. It is saved into the day's journal
page, `10_Notes/Daily/YYYY-MM-DD.md`, so your journal is a folder of plain Markdown files as well.

## Journal

The **Journal** has two tabs:

- **Day:** the check-in, a free "mind dump" and everything that landed in the vault that day.
- **Week:** the weekly review. It gathers the week's entries, tasks and check-ins, shows energy against focus
  and output, and helps you pick focus points for the next week, which become tasks. The agent's *Weekly
  review* skill drafts it for you. The review day is a setting; on that day the sidebar marks the journal.

## Life areas

Life areas group goals, projects and entries by the part of life they belong to. There are six (Health &
Fitness, Career & Leadership, Finance & Investments, Ventures, Relationships & Family, Personal Growth); the
onboarding asks which of them you want. An entry belongs to an area by a tag such as `life/health`, or
by matching keywords in its tags and folder. **Life Areas** gives each one an overview page.

## Weekly digest

Once a week the server writes a digest per folder or cluster into `90_Digests`: what came in, what it means,
what is open. The day is the same as the review day.
