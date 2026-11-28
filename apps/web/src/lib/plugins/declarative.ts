"use client";

import { useEffect, useSyncExternalStore } from "react";
import { declaredSkills, declaredTemplates, textOf, type DeclarativeStore } from "@kortex/plugins";
import type { AgentSkillInfo } from "@/lib/agent-skills";
import type { CommandId } from "@/lib/shell/orbit";
import { isLiveData } from "@/lib/workspace-data";
import { getDeclarativePlugins } from "@/server/plugins/declarative-actions";

/*
 * The account's declarative plugins in the browser (packages/plugins/src/declarative.ts): loaded once
 * per page life in live mode, replaced after an upload, switch or removal in Settings > Plugins. The
 * agent page shows their skills as tiles, the new-note editor their templates. Mock mode has none.
 */

let store: DeclarativeStore = {};
let loaded = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Replaces the store (after a server action answered with the new one). */
export function setDeclarativeStore(next: DeclarativeStore): void {
  store = next;
  loaded = true;
  emit();
}

function load(): void {
  if (loaded || !isLiveData()) return;
  loaded = true;
  void getDeclarativePlugins().then((r) => {
    if (r.ok) setDeclarativeStore(r.data);
  });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The account's declarative plugins ({} while loading, in mock mode or without the database column). */
export function useDeclarativePlugins(): DeclarativeStore {
  useEffect(load, []);
  return useSyncExternalStore(subscribe, () => store, () => store);
}

/** Skills of enabled declarative plugins as agent tiles (no slash command: the tile starts them). */
export const declaredSkillInfos = (s: DeclarativeStore): AgentSkillInfo[] =>
  declaredSkills(s).map(({ plugin, id, skill }) => ({
    id,
    command: "" as CommandId,
    icon: "sparkles",
    tint: "#94A3B8",
    label: textOf(skill.label),
    help: textOf(skill.help),
    ...(skill.ask ? { ask: textOf(skill.ask) } : {}),
    ...(skill.prompt ? { prompt: textOf(skill.prompt) } : {}),
    plugin,
    declared: true,
  }));

/**
 * The request a declarative skill tile starts: its prompt, with the subject the user typed when the
 * skill asks for one; null when the user cancelled the question.
 */
export function declaredSkillRequest(sk: AgentSkillInfo, askUser: (question: string) => string | null): string | null {
  if (!sk.ask) return sk.prompt || sk.label;
  const subject = askUser(sk.ask)?.trim();
  if (!subject) return null;
  return sk.prompt ? `${sk.prompt}\n\n${subject}` : subject;
}

export interface DeclaredNoteTemplate {
  id: string;
  label: string;
  body: string;
}

/** Templates of enabled declarative plugins for the new-note editor, in the current language. */
export const declaredNoteTemplates = (s: DeclarativeStore): DeclaredNoteTemplate[] =>
  declaredTemplates(s).map(({ id, template }) => ({ id, label: textOf(template.label), body: textOf(template.body) }));
