import { describe, expect, it } from "vitest";
import { addMonths, assetFromReceipt, caseDeadlineProposals, wantsAsset, warrantyRemindAt } from "./possessions";
import { validateTypeMetadata } from "./type-registry";

const now = new Date("2026-11-28T10:00:00Z");

describe("possessions", () => {
  it("adds months and clamps the end of a month", () => {
    expect(addMonths("2026-11-14", 24)).toBe("2028-11-14");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2027-12-31", 2)).toBe("2028-02-29");
  });

  it("sets the warranty reminder days before the end, never in the past", () => {
    expect(warrantyRemindAt("2028-11-14", 30, now)).toBe("2028-10-15T09:00:00.000Z");
    expect(warrantyRemindAt("2026-12-05", 30, now)).toBe(now.toISOString());
    expect(warrantyRemindAt("2026-11-01", 30, now)).toBeNull();
    expect(warrantyRemindAt("14.11.2028", 30, now)).toBeNull();
    expect(warrantyRemindAt(undefined, 30, now)).toBeNull();
  });

  it("knows when a receipt still waits for its asset", () => {
    expect(wantsAsset({ possession: { create_asset: true } })).toBe(true);
    expect(wantsAsset({ possession: { create_asset: true }, asset_id: "x" })).toBe(false);
    expect(wantsAsset({})).toBe(false);
    expect(wantsAsset(null)).toBe(false);
  });

  it("builds the asset from the receipt, with valid metadata and a link back", () => {
    const receipt = {
      id: "11111111-1111-4111-8111-111111111111",
      title: "MediaMarkt 2026-11-14",
      metadata: {
        issuer: "MediaMarkt",
        date: "2026-11-14",
        amount: 1299,
        items: [
          { name: "Versand", price: 5 },
          { name: "LG OLED 55", price: 1294 },
        ],
      },
    };
    const a = assetFromReceipt(receipt, { warrantyMonths: 24, remindDays: 30, now });
    expect(a.title).toBe("LG OLED 55");
    expect(a.metadata).toEqual({ purchase_date: "2026-11-14", merchant: "MediaMarkt", warranty_until: "2028-11-14", receipt_ids: [receipt.id] });
    expect(validateTypeMetadata("asset", a.metadata).ok).toBe(true);
    expect(a.content_md).toContain("[[MediaMarkt 2026-11-14]]");
    expect(a.remind_at).toBe("2028-10-15T09:00:00.000Z");
    // No date: no warranty guessed, no reminder; the name comes from the title.
    const b = assetFromReceipt({ id: receipt.id, title: "Bike shop", metadata: {} }, { warrantyMonths: 24, remindDays: 30, now });
    expect(b).toMatchObject({ title: "Bike shop", metadata: { receipt_ids: [receipt.id] }, remind_at: null });
  });
});

describe("cases", () => {
  it("proposes a task for each open case with a deadline and no task yet", () => {
    const cases = [
      { id: "a", title: "Insurance claim", metadata: { deadline: "2026-12-10", status: "open" } },
      { id: "b", title: "Closed one", metadata: { deadline: "2026-12-01", status: "closed" } },
      { id: "c", title: "Has a task", metadata: { deadline: "2026-12-02" } },
      { id: "d", title: "No deadline", metadata: {} },
      { id: "e", title: "Tax office", metadata: { deadline: "2026-12-05" } },
    ];
    const proposals = caseDeadlineProposals(cases, [{ source_item_id: "c" }, { source_item_id: null }]);
    expect(proposals.map((p) => [p.id, p.due])).toEqual([
      ["case:e", "2026-12-05"],
      ["case:a", "2026-12-10"],
    ]);
    expect(proposals[1]!.title).toBe("Frist: Insurance claim");
  });
});
