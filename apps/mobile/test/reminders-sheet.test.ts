import { describe, expect, it } from "vitest";
import { attentionCount, nextDecisionReminder, reminderGroups, watchLine } from "../src/lib/reminders";
import { reviewInstant } from "@kortex/plugins";

const now = new Date(2026, 10, 6, 10, 0, 0);
const at = (d: number, h: number) => new Date(2026, 10, d, h, 0, 0).toISOString();

describe("reminders sheet groups", () => {
  it("splits due (up to end of today, overdue first) from upcoming", () => {
    const g = reminderGroups(
      [
        { id: "later", remindAt: at(9, 8) },
        { id: "tonight", remindAt: at(6, 21) },
        { id: "overdue", remindAt: at(4, 8) },
        { id: "tomorrow", remindAt: at(7, 8) },
        { id: "none", remindAt: null },
      ],
      now,
    );
    expect(g.due.map((e) => e.id)).toEqual(["overdue", "tonight"]);
    expect(g.upcoming.map((e) => e.id)).toEqual(["tomorrow", "later"]);
  });

  it("lists enabled watches only, unseen changes first", () => {
    const g = reminderGroups(
      [
        { id: "off", meta: { watch: { enabled: false, interval: "daily" } } },
        { id: "quiet", meta: { watch: { enabled: true, interval: "weekly", last_checked_at: at(6, 6) } } },
        { id: "seen", meta: { watch: { enabled: true, interval: "daily", last_diff: { at: at(5, 6), summary: "x" }, seen_at: at(5, 9) } } },
        { id: "new", meta: { watch: { enabled: true, interval: "daily", last_diff: { at: at(3, 6), summary: "Preis gesenkt" } } } },
        { id: "plain", meta: { status: "processed" } },
      ],
      now,
    );
    expect(g.watched.map((w) => w.entry.id)).toEqual(["new", "quiet", "seen"]);
    expect(g.watched[0]!.unseen).toBe(true);
    expect(attentionCount(g)).toBe(1);
  });

  it("describes a watch", () => {
    expect(watchLine({ enabled: true, interval: "daily" })).toBe("Noch nicht geprüft · täglich");
    expect(watchLine({ enabled: true, interval: "weekly", status: "nicht beobachtbar", reason: "403" })).toBe("Nicht beobachtbar: 403");
    expect(watchLine({ enabled: true, interval: "daily", last_diff: { at: at(5, 6), summary: "x", added: [], removed: [] } })).toMatch(/^Geändert .* · täglich$/);
  });
});

describe("decision journal on the phone", () => {
  it("moves a done review to the next review day and clears everything else", () => {
    const row = { type: "decision", metadata: { review_dates: ["2026-11-06", "2027-02-06"] }, remind_at: at(6, 7) };
    expect(nextDecisionReminder(row, now)).toBe(reviewInstant("2027-02-06"));
    expect(nextDecisionReminder({ ...row, metadata: { review_dates: ["2026-11-06"] } }, now)).toBeNull();
    expect(nextDecisionReminder({ type: "note", metadata: row.metadata, remind_at: row.remind_at }, now)).toBeNull();
    expect(nextDecisionReminder(undefined, now)).toBeNull();
  });
});
