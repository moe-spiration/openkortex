---
title: Decision journal
description: Record a decision with its options, assumptions, expectation and confidence; OpenKortex asks after three and six months how it turned out.
---

# Decision journal

A **decision** is an entry of the type `decision` in `10_Notes/Decisions/`. It holds what you decided and why,
and OpenKortex comes back to it later so you can learn from how it turned out. The plugin **Decision journal**
(Settings > Plugins) is on by default.

## Record a decision

- **Web and Windows:** type `/decision <title>` (German `/entscheidung`) in the Orbit bar. The entry opens; write
  the context and fill in the properties.
- **Android:** Library > menu > **New decision**.
- **MCP:** `brain_save_item` with `action: "create"` and `type: "decision"`.

Properties (YAML frontmatter in the vault):

| Property | Meaning |
| --- | --- |
| `options` | the options you considered |
| `assumptions` | what you assume to be true |
| `expectation` | what you expect to happen |
| `confidence` | how sure you are, 0 to 100 |
| `decided_at` | the day of the decision (today if not given) |
| `review_dates` | the follow-ups, three and six months after `decided_at` |

## Follow-ups

The first follow-up becomes the entry's reminder: it shows under **Reminders** and as a notification with the
question *How did it turn out?*. Write your answer into the section **Review** (German *Rückblick*), which belongs
to you. Marking the reminder done moves it to the second follow-up; after that it is cleared. A reminder you set
yourself wins.

## Off

With the plugin off, the slash command is gone. Existing decisions stay valid, readable and keep their
reminders, because the type stays registered.
