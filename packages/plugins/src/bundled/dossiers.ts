import { t } from "@kortex/i18n";
import "../i18n";
import { definePlugin } from "../manifest";
import type { SectionDef } from "../sections";

/** The sections of a living dossier, in document order. "My notes" belongs to the user. */
export const DOSSIER_SECTIONS: readonly SectionDef[] = [
  { key: "state", headings: { en: "Where things stand", de: "Stand der Dinge" }, owner: "plugin" },
  { key: "open", headings: { en: "Open points", de: "Offene Punkte" }, owner: "plugin" },
  { key: "own", headings: { en: "My notes", de: "Eigene Notizen" }, owner: "user" },
];

/** Types that carry a dossier. */
export const DOSSIER_TYPES = ["person", "organization", "project"] as const;

/**
 * Living dossiers: the entry of a person, company or project carries "Where things stand", "Open
 * points" and "My notes". The agent keeps the first two up to date (skill "dossier", tool
 * `dossier_update`); the user's notes are never written by code. Off: the skill and the tool are
 * gone, the sections stay plain Markdown in the entries.
 */
export const dossiersPlugin = definePlugin({
  id: "dossiers",
  kind: "feature",
  label: () => t("Living dossiers"),
  help: () => t("People, companies and projects keep where things stand and the open points up to date."),
  icon: "notebook-tabs",
  version: "1.0.0",
  edition: "oss",
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  spendsAi: true,
  contributes: {
    skills: [
      {
        id: "dossier",
        command: "akte",
        icon: "notebook",
        tint: "#FBBF24",
        label: () => t("Maintain dossier"),
        help: () => t("Brings the dossier of a person, company or project up to date."),
        ask: () => t("Which dossier should I bring up to date?"),
        instructions: {
          en: "Skill dossier: bring the dossier of a person, company or project up to date. Read the existing entry with note_read, then search for everything newer that mentions it (meetings, notes, clippings). Then call dossier_update once: state = where things stand now in three to five sentences (what was decided, what is open, whose move it is), open_points = the complete list of points still open (keep the ones that still hold, drop what is settled, add new ones). Never use note_edit on a dossier and never touch the user's own notes. Afterwards say in two or three sentences what changed.",
          de: "Fähigkeit Akte pflegen: Bring die Akte einer Person, Firma oder eines Projekts auf Stand. Lies den bestehenden Eintrag mit note_read und suche dann alles Neuere, das ihn erwähnt (Meetings, Notizen, Clippings). Rufe danach einmal dossier_update auf: state = der Stand der Dinge in drei bis fünf Sätzen (was entschieden ist, was offen ist, wer am Zug ist), open_points = die vollständige Liste der noch offenen Punkte (behalte, was weiter gilt, streiche Erledigtes, ergänze Neues). Nutze bei einer Akte nie note_edit und fass die eigenen Notizen des Nutzers nie an. Sag danach in zwei bis drei Sätzen, was sich geändert hat.",
        },
      },
    ],
    tools: [{ name: "dossier_update", risk: "write" }],
    sections: DOSSIER_SECTIONS,
  },
});
