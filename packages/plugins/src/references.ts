import type { ConnectionReference } from "./manifest";

/*
 * Reading references (contracts, amounts) out of a remote MCP tool result, loosely: structured content
 * first, else the first JSON text part; lists under the usual keys; field names in their usual
 * spellings. Anything unknown is skipped, so a changed answer loses a field, never the page. Pure and
 * client-safe.
 */

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(rec) : []);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : typeof v === "number" && Number.isFinite(v) ? String(v) : undefined);

/** A tool result as JSON: structuredContent, else the first text part that parses. */
export function resultJson(result: unknown): unknown {
  const r = rec(result);
  if (r.isError === true) return undefined;
  if (r.structuredContent && typeof r.structuredContent === "object") return r.structuredContent;
  for (const part of list(r.content)) {
    if (part.type !== "text" || typeof part.text !== "string") continue;
    try {
      return JSON.parse(part.text);
    } catch {
      /* not JSON */
    }
  }
  return undefined;
}

/** A number from 12.5, "12.50", "12,50" or { amount | value | cents }. */
export function amountOf(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v * 100) / 100;
  if (typeof v === "string") {
    const n = Number(v.replace(/\s|€|\$/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
    return Number.isFinite(n) && v.trim() ? Math.round(n * 100) / 100 : undefined;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const r = rec(v);
  if (typeof r.cents === "number") return Math.round(r.cents) / 100;
  const inner = r.amount ?? r.value;
  return typeof inner === "number" || typeof inner === "string" ? amountOf(inner) : undefined;
}

const dateOf = (v: unknown): string | undefined => {
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : undefined;
};

const KINDS: Record<string, ConnectionReference["kind"]> = {
  contract: "contract",
  contracts: "contract",
  subscription: "contract",
  subscriptions: "contract",
  transaction: "amount",
  transactions: "amount",
  booking: "amount",
  bookings: "amount",
  payment: "amount",
  payments: "amount",
  account: "account",
  accounts: "account",
};

/** One record into a reference; null without an id or a name. */
export function referenceOf(provider: string, kind: ConnectionReference["kind"], r: Record<string, unknown>): ConnectionReference | null {
  const id = str(r.id) ?? str(r.uuid) ?? str(r.contractId) ?? str(r.transactionId);
  const counterparty = str(r.counterparty) ?? str(r.merchant) ?? str(r.provider) ?? str(r.payee) ?? str(r.partner) ?? str(rec(r.counterparty).name);
  const title = str(r.name) ?? str(r.title) ?? str(r.description) ?? str(r.purpose) ?? counterparty;
  if (!id || !title) return null;
  const amount = amountOf(r.amount ?? r.value ?? r.price ?? r.monthlyAmount ?? r.monthly_amount);
  const currency = str(r.currency) ?? str(rec(r.amount).currency);
  const interval = str(r.interval) ?? str(r.frequency) ?? str(r.billingCycle) ?? str(r.billing_cycle);
  const ends = dateOf(r.endDate ?? r.end_date ?? r.endsAt);
  const notice = dateOf(r.cancellationDeadline ?? r.noticeDate ?? r.notice_by ?? r.cancelBy);
  const booked = dateOf(r.date ?? r.bookingDate ?? r.booking_date ?? r.valueDate);
  const [date, dateLabel] = notice ? [notice, "notice"] : ends ? [ends, "ends"] : booked ? [booked, "booked"] : [undefined, undefined];
  return {
    ref: `${provider}:${kind}:${id}`,
    kind,
    title,
    ...(amount !== undefined ? { amount } : {}),
    ...(currency ? { currency: currency.toUpperCase().slice(0, 3) } : {}),
    ...(interval ? { interval } : {}),
    ...(counterparty && counterparty !== title ? { counterparty } : {}),
    ...(date ? { date, dateLabel } : {}),
  };
}

/**
 * References in a tool result: every list under a known key (contracts, transactions, ...), or a bare
 * list/results/items with `fallback` as the kind. At most 50, unique by ref.
 */
export function parseReferences(result: unknown, provider: string, fallback: ConnectionReference["kind"] = "other"): ConnectionReference[] {
  const json = resultJson(result);
  const root = rec(json);
  const groups: Array<[ConnectionReference["kind"], Record<string, unknown>[]]> = [];
  for (const [key, kind] of Object.entries(KINDS)) if (Array.isArray(root[key])) groups.push([kind, list(root[key])]);
  if (!groups.length) groups.push([fallback, list(Array.isArray(json) ? json : (root.results ?? root.items ?? root.data))]);
  const out = new Map<string, ConnectionReference>();
  for (const [kind, rows] of groups) {
    for (const row of rows) {
      const r = referenceOf(provider, kind, row);
      if (r && !out.has(r.ref)) out.set(r.ref, r);
      if (out.size >= 50) return [...out.values()];
    }
  }
  return [...out.values()];
}

/** "<provider>:<kind>:<id>" split up, or null for anything else. */
export function splitRef(ref: string): { provider: string; kind: string; id: string } | null {
  const m = /^([a-z][a-z0-9-]{1,40}):([a-z]+):(.{1,200})$/.exec(ref);
  return m ? { provider: m[1]!, kind: m[2]!, id: m[3]! } : null;
}
