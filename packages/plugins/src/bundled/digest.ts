import { t } from "@kortex/i18n";
import "../i18n";
import { definePlugin } from "../manifest";

/**
 * Digests: the weekly and monthly digest of what the user captured, written to 90_Digests by the
 * server cron (POST /api/cron/digest), which skips accounts where it is off. Its own switch, apart
 * from the morning sentence (./briefing), so a connector that replaces the sentence keeps the digests.
 */
export const digestPlugin = definePlugin({
  id: "digest",
  kind: "feature",
  label: () => t("Digests"),
  help: () => t("A weekly and a monthly digest of what you captured, in 90_Digests."),
  icon: "newspaper",
  version: "1.0.0",
  edition: "oss",
  platforms: { web: true, windows: true, android: true, ios: true, mcp: true },
  spendsAi: true,
  contributes: {
    types: ["digest"],
    hooks: { onSchedule: { cadence: "weekly", jobs: ["weekly_digest", "monthly_digest"] } },
  },
});
