import { t } from "@kortex/i18n";
import { z } from "zod";
import "../i18n";
import { definePlugin } from "../manifest";

/** Item types the possessions plugin works with (both stay registered when it is off). */
export const POSSESSION_TYPES = ["asset", "receipt"] as const;

/** Default warranty when the receipt says nothing else (statutory warranty in the EU: two years). */
export const DEFAULT_WARRANTY_MONTHS = 24;
/** The warranty reminder fires this many days before it ends. */
export const WARRANTY_REMIND_DAYS = 30;

/**
 * Possessions: what you own, with purchase date, merchant, warranty, serial number and manual in the
 * asset's frontmatter. A purchase photo (receipt or device) becomes a receipt plus an asset, linked
 * both ways; the original is filed like every other document. The warranty end sets the asset's
 * reminder (push on the phone). Skill "claim" gathers everything for a damage or warranty claim as a
 * draft. No value tracking, no budget. Off: no asset is created from a purchase photo and the skill
 * is gone; the fields stay plain frontmatter.
 */
export const possessionsPlugin = definePlugin({
  id: "possessions",
  kind: "feature",
  label: () => t("Possessions"),
  help: () => t("Devices and things you own with receipt, warranty, serial number and manual."),
  icon: "package",
  version: "1.0.0",
  edition: "oss",
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  spendsAi: true,
  settings: z.object({
    warranty_months: z.number().int().min(0).max(120).default(DEFAULT_WARRANTY_MONTHS),
    remind_days: z.number().int().min(0).max(365).default(WARRANTY_REMIND_DAYS),
  }),
  settingsLabels: {
    warranty_months: { label: () => t("Warranty in months"), help: () => t("Used when the receipt names no warranty.") },
    remind_days: { label: () => t("Remind days before the warranty ends") },
  },
  contributes: {
    types: POSSESSION_TYPES,
    hooks: { onItemProcessed: { types: ["receipt"] } },
    skills: [
      {
        id: "claim",
        command: "schaden",
        icon: "notebook",
        tint: "#F87171",
        label: () => t("Damage claim"),
        help: () => t("Gathers receipt, warranty, serial number and manual of a thing for a claim, as a draft."),
        ask: () => t("Which thing is it about, and what happened?"),
        instructions: {
          en: "Skill claim: prepare a damage, warranty or insurance claim for one thing the user owns. Find the asset entry (type asset) with vault_search, read it with note_read, then read its receipts (metadata receipt_ids or the linked receipt), the manual and any case about it. Then create ONE draft with note_create in folder 60_Documents/Cases, titled 'Claim: <thing>': what happened (from the user's words), the thing (merchant, purchase date, serial number), proof of purchase (link the receipt as [[wiki link]]), warranty status (warranty_until against today), what is missing, and a short letter draft to the merchant or insurer. Never send anything, never set a deadline and never name amounts you did not read; say that the user decides what goes out.",
          de: "Fähigkeit Schadensfall: Bereite einen Schadens-, Garantie- oder Versicherungsfall für einen Gegenstand des Nutzers vor. Finde den Gegenstand (Typ asset) mit vault_search, lies ihn mit note_read, dann seine Belege (metadata receipt_ids oder den verknüpften Beleg), die Anleitung und einen vorhandenen Vorgang dazu. Lege danach GENAU EINEN Entwurf mit note_create im Ordner 60_Documents/Cases an, Titel 'Schadensfall: <Gegenstand>': was passiert ist (aus den Worten des Nutzers), der Gegenstand (Händler, Kaufdatum, Seriennummer), der Kaufnachweis (Beleg als [[Wiki-Link]]), der Garantiestand (warranty_until gegen heute), was fehlt, und ein kurzer Briefentwurf an Händler oder Versicherung. Schicke nie etwas ab, setze keine Frist und nenne keine Beträge, die du nicht gelesen hast; sag, dass der Nutzer entscheidet, was rausgeht.",
        },
      },
    ],
  },
});
