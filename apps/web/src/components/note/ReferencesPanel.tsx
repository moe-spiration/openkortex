"use client";

import { Link2, Search, X } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { splitRef, type ConnectionReference } from "@kortex/plugins";
import { intlLocale, t } from "@/i18n";
import { findReferences, getReferenceConnectors, getReferences, setExternalRefs, type ReferenceConnector } from "@/server/connections/actions";
import { useShell } from "@/lib/shell/store";
import { isLiveData, type KnowledgeItem } from "@/lib/workspace-data";

/**
 * References of a case or an asset (plugins "cases" / "possessions"): pointers to contracts and amounts
 * in a connected tool. Only "<provider>:<kind>:<id>" is stored (metadata.external_refs); name, amount
 * and date are read live and never copied into the entry. Without a connected tool the stored
 * references show as plain text.
 */

const money = (r: ConnectionReference) =>
  r.amount === undefined ? null : new Intl.NumberFormat(intlLocale(), r.currency ? { style: "currency", currency: r.currency } : { maximumFractionDigits: 2 }).format(r.amount);

const DATE_LABEL: Record<string, () => string> = {
  notice: () => t("notice by"),
  ends: () => t("ends"),
  booked: () => t("booked"),
};

function line(r: ConnectionReference): string {
  const parts = [money(r), r.interval, r.counterparty, r.date ? `${DATE_LABEL[r.dateLabel ?? ""]?.() ?? ""} ${new Date(r.date).toLocaleDateString(intlLocale())}`.trim() : null];
  return parts.filter(Boolean).join(" · ");
}

export const ReferencesPanel = memo(function ReferencesPanel({ item }: { item: KnowledgeItem }) {
  const { showToast } = useShell();
  const initial = useMemo(() => (Array.isArray(item.metadata?.external_refs) ? (item.metadata.external_refs as unknown[]).filter((r): r is string => typeof r === "string") : []), [item.metadata]);
  const [refs, setRefs] = useState<string[]>(initial);
  const [connectors, setConnectors] = useState<ReferenceConnector[]>([]);
  const [live, setLive] = useState<Record<string, ConnectionReference>>({});
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ConnectionReference[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => setRefs(initial), [initial]);

  useEffect(() => {
    if (!isLiveData()) return;
    void getReferenceConnectors().then((r) => r.ok && setConnectors(r.data));
  }, []);

  const connected = connectors.filter((c) => c.state === "connected");
  const refKey = refs.join("\n");
  useEffect(() => {
    for (const c of connected) {
      const mine = refs.filter((r) => r.startsWith(`${c.provider}:`));
      if (mine.length) void getReferences(c.provider, mine).then((r) => r.ok && setLive((l) => ({ ...l, ...r.data })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refKey, connectors]);

  if (!refs.length && !connected.length) return null;

  const save = (next: string[]) => {
    const before = refs;
    setRefs(next);
    void setExternalRefs(item.id, next).then((r) => {
      if (!r.ok) {
        setRefs(before);
        showToast(r.error);
      }
    });
  };

  const search = async () => {
    const c = connected[0];
    if (!c || busy) return;
    setBusy(true);
    const r = await findReferences(c.provider, query);
    setBusy(false);
    if (!r.ok) return showToast(r.error);
    setHits(r.data);
    setLive((l) => ({ ...l, ...Object.fromEntries(r.data.map((x) => [x.ref, x])) }));
  };

  const labelOf = (provider: string) => connectors.find((c) => c.provider === provider)?.label ?? provider;

  return (
    <section className="kx-card" style={{ display: "grid", gap: 8, margin: "12px 0" }} data-testid="references-panel">
      <strong className="kx-h-card" style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <Link2 size={14} aria-hidden /> {t("References")}
      </strong>
      {refs.map((ref) => {
        const r = live[ref];
        const parts = splitRef(ref);
        return (
          <div key={ref} className="kxh-row" style={{ gap: 8 }}>
            <span className="kxh-col kxh-grow" style={{ gap: 2 }}>
              <span>{r?.title ?? `${labelOf(parts?.provider ?? "")} · ${parts?.id ?? ref}`}</span>
              <span className="kx-help">{r ? line(r) : t("Not readable right now (the tool is off or not connected).")}</span>
            </span>
            <button type="button" className="kx-btn kx-btn--ghost kx-btn--sm" aria-label={t("Remove reference")} onClick={() => save(refs.filter((x) => x !== ref))}>
              <X size={14} aria-hidden />
            </button>
          </div>
        );
      })}
      {connected.length > 0 && (
        <div style={{ display: "grid", gap: 6 }}>
          <div className="kxh-row" style={{ gap: 8 }}>
            <span className="kx-control kxh-grow">
              <input
                aria-label={t("Search contracts and amounts in {tool}", { tool: connected[0]!.label })}
                placeholder={t("Search contracts and amounts in {tool}", { tool: connected[0]!.label })}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void search()}
              />
            </span>
            <button type="button" className="kx-btn kx-btn--secondary kx-btn--sm" disabled={busy} onClick={() => void search()}>
              <Search size={14} aria-hidden /> {t("Search")}
            </button>
          </div>
          {hits && !hits.length && <span className="kx-help">{t("Nothing found.")}</span>}
          {hits
            ?.filter((h) => !refs.includes(h.ref))
            .slice(0, 8)
            .map((h) => (
              <button key={h.ref} type="button" className="kx-btn kx-btn--ghost kx-btn--sm" style={{ justifyContent: "flex-start", textAlign: "left" }} onClick={() => save([...refs, h.ref].slice(0, 20))}>
                {h.title}
                {line(h) && <span className="kx-help"> · {line(h)}</span>}
              </button>
            ))}
        </div>
      )}
    </section>
  );
});
