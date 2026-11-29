"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { joinLines, parsePluginsState, resolveAll, settingsFields, splitLines, withEnabled, withSettings, type PluginKind, type ResolvedPlugin, type SettingsField } from "@kortex/plugins";
import { RowsCard, TextEditRow, ToggleRow, ValueRow, card } from "@/app/(workspace)/settings/rows";
import type { IconId } from "@/components/shell/icons";
import { t } from "@/i18n";
import type { UserSettingsUpdate } from "@/lib/mock/settings";
import { useSettings } from "@/lib/settings/store";
import { isLiveData } from "@/lib/workspace-data";
import { getPluginContext } from "@/server/plugins/actions";
import { DeclarativePluginsSection } from "./DeclarativePlugins";

/*
 * Settings > Plugins and the plugin part of Settings > Connectors, drawn from the manifests
 * (packages/plugins): one switch per plugin and, while it is on, a plain form of its settings. The
 * state is user_settings.plugins (only what the user changed is stored). Switching a plugin off
 * stops it and deletes nothing.
 */

/** Manifest icons are Lucide names; the settings rows use the shell's icon set. */
const ICON: Record<string, IconId> = {
  "notebook-tabs": "notebook",
  radar: "scan-search",
  sunrise: "sun",
  newspaper: "file-text",
  sparkles: "sparkles",
  target: "o-goal",
  "folder-search": "folder",
  "hard-drive": "folder",
};

function numberOptions(f: Extract<SettingsField, { kind: "number" }>) {
  const out: { value: string; label: string }[] = [];
  for (let v = f.min; v <= f.max + 1e-9 && out.length < 40; v = Math.round((v + f.step) * 1000) / 1000) out.push({ value: String(v), label: `${v}${f.unit ?? ""}` });
  return out;
}

function Fields({ r, onSet }: { r: ResolvedPlugin; onSet: (key: string, value: unknown) => void }) {
  const fields = settingsFields(r.plugin);
  if (!fields.length) return null;
  return (
    <>
      {fields.map((f) => {
        const value = r.settings[f.key] ?? f.default;
        if (f.kind === "boolean") return <ToggleRow key={f.key} label={f.label} help={f.help || undefined} on={value === true} onChange={(v) => onSet(f.key, v)} />;
        if (f.kind === "lines")
          return (
            <TextEditRow
              key={f.key}
              label={f.label}
              help={f.help || undefined}
              value={joinLines(value)}
              placeholder="–"
              onSave={(v) => {
                onSet(f.key, splitLines(v));
                return null;
              }}
            />
          );
        if (f.kind === "number")
          return (
            <ValueRow
              key={f.key}
              label={f.label}
              help={f.help || undefined}
              value={`${String(value)}${f.unit ?? ""}`}
              options={numberOptions(f)}
              selected={String(value)}
              onSelect={(v) => onSet(f.key, Number(v))}
            />
          );
        return (
          <ValueRow
            key={f.key}
            label={f.label}
            help={f.help || undefined}
            value={f.options.find((o) => o.value === value)?.label ?? String(value)}
            options={f.options}
            selected={String(value)}
            onSelect={(v) => onSet(f.key, v)}
          />
        );
      })}
    </>
  );
}

function statusHelp(r: ResolvedPlugin, all: readonly ResolvedPlugin[]): string {
  const help = r.plugin.help();
  if (r.on && r.missing.length) {
    const names = r.missing.map((id) => all.find((x) => x.plugin.id === id)?.plugin.label() ?? id).join(", ");
    return `${help} ${t("Waits for: {names}.", { names })}`;
  }
  if (!r.on && !r.explicit) return `${help} ${t("Off by default here, because a connected service does this already.")}`;
  return help;
}

/**
 * The plugins of one kind as rows. `extra` adds a block under a plugin while it is on (the Griply
 * connection card under the Griply connector).
 */
export function PluginRows({ kind, extra = {} }: { kind: PluginKind; extra?: Record<string, ReactNode> }) {
  const { user, updateUserSettings } = useSettings();
  const [connected, setConnected] = useState<string[]>([]);
  useEffect(() => {
    if (!isLiveData()) return;
    let alive = true;
    void getPluginContext().then((r) => alive && r.ok && setConnected(r.data.connected));
    return () => {
      alive = false;
    };
  }, []);
  const state = useMemo(() => parsePluginsState(user.plugins), [user.plugins]);
  const resolved = useMemo(() => resolveAll(state, { connected: new Set(connected) }), [state, connected]);
  const mine = resolved.filter((r) => r.plugin.kind === kind);
  if (!mine.length) return null;
  const save = (next: typeof state) => updateUserSettings({ plugins: next as UserSettingsUpdate["plugins"] });
  return (
    <>
      {mine.map((r) => (
        <div key={r.plugin.id} className="kxh-col" style={{ gap: 10 }}>
          <RowsCard>
            <ToggleRow
              icon={ICON[r.plugin.icon] ?? "layers"}
              label={r.plugin.label()}
              help={statusHelp(r, resolved)}
              on={r.on}
              onChange={(v) => save(withEnabled(state, r.plugin.id, v))}
            />
            {r.on && <Fields r={r} onSet={(key, value) => save(withSettings(state, r.plugin.id, { [key]: value }))} />}
          </RowsCard>
          {r.on && extra[r.plugin.id]}
        </div>
      ))}
    </>
  );
}

/** Settings > Plugins: the features that can be switched on and off. */
export function PluginsSettings() {
  return (
    <>
      <div className="kxh-col" style={{ ...card, gap: 2 }}>
        <strong className="kx-h-card">{t("Plugins")}</strong>
        <span className="kx-help">
          {t("Features you can switch off. Off means off: nothing runs and nothing costs, your entries stay as they are.")}
        </span>
      </div>
      <PluginRows kind="feature" />
      <DeclarativePluginsSection />
    </>
  );
}
