"use client";

import { t, tn } from "@/i18n";
import { Library, RefreshCw, X } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { readTopic } from "@kortex/plugins";
import { excludeFromTopic } from "@/lib/api/actions";
import { useNotes } from "@/lib/notes/store";
import { useCopilotChat } from "@/lib/shell/copilot-chat";
import { COMMAND_SKILL, ORBIT_COMMANDS } from "@/lib/shell/orbit";
import { useShell } from "@/lib/shell/store";
import { isLiveData, type KnowledgeItem } from "@/lib/workspace-data";
import { TypeIcon } from "./icons";

/**
 * Topic page (plugin "topics") on the entry of a topic (type concept): what it collected and the agent's
 * update. The page itself is the note's Markdown: the agent writes "Current state", "New since last time",
 * "Contradictions" and "Open questions" (packages/plugins, bundled/topics.ts) at most once a day; "My notes"
 * is never overwritten. "Doesn't belong" takes an entry off the topic for good and makes the assignment stricter.
 */
export const TopicPanel = memo(function TopicPanel({ item, md }: { item: KnowledgeItem; md: string }) {
  const chat = useCopilotChat();
  const { openNote, showToast } = useShell();
  const notes = useNotes();
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const has = useMemo(() => readTopic(md).has, [md]);
  const linked = (item.topic?.items ?? []).filter((id) => !gone.has(id));
  const waiting = (item.topic?.pending ?? []).filter((id) => !gone.has(id));
  const rows = [...waiting.map((id) => ({ id, waiting: true })), ...[...linked].reverse().map((id) => ({ id, waiting: false }))]
    .map((r) => ({ ...r, entry: notes.items[r.id] }))
    .filter((r): r is typeof r & { entry: KnowledgeItem } => !!r.entry)
    .slice(0, 12);

  const update = () => {
    const skill = COMMAND_SKILL.thema;
    const cmd = ORBIT_COMMANDS.find((c) => c.id === "thema")?.cmd;
    if (!skill || !cmd) return;
    if (!chat.live) {
      showToast(t("The agent needs an account (not available in mock mode)"));
      return;
    }
    chat.send(`${cmd} ${item.title}`, { skill });
  };

  const exclude = (entry: KnowledgeItem) => {
    setGone((s) => new Set([...s, entry.id]));
    if (!isLiveData()) return;
    void excludeFromTopic(item.id, entry.id).then((r) => {
      if (!r.ok) {
        setGone((s) => new Set([...s].filter((id) => id !== entry.id)));
        showToast(r.error);
        return;
      }
      if (r.data.contentMd !== md) notes.applyServerEdit(item.id, { contentMd: r.data.contentMd, replacements: [] });
      showToast(t("“{title}” no longer belongs to this topic", { title: entry.title }));
    });
  };

  const meta = [
    linked.length ? tn(linked.length, "{n} entry", "{n} entries") : null,
    waiting.length ? tn(waiting.length, "{n} new", "{n} new") : null,
  ].filter(Boolean);

  return (
    <section className="fs-dos" aria-label={t("Topic page")}>
      <div className="fs-dos-h">
        <Library aria-hidden className="kx-ico kx-ico--sm" />
        <span className="fs-lbl">{t("Topic page")}</span>
        {meta.length > 0 && <span className="fs-dos-meta kx-num">{meta.join(" · ")}</span>}
      </div>
      <p className="fs-dos-p">
        {has.state
          ? t("Kortex collects new material for this topic and updates the current state, what is new, contradictions and open questions at most once a day. Your own notes are never overwritten.")
          : t("No state yet. New entries that fit this topic are collected here; the agent writes the sections at most once a day. Your own notes are never overwritten.")}
      </p>
      <div className="fs-dos-acts">
        <button type="button" className="kx-btn kx-btn--primary kx-btn--sm" onClick={update}>
          <RefreshCw aria-hidden className="kx-ico kx-ico--sm" />
          {t("Update topic")}
        </button>
      </div>
      {rows.length > 0 && (
        <div className="fs-dos-tl" role="group" aria-label={t("Entries of this topic")}>
          <div className="fs-lbl">{t("Entries of this topic")}</div>
          <ol>
            {rows.map(({ entry, waiting: isNew }) => (
              <li key={entry.id} style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <button type="button" className="fs-dos-e" style={{ flex: 1, minWidth: 0 }} onClick={() => openNote(entry.id)} title={entry.path}>
                  <span className="fs-dos-d kx-num">{isNew ? t("new") : entry.date.slice(5).replace("-", ".")}</span>
                  <TypeIcon type={entry.type} size={14} />
                  <span className="fs-dos-t">{entry.title}</span>
                </button>
                <button
                  type="button"
                  className="kx-btn kx-btn--ghost kx-btn--sm"
                  onClick={() => exclude(entry)}
                  title={t("Doesn't belong")}
                  aria-label={t("“{title}” doesn't belong to this topic", { title: entry.title })}
                >
                  <X aria-hidden className="kx-ico kx-ico--sm" />
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
});
