"use client";

import { useCallback, useEffect, useState } from "react";
import type { KortexPlugin } from "@kortex/plugins";
import { useShell } from "@/lib/shell/store";
import { isLiveData } from "@/lib/workspace-data";
import { connectConnection, disconnectConnection, getConnectionStatus } from "@/server/connections/actions";
import type { ConnectionStatus } from "@/server/connections/remote-mcp";
import { card } from "@/app/(workspace)/settings/rows";
import { intlLocale, t } from "@/i18n";

/**
 * Sign-in card of a connector whose manifest declares a remote MCP `connection` (Settings > Connectors,
 * under its switch). The user pastes the server address and signs in at the tool; the tokens stay on
 * the server. Read only: Kortex shows references, it changes nothing there.
 */
export function ConnectionCard({ plugin, fixedUrl, intro }: { plugin: KortexPlugin; fixedUrl?: string; intro?: string }) {
  const provider = plugin.connection!.provider;
  const name = plugin.label();
  const { showToast } = useShell();
  const live = isLiveData();
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A declarative connector signs in at the address of its manifest only (the server enforces it too).
  const [url, setUrl] = useState(fixedUrl ?? "");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    const r = await getConnectionStatus(provider);
    if (r.ok) {
      setStatus(r.data);
      setUrl((u) => u || r.data.serverUrl || "");
    } else setError(r.error);
  }, [provider]);

  useEffect(() => {
    if (live) void load();
  }, [live, load]);

  // Back from the tool's sign-in page (?connection=<provider>&result=connected|failed, set by the callback route).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("connection") !== provider) return;
    if (q.get("result") === "failed") setError(t("The sign-in at {tool} did not work. Start it again.", { tool: name }));
    if (q.get("result") === "connected") showToast(t("{tool} is connected", { tool: name }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async () => {
    if (busy || !url.trim()) return;
    setBusy(true);
    setError(null);
    const r = await connectConnection(provider, url);
    if (!r.ok) {
      setBusy(false);
      return setError(r.error);
    }
    setStatus(r.data.status);
    if (r.data.url) window.location.assign(r.data.url);
    else setBusy(false);
  };

  const disconnect = async () => {
    if (busy) return;
    if (!confirming) return setConfirming(true);
    setConfirming(false);
    setBusy(true);
    const r = await disconnectConnection(provider);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setError(null);
    setStatus(r.data);
    showToast(t("{tool} disconnected", { tool: name }));
  };

  const connected = status?.state === "connected";
  const label = t("Address of the {tool} MCP server", { tool: name });
  return (
    <div style={{ ...card, display: "grid", gap: 10 }} data-testid={`connection-card-${provider}`}>
      <div className="kxh-row" style={{ gap: 12 }}>
        <span className="kx-help kxh-grow">{intro ?? t("Kortex only reads: entries point at contracts and amounts there and show their current values.")}</span>
        {live && status && (
          <span className={`kx-status ${connected ? "kx-status--done" : "kx-status--progress"}`}>
            {connected ? t("Connected") : status.state === "pending" ? t("Sign-in open") : t("Off")}
          </span>
        )}
      </div>
      {!live ? (
        <span className="kx-help">{t("Available with an account.")}</span>
      ) : !status && !error ? (
        <span className="kx-help">{t("Loading")}</span>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {connected && status.connectedAt && <span className="kx-help">{t("Connected on {date}.", { date: new Date(status.connectedAt).toLocaleDateString(intlLocale()) })}</span>}
          <span className="kx-label">{label}</span>
          <div className="kxh-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <span className="kx-control kxh-grow" style={{ minWidth: 220 }}>
              <input
                aria-label={label}
                placeholder="https://"
                value={url}
                readOnly={!!fixedUrl}
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void connect()}
              />
            </span>
            <button type="button" className={`kx-btn kx-btn--sm ${connected ? "kx-btn--secondary" : "kx-btn--primary"}`} disabled={busy || !url.trim()} onClick={() => void connect()}>
              {connected ? t("Connect again") : t("Connect")}
            </button>
            {status && status.state !== "off" && (
              <button
                type="button"
                className={`kx-btn kx-btn--sm ${confirming ? "kx-btn--danger" : "kx-btn--ghost"}`}
                disabled={busy}
                onBlur={() => setConfirming(false)}
                onClick={() => void disconnect()}
              >
                {confirming ? t("Really disconnect?") : t("Disconnect")}
              </button>
            )}
          </div>
          {!connected && !fixedUrl && <span className="kx-help">{plugin.connection!.serverHint()}</span>}
        </div>
      )}
      {error && <span className="kx-help kx-help--error">{error}</span>}
    </div>
  );
}
