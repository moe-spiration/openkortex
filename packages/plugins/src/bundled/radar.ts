import { t } from "@kortex/i18n";
import "../i18n";
import { definePlugin } from "../manifest";

/**
 * Radar: watches the pages the user marks ("Watch this page") and writes what changed into the
 * entry's "Changes" section. The hourly server cron (POST /api/cron/radar) skips accounts where it
 * is off; the watch settings of the entries stay as they are.
 */
export const radarPlugin = definePlugin({
  id: "radar",
  kind: "feature",
  label: () => t("Radar"),
  help: () => t("Watches the pages you mark and notes in the entry what changed."),
  icon: "radar",
  version: "1.0.0",
  edition: "oss",
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  spendsAi: true,
  contributes: {
    hooks: { onSchedule: { cadence: "hourly", jobs: ["radar"] } },
    sections: [{ key: "changes", headings: { en: "Changes", de: "Änderungen" }, owner: "plugin" }],
  },
});
