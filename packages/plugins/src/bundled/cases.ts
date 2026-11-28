import { t } from "@kortex/i18n";
import "../i18n";
import { definePlugin } from "../manifest";
import type { SectionDef } from "../sections";

/** The managed section of a case that holds the current draft (a letter, a reply). */
export const CASE_SECTIONS: readonly SectionDef[] = [{ key: "draft", headings: { en: "Draft", de: "Entwurf" }, owner: "plugin" }];

/**
 * Cases: a matter with a counterparty (a claim, a dispute, an application) as an entry of type `case`
 * in 60_Documents/Cases, with status, deadline, counterparty and reference number in the frontmatter.
 * Documents are sub-pages or links; the current draft is the managed section "Draft". The deadline is
 * a fact of the case: the task for it is only ever a proposal (to the task tool when one is connected,
 * else a Kortex task suggestion). No amounts: only references to records in other tools. Off: the
 * deadline proposals stop; the entries stay.
 */
export const casesPlugin = definePlugin({
  id: "cases",
  kind: "feature",
  label: () => t("Cases"),
  help: () => t("Matters with a counterparty: deadline, reference number, documents and the current draft in one place."),
  icon: "briefcase",
  version: "1.0.0",
  edition: "oss",
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  contributes: {
    types: ["case"],
    sections: CASE_SECTIONS,
  },
});
