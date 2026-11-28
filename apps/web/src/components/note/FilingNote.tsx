"use client";

import { t } from "@/i18n";
import { useState } from "react";
import { getOriginalLink, placeFiling, undoFiling } from "@/lib/api/originals-actions";
import { filingLine } from "@/lib/originals/filing-view";
import { useShell } from "@/lib/shell/store";
import { isLiveData, type KnowledgeItem } from "@/lib/workspace-data";
import { NIco } from "./icons";

/**
 * The original next to the entry (note sheet footer): "abgelegt von … nach …" with "Rückgängig", the
 * "Wohin?" question with "Hier ablegen", and "Original öffnen" (display cache, or fetched from the PC).
 * md-sync does every move; the buttons only ask for it.
 */
export function FilingNote({ item }: { item: KnowledgeItem }) {
  const { showToast } = useShell();
  const [busy, setBusy] = useState(false);
  const f = item.filing ?? null;
  const hasOriginal = !!f?.originalName || !!item.source?.file;
  if (!isLiveData() || (!f && !hasOriginal)) return null;
  const folder = item.path.includes("/") ? item.path.slice(0, item.path.lastIndexOf("/")) : "";
  const line = f ? filingLine(f, folder) : "";
  const canUndo = f?.state === "filed" && f.by === "dropzone" && !f.requested;
  const asks = (f?.state === "ask" || f?.state === "undone") && !f?.requested;

  const run = (p: Promise<{ ok: true } | { ok: false; error: string }>, done: string) => {
    setBusy(true);
    void p.then((r) => {
      setBusy(false);
      showToast(r.ok ? done : t("Not saved: {error}", { error: r.error }));
    });
  };
  const open = () => {
    setBusy(true);
    void getOriginalLink(item.id).then((r) => {
      setBusy(false);
      if (!r.ok) return showToast(t("Not saved: {error}", { error: r.error }));
      if (r.data.state === "ready") window.open(r.data.url, "_blank", "noopener,noreferrer");
      else if (r.data.state === "requested") showToast(t("The original is on your PC. Kortex is fetching it, try again in a minute."));
      else showToast(t("No original stored for this entry."));
    });
  };

  return (
    <div className="kx-md-note" role="group" aria-label={t("Original")}>
      <NIco name="file" size={12} />
      <span>
        {f?.originalName && <span className="kx-mono">{f.originalName}</span>}
        {line && <span className="kx-meta"> {line}</span>}{" "}
        {hasOriginal && (
          <button type="button" className="kx-linkbtn" disabled={busy} onClick={open}>
            {t("Open original")}
          </button>
        )}
        {canUndo && (
          <>
            {" · "}
            <button type="button" className="kx-linkbtn" disabled={busy} onClick={() => run(undoFiling(item.id), t("Undo requested: the file goes back to the dropzone."))}>
              {t("Undo")}
            </button>
          </>
        )}
        {asks && (
          <>
            {" · "}
            <button
              type="button"
              className="kx-linkbtn"
              disabled={busy}
              title={t("File it in {folder}", { folder: folder || "/" })}
              onClick={() => run(placeFiling(item.id), t("Filing requested."))}
            >
              {t("File here")}
            </button>
            {f?.proposal && (
              <>
                {" · "}
                <button
                  type="button"
                  className="kx-linkbtn"
                  disabled={busy}
                  title={t("File it next to the related files in {folder}", { folder: f.proposal })}
                  onClick={() => run(placeFiling(item.id, undefined, "source"), t("Filing requested."))}
                >
                  {t("Next to related files")}
                </button>
              </>
            )}
          </>
        )}
      </span>
    </div>
  );
}
