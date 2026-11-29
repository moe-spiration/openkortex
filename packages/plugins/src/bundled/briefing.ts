import { t } from "@kortex/i18n";
import "../i18n";
import { definePlugin } from "../manifest";

/**
 * Briefing: the morning sentence on Home. The daily stack on Home stays part of the core, and the
 * weekly and monthly digests are a plugin of their own (./digest), so a connector to an outside
 * assistant that writes its own morning brief turns off only this sentence by default while it is
 * connected (`replacesByDefault`).
 */
export const briefingPlugin = definePlugin({
  id: "briefing",
  kind: "feature",
  label: () => t("Briefing"),
  help: () => t("A morning sentence on Home about the day ahead."),
  icon: "sunrise",
  version: "1.0.0",
  edition: "oss",
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  spendsAi: true,
  contributes: {},
});
