import { describe, expect, it } from "vitest";
import { amountOf, parseReferences, splitRef } from "./references";

/* Reading references out of remote MCP results (synthetic data). */

describe("references", () => {
  it("reads contracts and bookings under their keys, loosely", () => {
    const result = {
      structuredContent: {
        contracts: [
          { id: "c1", name: "Household insurance", provider: "Example Insurance", amount: "12,90", currency: "eur", interval: "monthly", cancellationDeadline: "2027-01-31T00:00:00Z" },
          { id: "c2" },
        ],
        transactions: [{ transactionId: 77, purpose: "Repair invoice", amount: { value: -149.5, currency: "EUR" }, bookingDate: "2026-11-20" }],
      },
    };
    expect(parseReferences(result, "acme")).toEqual([
      { ref: "acme:contract:c1", kind: "contract", title: "Household insurance", amount: 12.9, currency: "EUR", interval: "monthly", counterparty: "Example Insurance", date: "2027-01-31", dateLabel: "notice" },
      { ref: "acme:amount:77", kind: "amount", title: "Repair invoice", amount: -149.5, currency: "EUR", date: "2026-11-20", dateLabel: "booked" },
    ]);
  });

  it("takes a JSON text part and a bare list; errors and junk give nothing", () => {
    const text = { content: [{ type: "text", text: JSON.stringify({ results: [{ id: "x", title: "Gym" }] }) }] };
    expect(parseReferences(text, "acme", "contract").map((r) => r.ref)).toEqual(["acme:contract:x"]);
    expect(parseReferences({ isError: true, content: [{ type: "text", text: "nope" }] }, "acme")).toEqual([]);
    expect(parseReferences("garbage", "acme")).toEqual([]);
    expect(parseReferences({ content: [{ type: "text", text: "not json" }] }, "acme")).toEqual([]);
  });

  it("parses amounts and refs", () => {
    expect(amountOf("1.299,00 €")).toBe(1299);
    expect(amountOf({ cents: 1250 })).toBe(12.5);
    expect(amountOf("abc")).toBeUndefined();
    expect(splitRef("acme:contract:c1")).toEqual({ provider: "acme", kind: "contract", id: "c1" });
    expect(splitRef("griply:abc")).toBeNull();
  });
});
