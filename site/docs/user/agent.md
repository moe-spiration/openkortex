---
title: Agent
description: The built-in agent: answers with sources, background jobs, skills, standing orders on a schedule or on new entries, and how far it may go.
---

# Agent

The agent is the copilot of the Orbit bar, given room to work. Instead of one search and one answer, it
searches, reads and, if you let it, changes your vault in several steps. It only works inside your vault;
it has no web search.

## How far it may go

Pick the level in the Orbit bar (in *Ask* mode) or on the Agent page:

| Level | What the agent does |
| --- | --- |
| **Read only** | searches and answers, changes nothing |
| **Ask first** (default) | proposes changes (a new note, an edit, a task, a dossier update); you confirm the ones you want |
| **On its own** | makes the changes at once; every change can be undone |

Some changes stay proposals at every level: anything that leaves OpenKortex, anything about money, and a task
with a due date. You always confirm those yourself.

## Jobs

A request typed into the Orbit bar while the **Agent** page is open becomes a **job**: it runs on the
server, so you can close the window. The page lists jobs as *waiting* (a proposal needs your decision),
*running* and *done*. A waiting job shows each proposed change with a checkbox: confirm the ones you want,
dismiss the rest. Finished changes can be taken back with *Undo*.

You can also hand a task from the Tasks board to the agent, and the daily stack on Today can ask the agent
to presort it. While jobs run, a chip in the Orbit bar shows their count.

## Skills

Skills are ready-made jobs with their own instructions:

| Skill | What it does |
| --- | --- |
| Briefing | prepares you for a conversation: dossier, meetings, open points |
| Research | searches your vault, compares and writes a report with sources |
| Tidy up | sorts inbox and filing, merges duplicates, adds tags |
| Draft | writes mails and texts in your tone, with the knowledge from your vault |
| Weekly review | reads the journal and new entries and drafts your review |
| Maintain dossier | brings the dossier of a person, company or project up to date (from the **Living dossiers** plugin) |

Start one from its tile on the Agent page, or with its slash command in the Orbit bar.

## Standing orders

A **standing order** is a job on a schedule. Write one sentence into the Orbit bar, for example
*Every morning at 6, sort my inbox* or *Every Friday at 7 pm, draft my weekly review*, or use *New* on the
Agent page. Standing orders run daily or weekly at a full hour of your time zone; without an hour they run
at 7:00, "morning" means 6:00 and "evening" 18:00. What they did overnight shows on Today.

A standing order can also start **on a new entry**: *When a receipt arrives, file it under Finance* or
*With the tag #client, add a follow-up task*. It runs once the entry has been processed, for entries of that
type or with that tag (or one below it); without either, for every new entry. Each such order runs at most ten
times a day, so a large import does not start hundreds of jobs. Entries in sensitive folders or with sensitive
tags never start one.

## Sources and cost

Every answer lists the entries it used as numbered sources. One answer takes at most twelve steps, and the
last step always answers. The agent counts against the daily AI budget of your account like every other AI
feature (see [Settings](settings.md)).

## External agents

Claude and other MCP clients can work with the same vault from outside, see
[Connect AI agents](../install/agents.md).
