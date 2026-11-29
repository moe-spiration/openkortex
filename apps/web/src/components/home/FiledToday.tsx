"use client";

import { t } from "@/i18n";
import { useCallback, useEffect, useState } from "react";
import { Ico } from "@/components/shell/icons";
import { deleteKeptCopy, getFiledToday, placeFiling, undoFiling } from "@/lib/api/originals-actions";
import { useShell } from "@/lib/shell/store";
import { isLiveData } from "@/lib/workspace-data";
import type { FiledEntry, FiledToday as FiledTodayData } from "@/server/originals/service";
import { filingLine } from "@/lib/originals/filing-view";

/**
 * "Abgelegt" (Home, under "Heute fällig"): what the filing assistant put into the folder in the last days,
 * "abgelegt von … nach …" with "Rückgängig"; files it asks "Wohin?" for; dropped copies (Doppelt/) with
 * "Löschen", which only asks md-sync to move the copy to `.kortex/trash/`. Nothing shown when empty.
 */
export function FiledTodayCard({ openNote }: { openNote: (id: string) => void }) {
  const { showToast } = useShell();
  const [data, setData] = useState<FiledTodayData | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  const load = useCallback(() => {
    if (!isLiveData()) return;
    void getFiledToday().then((r) => r.ok && setData(r.data));
  }, []);
  useEffect(load, [load]);

  const act = (key: string, run: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) => {
    setBusy((b) => ({ ...b, [key]: true }));
    void run().then((r) => {
      setBusy((b) => ({ ...b, [key]: false }));
      if (!r.ok) return showToast(t("Not saved: {error}", { error: r.error }));
      showToast(done);
      load();
    });
  };

  if (!data || (!data.filings.length && !data.copies.length)) return null;
  const row = (f: FiledEntry) => {
    const key = `f:${f.id}`;
    const canUndo = f.state === "filed" && f.by === "dropzone" && !f.requested;
    const asks = (f.state === "ask" || f.state === "undone") && !f.requested;
    return (
      <div key={key} className="fs-home-due">
        <span className="fs-home-due-cb" aria-hidden>
          <Ico name={asks ? "folder" : "check"} size={14} />
        </span>
        <button type="button" className="fs-home-due-t" onClick={() => openNote(f.id)}>
          <span className="fs-home-due-ttl e-clamp1">{f.toName ?? f.fromName ?? f.title}</span>
          <span className="fs-home-due-s e-clamp1">{filingLine(f, f.folderPath)}</span>
        </button>
        {canUndo && (
          <button type="button" className="kx-btn kx-btn--ghost kx-btn--sm" disabled={busy[key]} onClick={() => act(key, () => undoFiling(f.id), t("Undo requested: the file goes back to the dropzone."))}>
            {t("Undo")}
          </button>
        )}
        {asks && (
          <button
            type="button"
            className="kx-btn kx-btn--ghost kx-btn--sm"
            disabled={busy[key]}
            title={t("File it in {folder}", { folder: f.folderPath })}
            onClick={() => act(key, () => placeFiling(f.id), t("Filing requested."))}
          >
            {t("File here")}
          </button>
        )}
        {asks && f.proposal && (
          <button
            type="button"
            className="kx-btn kx-btn--ghost kx-btn--sm"
            disabled={busy[key]}
            title={t("File it next to the related files in {folder}", { folder: f.proposal })}
            onClick={() => act(key, () => placeFiling(f.id, undefined, "source"), t("Filing requested."))}
          >
            {t("Next to related files")}
          </button>
        )}
      </div>
    );
  };
  return (
    <section className="hm-bx" aria-label={t("Filed")}>
      <div className="hm-bx-h">
        <h2 className="e-h2">{t("Filed")}</h2>
      </div>
      <div>
        {data.filings.slice(0, 6).map(row)}
        {data.copies.slice(0, 4).map((c) => {
          const key = `c:${c.ref}`;
          return (
            <div key={key} className="fs-home-due">
              <span className="fs-home-due-cb" aria-hidden>
                <Ico name="clipboard" size={14} />
              </span>
              <button type="button" className="fs-home-due-t" onClick={() => openNote(c.id)}>
                <span className="fs-home-due-ttl e-clamp1">{c.name}</span>
                <span className="fs-home-due-s e-clamp1">{t("Copy of {title}, kept in Doppelt", { title: c.title })}</span>
              </button>
              <button
                type="button"
                className="kx-btn kx-btn--ghost kx-btn--sm"
                disabled={busy[key]}
                aria-label={t("Delete copy {name}", { name: c.name })}
                onClick={() => act(key, () => deleteKeptCopy(c.id, c.ref), t("The copy goes to the trash of the folder."))}
              >
                <Ico name="trash" size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
