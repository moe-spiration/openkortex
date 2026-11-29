/*
 * Risk classes of agent tools (plan 2026-11-25, section 3 point 4). Every tool the agent can call
 * carries one. `read` changes nothing, `write` changes the user's own vault (undoable), and the last
 * three reach beyond it: `external` (something leaves Kortex: a mail, a hand-over to another app),
 * `money` (a payment, a purchase, an amount booked somewhere) and `deadline` (a due date the user is
 * then bound to). Those three are always a proposal, whatever autonomy the user gave the agent.
 * Pure and client-safe: the server enforces it, the UI explains it.
 */

export const RISK_CLASSES = ["read", "write", "external", "money", "deadline"] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];

/** Autonomy levels of the agent (the same values as kortex.agent_jobs.autonomy). */
export type Autonomy = "read" | "ask" | "self";

/** Classes that are proposals for every autonomy level. */
export const ALWAYS_PROPOSED: readonly RiskClass[] = ["external", "money", "deadline"];

export const isRiskClass = (v: unknown): v is RiskClass => typeof v === "string" && (RISK_CLASSES as readonly string[]).includes(v);

/** True when a tool of this class is never carried out without the user's confirmation. */
export const alwaysProposal = (risk: RiskClass): boolean => ALWAYS_PROPOSED.includes(risk);

/**
 * What happens with a call of this class at this autonomy level:
 *   run      carried out at once (reading; or a vault change at "self")
 *   propose  recorded as a proposal the user confirms
 *   deny     not offered at all (any change at "read")
 * The single place that decides it; agent tools, background jobs and plugins all ask here.
 */
export function riskDecision(risk: RiskClass, autonomy: Autonomy): "run" | "propose" | "deny" {
  if (risk === "read") return "run";
  if (autonomy === "read") return "deny";
  if (alwaysProposal(risk)) return "propose";
  return autonomy === "self" ? "run" : "propose";
}

/** The stricter of two classes (a call that writes and sets a due date is a `deadline`). */
export function stricter(a: RiskClass, b: RiskClass): RiskClass {
  const rank = (r: RiskClass) => (r === "read" ? 0 : r === "write" ? 1 : 2);
  return rank(b) > rank(a) ? b : a;
}
