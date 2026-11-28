"use client";

import { useRef, useState } from "react";
import { contributionCounts, declaredConnectionPlugin, declaredConnectors, textOf, type DeclaredPlugin } from "@kortex/plugins";
import { RowsCard, card } from "@/app/(workspace)/settings/rows";
import { t, tn } from "@/i18n";
import { setDeclarativeStore, useDeclarativePlugins } from "@/lib/plugins/declarative";
import { useShell } from "@/lib/shell/store";
import { isLiveData } from "@/lib/workspace-data";
import { installDeclarativePlugin, removeDeclarativePlugin, setDeclarativePluginEnabled } from "@/server/plugins/declarative-actions";
import { ConnectionCard } from "./ConnectionCard";

/*
 * Settings > Plugins, plugins without code (packages/plugins/src/declarative.ts): one JSON file each,
 * from the vault folder .kortex/plugins/ or uploaded here. They bring agent skills, templates and
 * connectors to remote MCP servers; nothing in them runs as code. Switching one off or removing it
 * never deletes an entry.
 */

type StoreResult = Awaited<ReturnType<typeof setDeclarativePluginEnabled>>;

function summary(p: DeclaredPlugin): string {
  const c = contributionCounts(p.manifest);
  const parts = [
    c.skills ? tn(c.skills, "{n} skill", "{n} skills") : null,
    c.templates ? tn(c.templates, "{n} template", "{n} templates") : null,
    c.connectors ? tn(c.connectors, "{n} connector", "{n} connectors") : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

function PluginCard({ p, busy, onSwitch, onRemove }: { p: DeclaredPlugin; busy: boolean; onSwitch: (on: boolean) => void; onRemove: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const m = p.manifest;
  const name = textOf(m.name);
  const from = p.source === "vault" ? t("From your folder: .kortex/plugins/{file}", { file: p.file ?? `${m.id}.json` }) : t("Added as a file");
  return (
    <div className="kxh-col" style={{ gap: 10 }} data-testid={`declarative-plugin-${m.id}`}>
      <RowsCard>
        <label className="kxh-row" style={{ gap: 14, minHeight: 60, cursor: "pointer" }}>
          <span className="kxh-col kxh-grow" style={{ gap: 1 }}>
            <span className="kxh-row" style={{ gap: 8 }}>
              <span style={{ fontSize: "calc(13px * var(--kx-fs, 1))" }}>{name}</span>
              <span className="kx-badge">{t("declarative")}</span>
              <span className="kx-help">{m.version}</span>
            </span>
            {m.description && <span className="kx-help">{textOf(m.description)}</span>}
            <span className="kx-help">
              {summary(p)} · {from}
            </span>
          </span>
          <input type="checkbox" className="kx-switch" checked={p.enabled} disabled={busy} onChange={(e) => onSwitch(e.target.checked)} aria-label={name} />
        </label>
        {p.source === "upload" ? (
          <div className="kxh-row" style={{ gap: 8, minHeight: 48 }}>
            <span className="kx-help kxh-grow">{t("Removing it keeps every entry you made with it.")}</span>
            <button
              type="button"
              className={`kx-btn kx-btn--sm ${confirming ? "kx-btn--danger" : "kx-btn--ghost"}`}
              disabled={busy}
              onBlur={() => setConfirming(false)}
              onClick={() => (confirming ? (setConfirming(false), onRemove()) : setConfirming(true))}
            >
              {confirming ? t("Really remove?") : t("Remove")}
            </button>
          </div>
        ) : (
          <div className="kxh-row" style={{ minHeight: 48 }}>
            <span className="kx-help">{t("To remove it, delete the file in your folder. Your entries stay.")}</span>
          </div>
        )}
      </RowsCard>
      {p.enabled &&
        declaredConnectors({ [m.id]: p }).map((d) => (
          <ConnectionCard
            key={d.provider}
            plugin={declaredConnectionPlugin(d)}
            fixedUrl={d.connector.url}
            intro={d.connector.readOnly ? t("Read only: the agent may use the tools this plugin declares as reading.") : t("The agent may read there; anything that changes something there is only proposed and waits for your confirmation.")}
          />
        ))}
    </div>
  );
}

/** The list of plugins without code and "Add plugin (file)". */
export function DeclarativePluginsSection() {
  const store = useDeclarativePlugins();
  const { showToast } = useShell();
  const live = isLiveData();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const plugins = Object.values(store).sort((a, b) => textOf(a.manifest.name).localeCompare(textOf(b.manifest.name)));

  const run = async (fn: () => Promise<StoreResult>, done?: string) => {
    setBusy(true);
    const r = await fn();
    setBusy(false);
    if (!r.ok) return setErrors(r.error);
    setErrors(null);
    setDeclarativeStore(r.data);
    if (done) showToast(done);
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (fileRef.current) fileRef.current.value = "";
    if (file.size > 64 * 1024) return setErrors(t("The file is larger than 64 KB."));
    const text = await file.text();
    await run(() => installDeclarativePlugin(text), t("Plugin added"));
  };

  return (
    <>
      <div className="kxh-col" style={{ ...card, gap: 8 }}>
        <div className="kxh-row" style={{ gap: 12 }}>
          <span className="kxh-col kxh-grow" style={{ gap: 2 }}>
            <strong className="kx-h-card">{t("Plugins without code")}</strong>
            <span className="kx-help">
              {t("A plugin file brings skills for the agent, templates and connectors to MCP servers. Nothing in it runs as code. Put files into .kortex/plugins/ in your folder or add one here.")}
            </span>
          </span>
          <button type="button" className="kx-btn kx-btn--sm kx-btn--secondary" disabled={!live || busy} onClick={() => fileRef.current?.click()}>
            {t("Add plugin (file)")}
          </button>
          <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => void upload(e.target.files?.[0])} aria-label={t("Add plugin (file)")} />
        </div>
        {!live && <span className="kx-help">{t("Available with an account.")}</span>}
        {errors && <span className="kx-help kx-help--error">{errors}</span>}
      </div>
      {plugins.map((p) => (
        <PluginCard
          key={p.manifest.id}
          p={p}
          busy={busy}
          onSwitch={(on) => void run(() => setDeclarativePluginEnabled(p.manifest.id, on))}
          onRemove={() => void run(() => removeDeclarativePlugin(p.manifest.id), t("Plugin removed"))}
        />
      ))}
    </>
  );
}

