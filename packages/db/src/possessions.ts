/*
 * Possessions and cases (plan 2026-11-25, section 5, phase 4): the pure rules, no I/O.
 *
 *   - A purchase photo (receipt or device, `metadata.possession.create_asset`) becomes a receipt plus an
 *     asset. `assetFromReceipt` builds the asset from what the receipt extraction found; the two are
 *     linked both ways (asset `receipt_ids`, receipt `asset_id`, plus a [[wiki link]] in the Markdown).
 *   - The warranty end of an asset sets its reminder (`remind_at`, push on the phone) a few days before.
 *   - The deadline of an open case is a fact of the case. A task for it is only a proposal: while no task
 *     points to the case, the board shows one (`caseDeadlineProposals`).
 */

import { t } from "@kortex/i18n";
import "./i18n";

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 864e5;

/** Metadata key a purchase capture sets on the receipt row: create an asset once the receipt is read. */
export const POSSESSION_KEY = "possession";

/** True when the receipt still waits for its asset. */
export function wantsAsset(metadata: unknown): boolean {
  const m = (metadata ?? {}) as Record<string, unknown>;
  const p = m[POSSESSION_KEY] as { create_asset?: unknown } | undefined;
  return !!p && p.create_asset === true && typeof m.asset_id !== "string";
}

/** ISO day plus whole months (end of month clamps: 2026-01-31 + 1 = 2026-02-28). */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = total % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${String(nm + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/**
 * When the warranty reminder fires: `days` before the warranty ends, 09:00 UTC. Null when there is no
 * valid end or the end has passed. A reminder date already in the past (end within `days`) becomes now.
 */
export function warrantyRemindAt(warrantyUntil: string | null | undefined, days: number, now: Date): string | null {
  if (!warrantyUntil || !ISO_DAY.test(warrantyUntil)) return null;
  const end = Date.parse(`${warrantyUntil}T09:00:00Z`);
  if (Number.isNaN(end) || end <= now.getTime()) return null;
  const at = Math.max(end - days * DAY, now.getTime());
  return new Date(at).toISOString();
}

export interface ReceiptFacts {
  id: string;
  title: string;
  metadata: Record<string, unknown>;
}

export interface AssetDraft {
  title: string;
  content_md: string;
  metadata: Record<string, unknown>;
  remind_at: string | null;
}

const text = (v: unknown, max = 200): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** Name of the thing: the first line item that is not a fee, else the receipt title without its date. */
function thingName(r: ReceiptFacts): string {
  const items = Array.isArray(r.metadata.items) ? (r.metadata.items as { name?: unknown; price?: unknown }[]) : [];
  const named = items.map((i) => text(i?.name, 120)).filter((n): n is string => !!n && !/pfand|deposit|versand|shipping|rabatt|discount/i.test(n));
  const byPrice = [...items].sort((a, b) => Number(b?.price ?? 0) - Number(a?.price ?? 0)).map((i) => text(i?.name, 120)).find((n) => n && named.includes(n));
  const plain = r.title.replace(/\b\d{4}-\d{2}-\d{2}\b/g, "").replace(/\s+/g, " ").trim();
  return byPrice ?? named[0] ?? (plain || t("New thing"));
}

/** The asset a purchase receipt describes. Only fields the receipt carries are set; nothing is guessed. */
export function assetFromReceipt(r: ReceiptFacts, opts: { warrantyMonths: number; remindDays: number; now: Date }): AssetDraft {
  const date = text(r.metadata.date, 10);
  const purchase = date && ISO_DAY.test(date) ? date : undefined;
  const merchant = text(r.metadata.issuer);
  const warranty = purchase && opts.warrantyMonths > 0 ? addMonths(purchase, opts.warrantyMonths) : undefined;
  const title = thingName(r);
  const metadata: Record<string, unknown> = {
    ...(purchase ? { purchase_date: purchase } : {}),
    ...(merchant ? { merchant } : {}),
    ...(warranty ? { warranty_until: warranty } : {}),
    receipt_ids: [r.id],
  };
  const lines = [
    t("Bought {date} at {merchant}.", { date: purchase ?? "?", merchant: merchant ?? "?" }),
    "",
    `- ${t("Receipt")}: [[${r.title}]]`,
    ...(warranty ? [`- ${t("Warranty until")}: ${warranty}`] : []),
  ];
  return { title, content_md: lines.join("\n") + "\n", metadata, remind_at: warrantyRemindAt(warranty, opts.remindDays, opts.now) };
}

/** The line the receipt gets that links back to its asset. */
export const receiptAssetLine = (assetTitle: string): string => `\n- ${t("Asset")}: [[${assetTitle}]]\n`;

// --- Cases -------------------------------------------------------------------------------------

export interface CaseFacts {
  id: string;
  title: string;
  metadata: Record<string, unknown>;
}

export interface CaseDeadlineProposal {
  /** Stable id of the proposal on the board (`case:<id>`). */
  id: string;
  caseId: string;
  title: string;
  due: string;
}

export const CASE_PROPOSAL_PREFIX = "case:";

/**
 * Deadline proposals of open cases: a case with a deadline (today or later, or overdue but open) and no
 * task that comes from it (any status, also a dismissed = cancelled one). Sorted by deadline.
 */
export function caseDeadlineProposals(cases: readonly CaseFacts[], tasks: readonly { source_item_id: string | null }[]): CaseDeadlineProposal[] {
  const linked = new Set(tasks.map((x) => x.source_item_id).filter((x): x is string => !!x));
  return cases
    .filter((c) => {
      const deadline = c.metadata.deadline;
      return typeof deadline === "string" && ISO_DAY.test(deadline) && c.metadata.status !== "closed" && !linked.has(c.id);
    })
    .map((c) => ({ id: CASE_PROPOSAL_PREFIX + c.id, caseId: c.id, title: t("Deadline: {title}", { title: c.title }), due: c.metadata.deadline as string }))
    .sort((a, b) => a.due.localeCompare(b.due));
}
