---
title: Possessions
description: Things you own as assets with purchase date, merchant, warranty and serial number; a photo of the receipt creates the asset, and OpenKortex reminds you before the warranty ends.
---

# Possessions

A thing you own is an **asset**, a domain object in `70_Objects/Assets/`. The plugin **Possessions**
(Settings > Plugins) is on by default and adds the fields for things you bought and the step from a receipt
to an asset.

## Fields

| Property | Meaning |
| --- | --- |
| `purchase_date` | the day you bought it (`YYYY-MM-DD`) |
| `merchant` | where you bought it |
| `warranty_until` | the last day of the warranty (`YYYY-MM-DD`) |
| `serial_number` | the serial number |
| `manual` | a link to the manual |
| `receipt_ids` | the receipts that belong to it (entries of the type `receipt`) |
| `external_refs` | references to a contract or an amount in a connected tool, see [Cases](cases.md) |

A receipt that belongs to an asset carries `asset_id`. Both also link each other with a `[[wiki link]]` in
their Markdown, so the link works in the vault and in any Markdown editor.

## From a purchase photo

- **Web:** **New > Purchase photo** (with the possessions plugin on) opens the camera or a file
  picker for one image.
- **Android:** in the photo sheet pick the mode **Purchase**, take the photo of the receipt and send it.
- **Ingest API:** upload the image with the form fields `purchase=1` and `type_hint=receipt` (see
  [Ingest API](../reference/ingest-api.md)).

The photo is read as a receipt (text, merchant, date, positions). Once that is done, OpenKortex creates the
asset: the first position as its title, the receipt's date as `purchase_date`, the merchant, and a warranty
end (by default 24 months after the purchase). The asset is placed in `70_Objects/Assets/` and the receipt
gets `asset_id`. Doing it again changes nothing: a receipt has at most one asset.

## Warranty reminder

The asset's reminder is set 30 days before `warranty_until` (09:00 UTC). It shows under **Reminders**. Both
numbers are settings of the plugin. A warranty that already ended gets no reminder.

## Damage claim

The slash command `/claim <thing>` (German `/schaden`) asks the agent to gather everything for a damage claim:
the asset, its receipts, the warranty and related entries. The agent writes **one draft** into
`60_Documents/Cases/` and sends nothing: a claim goes to an insurer or a shop only when you send it yourself.

## Off

With the plugin off, no asset is created from a receipt and the slash command is gone. Assets, receipts and
their fields stay as they are.
