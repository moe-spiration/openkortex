import { joinLines, nextNumber, resolveAll, settingsFields, withEnabled, withSettings, type PluginKind, type PluginsState, type ResolvedPlugin } from "@kortex/plugins";
import { t } from "../i18n";

/*
 * Settings > Plugins and Connectors on the phone, from the plugin manifests (packages/plugins), like
 * the web pages: one switch per plugin and, while it is on, its settings as rows (a number steps on
 * tap, a choice cycles). The state is user_settings.plugins; only what the user changed is stored.
 * Pure, covered by tests.
 */

export type PluginRow =
  | { kind: "toggle"; on: boolean; label: string; help: string; next: PluginsState }
  | { kind: "value"; label: string; help: string; value: string; next: PluginsState };

function helpOf(r: ResolvedPlugin, all: readonly ResolvedPlugin[]): string {
  const help = r.plugin.help();
  if (r.on && r.missing.length) {
    const names = r.missing.map((id) => all.find((x) => x.plugin.id === id)?.plugin.label() ?? id).join(", ");
    return `${help} ${t("Waits for: {names}.", { names })}`;
  }
  return help;
}

/** Rows for the plugins of one kind; each row carries the state its tap would store. */
export function pluginRows(state: PluginsState, kind: PluginKind): PluginRow[] {
  const all = resolveAll(state);
  const rows: PluginRow[] = [];
  for (const r of all.filter((x) => x.plugin.kind === kind)) {
    const id = r.plugin.id;
    rows.push({ kind: "toggle", on: r.on, label: r.plugin.label(), help: helpOf(r, all), next: withEnabled(state, id, !r.on) });
    if (!r.on) continue;
    for (const f of settingsFields(r.plugin)) {
      const cur = r.settings[f.key] ?? f.default;
      if (f.kind === "boolean") rows.push({ kind: "toggle", on: cur === true, label: f.label, help: f.help, next: withSettings(state, id, { [f.key]: cur !== true }) });
      else if (f.kind === "number") {
        const n = typeof cur === "number" ? cur : f.default;
        rows.push({ kind: "value", label: f.label, help: f.help, value: `${n}${f.unit ? ` ${f.unit}` : ""}`, next: withSettings(state, id, { [f.key]: nextNumber(f, n) }) });
      } else if (f.kind === "lines") {
        // Lists (sources, folders) are edited on the web or in the desktop app; the phone shows them.
        rows.push({ kind: "value", label: f.label, help: [f.help, t("Change this on the web or in the desktop app.")].filter(Boolean).join(" "), value: joinLines(cur) || "–", next: state });
      } else {
        const i = Math.max(0, f.options.findIndex((o) => o.value === cur));
        const next = f.options[(i + 1) % f.options.length]!;
        rows.push({ kind: "value", label: f.label, help: f.help, value: f.options[i]?.label ?? String(cur), next: withSettings(state, id, { [f.key]: next.value }) });
      }
    }
  }
  return rows;
}
