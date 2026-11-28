import { t } from "@kortex/i18n";
import type { z } from "zod";
import "./i18n";
import type { KortexPlugin } from "./manifest";
import { BUDGET_SHARE_KEY, settingsSchema } from "./state";

/*
 * A simple generic settings form from a plugin's Zod schema: web and Android render the same field
 * list. Only the field kinds plugins use so far: switch, number (with range and step), choice, lines.
 * Anything else is not shown (it keeps its default).
 */

export type SettingsField =
  | { key: string; kind: "boolean"; label: string; help: string; default: boolean }
  | { key: string; kind: "number"; label: string; help: string; default: number; min: number; max: number; step: number; unit?: string }
  | { key: string; kind: "choice"; label: string; help: string; default: string; options: { value: string; label: string }[] }
  /** A short list of text lines (sources, folders); edited as one line, entries separated by ";". */
  | { key: string; kind: "lines"; label: string; help: string; default: string[] };

interface Def {
  type: string;
  innerType?: z.ZodType;
  defaultValue?: unknown;
}
const defOf = (s: z.ZodType): Def => (s as unknown as { _zod: { def: Def } })._zod.def;

/** The field without its default / optional wrappers, and its default value. */
function unwrap(s: z.ZodType): { inner: z.ZodType; fallback: unknown } {
  let cur = s;
  let fallback: unknown;
  for (let i = 0; i < 5; i++) {
    const d = defOf(cur);
    if (d.type === "default" || d.type === "prefault") {
      const v = d.defaultValue;
      fallback ??= typeof v === "function" ? (v as () => unknown)() : v;
      cur = d.innerType!;
    } else if (d.type === "optional" || d.type === "nullable") cur = d.innerType!;
    else break;
  }
  return { inner: cur, fallback };
}

/** Form fields of a plugin's settings, labels in the current language. */
export function settingsFields(p: KortexPlugin): SettingsField[] {
  const shape = settingsSchema(p).shape as Record<string, z.ZodType>;
  const out: SettingsField[] = [];
  for (const [key, schema] of Object.entries(shape)) {
    const { inner, fallback } = unwrap(schema);
    const text =
      key === BUDGET_SHARE_KEY
        ? { label: t("Share of the daily AI budget"), help: t("This plugin stops for the day once it has used this share; the daily budget stays the limit.") }
        : { label: p.settingsLabels?.[key]?.label() ?? key, help: p.settingsLabels?.[key]?.help?.() ?? "" };
    const type = defOf(inner).type;
    if (type === "boolean") out.push({ key, kind: "boolean", ...text, default: fallback === true });
    else if (type === "number") {
      const n = inner as unknown as { minValue: number | null; maxValue: number | null; isInt?: boolean };
      const min = n.minValue ?? 0;
      const max = n.maxValue ?? 100;
      const step = key === BUDGET_SHARE_KEY ? 25 : n.isInt ? 1 : (max - min) / 10;
      out.push({ key, kind: "number", ...text, default: typeof fallback === "number" ? fallback : min, min, max, step, ...(key === BUDGET_SHARE_KEY ? { unit: "%" } : {}) });
    } else if (type === "array") {
      out.push({ key, kind: "lines", ...text, default: Array.isArray(fallback) ? fallback.map(String) : [] });
    } else if (type === "enum") {
      const values = (inner as unknown as { options: string[] }).options;
      out.push({
        key,
        kind: "choice",
        ...text,
        default: typeof fallback === "string" ? fallback : values[0]!,
        options: values.map((value) => ({ value, label: p.settingsLabels?.[key]?.options?.[value]?.() ?? value })),
      });
    }
  }
  return out;
}

/** Next value of a number field when tapped (Android cycles through the steps). */
export function nextNumber(f: Extract<SettingsField, { kind: "number" }>, current: number): number {
  const next = Math.round((current + f.step) * 1000) / 1000;
  return next > f.max ? f.min : next;
}

/** The entries of a lines field as one editable line ("a; b; c"). */
export const joinLines = (v: unknown): string => (Array.isArray(v) ? v.filter((x) => typeof x === "string").join("; ") : "");

/** One edited line back to its entries (split at ";" or new lines, empty ones dropped). */
export const splitLines = (s: string): string[] =>
  s
    .split(/[;\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
