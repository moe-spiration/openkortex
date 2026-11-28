---
title: Tasks board
description: Suggestions, your own columns, the agent and a connected task tool on one board, on the web, Windows and Android.
---

# Tasks board

The board under **Tasks** has four kinds of lanes:

| Lane | What is in it |
| --- | --- |
| **Suggestions** | tasks OpenKortex found in your entries, and deadlines of open [cases](cases.md); nothing happens until you take one over |
| **Your columns** | by default *Open*, *Today* and *Done*; add, rename, sort and remove them under **Display > Own columns** |
| **With the agent** | tasks you handed to the agent; the result waits under **Agent** |
| **In the task tool** | tasks handed to a connected task tool (shows only while such a connector is on) |

## Own columns

Columns are stored in your settings (`user_settings.task_columns`, at most 12) and each task remembers the
column you put it in (`action_items.column_id`). A column has a kind:

- **Done**: dropping a task there ticks it off; dropping it out of a done column opens it again.
- **Today**: a task dropped there is due today, unless it is due already.
- **Open**: a task due today or overdue moves to tomorrow.
- **Own columns** you add (for example *Waiting*) change no date.

Removing a column touches no task: its tasks fall back into a column by their state and due date. The board
always keeps one done column and one more. A task without a stored column is placed the same way: done tasks
in the first done column, tasks due today or overdue in the first *Today* column, the rest in the first open
column.

## Calm and Vivid look

Both looks show the same lanes. In the Vivid look the **Columns** layout shows them: drag a card
into a lane, take over or dismiss a case deadline on its card. The column editor sits in the Calm look under
**Display > Own columns**; the columns you set up there are the ones the Vivid board shows. The Vivid
**Status** and **List** layouts stay as they were.

## Android

The tasks page shows the same lanes as chips: tap one to see its tasks. Long-press a task to move it into
another column, hand it to the agent or edit its details.

## A database without the update

The board needs the migration `20261128400100_task_columns.sql` for own columns. Without it the board shows
*Open*, *Today* and *Done* and places tasks by state and due date; the column editor is hidden.
