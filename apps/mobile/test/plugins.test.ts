import { describe, expect, it } from "vitest";
import { looksLikeStandingOrder } from "../src/lib/agentJobs";
import { pluginRows } from "../src/data/plugins";

describe("plugin rows (Settings > Plugins)", () => {
  it("shows every feature plugin as a switch, its settings only while it is on", () => {
    const rows = pluginRows({}, "feature");
    const radar = rows.findIndex((r) => r.label === "Radar");
    expect(rows[radar]).toMatchObject({ kind: "toggle", on: true });
    // Radar spends AI money: its share of the daily budget follows the switch.
    expect(rows[radar + 1]).toMatchObject({ kind: "value", label: "Anteil am KI-Tagesbudget", value: "100 %" });
    // A tap stores only the switched plugin.
    expect(rows[radar]!.next).toEqual({ radar: { enabled: false } });

    const off = pluginRows({ radar: { enabled: false } }, "feature");
    const i = off.findIndex((r) => r.label === "Radar");
    expect(off[i]).toMatchObject({ on: false, next: { radar: { enabled: true } } });
    expect(off[i + 1]?.label).not.toBe("Anteil am KI-Tagesbudget");
  });

  it("a number setting steps on tap and wraps around", () => {
    const rows = pluginRows({ radar: { settings: { budget_share_pct: 100 } } }, "feature");
    const share = rows[rows.findIndex((r) => r.label === "Radar") + 1]!;
    expect(share).toMatchObject({ kind: "value", value: "100 %" });
    expect(share.next).toEqual({ radar: { settings: { budget_share_pct: 0 } } });
  });
});

describe("item-triggered standing orders on the phone", () => {
  it("are recognised so the Ask field sends them as orders", () => {
    expect(looksLikeStandingOrder("Wenn ein Beleg kommt, leg ihn unter Finanzen ab")).toBe(true);
    expect(looksLikeStandingOrder("Bei jedem neuen Meeting: Aufgaben vorschlagen")).toBe(true);
    expect(looksLikeStandingOrder("Wenn ich Zeit habe")).toBe(false);
  });
});
