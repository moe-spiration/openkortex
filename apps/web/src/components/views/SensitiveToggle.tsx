"use client";

import { useCallback, useEffect, useState } from "react";
import { Lock, LockOpen } from "lucide-react";
import { isSensitive, type SensitiveSets } from "@kortex/db";
import { t } from "@/i18n";
import { getSensitiveSets, setFolderSensitiveAction, setTagSensitiveAction } from "@/lib/api/actions";
import { useShell } from "@/lib/shell/store";
import { isLiveData } from "@/lib/workspace-data";

/*
 * "Sensitive" on a folder or tag: its entries get no model call (summary, OCR, tags, embeddings) and
 * stay out of radar, impulses, briefing and the AI's context. The entries themselves are never
 * changed; switching it off again is all it takes to undo it.
 */

const EMPTY: SensitiveSets = { folders: [], tags: [] };

/** The user's sensitive folders and tags, with an optimistic setter. Mock mode: nothing is sensitive. */
export function useSensitive() {
  const { showToast } = useShell();
  const [sets, setSets] = useState<SensitiveSets>(EMPTY);
  const live = isLiveData();
  useEffect(() => {
    if (!live) return;
    let alive = true;
    void getSensitiveSets().then((r) => alive && r.ok && setSets(r.data));
    return () => {
      alive = false;
    };
  }, [live]);
  const mark = useCallback(
    (kind: "folder" | "tag", name: string, on: boolean) => {
      if (!live) return showToast(t("Needs an account (not available in mock mode)"));
      const key = kind === "tag" ? name.toLowerCase().replace(/^#/, "") : name;
      const before = sets;
      const list = (l: readonly string[]) => (on ? [...l.filter((x) => x !== key), key] : l.filter((x) => x !== key));
      setSets(kind === "folder" ? { ...sets, folders: list(sets.folders) } : { ...sets, tags: list(sets.tags) });
      void (kind === "folder" ? setFolderSensitiveAction(name, on) : setTagSensitiveAction(name, on)).then((r) => {
        if (!r.ok) {
          setSets(before);
          return showToast(r.error);
        }
        showToast(on ? t("Marked sensitive: no AI for these entries") : t("No longer sensitive"));
      });
    },
    [live, sets, showToast],
  );
  return { sets, mark };
}

/** A quiet line above a folder's entries: shows and switches whether the folder is sensitive. */
export function SensitiveFolderToggle({ path }: { path: string }) {
  const { sets, mark } = useSensitive();
  const own = sets.folders.includes(path);
  const inherited = !own && isSensitive({ folder_path: path }, sets);
  return (
    <label className="kx-help" style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: inherited ? "default" : "pointer" }}>
      {own || inherited ? <Lock size={13} strokeWidth={1.75} aria-hidden /> : <LockOpen size={13} strokeWidth={1.75} aria-hidden />}
      <span>{inherited ? t("Sensitive through a parent folder: no AI for these entries") : t("Sensitive: no AI for this folder")}</span>
      <input type="checkbox" role="switch" className="kx-switch" checked={own || inherited} disabled={inherited} aria-label={t("Sensitive folder")} onChange={(e) => mark("folder", path, e.target.checked)} />
    </label>
  );
}

/** A small lock button next to a tag: marks it (with its subtags) sensitive or not. */
export function SensitiveTagButton({ tag, sets, mark }: { tag: string; sets: SensitiveSets; mark: (kind: "tag", name: string, on: boolean) => void }) {
  const on = sets.tags.includes(tag.toLowerCase());
  return (
    <button
      type="button"
      className="kc-ht-tog"
      aria-pressed={on}
      title={on ? t("Sensitive: no AI for entries with this tag") : t("Mark as sensitive")}
      aria-label={on ? t("#{tag} is sensitive, unmark", { tag }) : t("Mark #{tag} as sensitive", { tag })}
      onClick={() => mark("tag", tag, !on)}
      style={{ opacity: on ? 1 : 0.45 }}
    >
      {on ? <Lock aria-hidden size={13} strokeWidth={1.75} /> : <LockOpen aria-hidden size={13} strokeWidth={1.75} />}
    </button>
  );
}
