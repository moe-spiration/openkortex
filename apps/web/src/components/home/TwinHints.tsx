"use client";

import { getLocale } from "@kortex/i18n";
import { hintKindLabel, type TwinHint, type TwinVote } from "@kortex/plugins";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { Network, ThumbsDown, ThumbsUp } from "lucide-react";
import { t } from "@/i18n";
import { usePluginEnabled } from "@/lib/settings/store";
import { useShell } from "@/lib/shell/store";
import { isLiveData } from "@/lib/workspace-data";
import { getTwinHints, rateTwinHintAction } from "@/server/plugins/actions";

/*
 * The digital twin's hints on Today (decision 7): at most three a week, collected here instead of
 * being pushed; each with "helpful / not helpful", which the next weekly update uses. Only while the
 * opt-in plugin "twin" is on; the hints also stand on the twin's profile page (vault, Android).
 */

export function TwinHints({ section, openNote }: { section: (label: string, aside: ReactNode, body: ReactNode) => ReactNode; openNote: (id: string) => void }) {
  const on = usePluginEnabled("twin");
  const { showToast } = useShell();
  const [data, setData] = useState<{ week: string; hints: TwinHint[] } | null>(null);

  useEffect(() => {
    if (!on || !isLiveData()) return;
    let off = false;
    void getTwinHints().then((r) => {
      if (!off && r.ok && r.data.on) setData({ week: r.data.week, hints: r.data.hints });
    });
    return () => {
      off = true;
    };
  }, [on]);

  if (!on || !data || !data.hints.length) return null;
  const locale = getLocale() === "de" ? "de" : "en";

  const vote = async (h: TwinHint, v: TwinVote) => {
    const next = h.feedback === v ? null : v;
    const before = data;
    const withVote = (x: TwinHint): TwinHint => {
      if (x.id !== h.id) return x;
      const { feedback: _old, ...rest } = x;
      void _old;
      return next ? { ...rest, feedback: next } : rest;
    };
    setData({ ...data, hints: data.hints.map(withVote) });
    const r = await rateTwinHintAction(data.week, h.id, next);
    if (!r.ok) {
      setData(before);
      showToast(t("Not saved: {error}", { error: r.error }));
    } else if (next === "not_helpful") showToast(t("Noted. The twin will show fewer hints like this."));
  };

  return section(
    t("Hints"),
    <Link href="/graph?center=twin" className="rzh-icolink" aria-label={t("Twin in the graph")} title={t("Twin in the graph")}>
      <Network aria-hidden />
    </Link>,
    data.hints.map((h) => (
      <div key={h.id} className="rzh-hint">
        <div className="rzh-hint-k">{hintKindLabel(h.kind, locale)}</div>
        <p className="rzh-hint-t">{h.text}</p>
        <div className="rzh-hint-f">
          {h.sources.slice(0, 3).map((s) => (
            <button key={s.id} type="button" className="rzh-hint-src" onClick={() => openNote(s.id)}>
              {s.title}
            </button>
          ))}
          <span className="rzh-hint-vote">
            <button type="button" aria-pressed={h.feedback === "helpful"} aria-label={t("Helpful")} title={t("Helpful")} onClick={() => void vote(h, "helpful")}>
              <ThumbsUp aria-hidden />
            </button>
            <button type="button" aria-pressed={h.feedback === "not_helpful"} aria-label={t("Not helpful")} title={t("Not helpful")} onClick={() => void vote(h, "not_helpful")}>
              <ThumbsDown aria-hidden />
            </button>
          </span>
        </div>
      </div>
    )),
  );
}
