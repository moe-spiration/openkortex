"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { addColumn, columnLabel, moveColumn, removeColumn, renameColumn, type TaskColumn } from "@kortex/db/task-board";
import { t } from "@/i18n";

/**
 * The user's own board columns (Anzeige popover): add, rename, sort and remove. Removing a column
 * touches no task: its tasks fall back into a column by state and due date. The board always keeps
 * one done column and one more. Errors come back as text for the toast.
 */
export function TaskColumnsEditor({ columns, onChange }: { columns: TaskColumn[]; onChange: (next: TaskColumn[]) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const apply = (fn: () => TaskColumn[]) => {
    try {
      setError(null);
      onChange(fn());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <div style={{ display: "grid", gap: 6 }} data-testid="task-columns-editor">
      <span className="rz-pop-label">{t("Own columns")}</span>
      {columns.map((c, i) => (
        <div key={c.id} style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <input
            className="rz-kc-in"
            style={{ flex: 1, minWidth: 0 }}
            aria-label={t("Name of the column")}
            defaultValue={columnLabel(c)}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v && v !== columnLabel(c)) apply(() => renameColumn(columns, c.id, v));
            }}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          />
          <button type="button" className="rz-icon" aria-label={t("Move up")} disabled={i === 0} onClick={() => apply(() => moveColumn(columns, c.id, -1))}>
            <ArrowUp size={13} strokeWidth={1.75} />
          </button>
          <button type="button" className="rz-icon" aria-label={t("Move down")} disabled={i === columns.length - 1} onClick={() => apply(() => moveColumn(columns, c.id, 1))}>
            <ArrowDown size={13} strokeWidth={1.75} />
          </button>
          <button type="button" className="rz-icon" aria-label={t("Remove column {name}", { name: columnLabel(c) })} onClick={() => apply(() => removeColumn(columns, c.id))}>
            <Trash2 size={13} strokeWidth={1.75} />
          </button>
        </div>
      ))}
      <form
        style={{ display: "flex", gap: 4 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          apply(() => addColumn(columns, name));
          setName("");
        }}
      >
        <input className="rz-kc-in" style={{ flex: 1, minWidth: 0 }} aria-label={t("New column")} placeholder={t("New column")} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="rz-icon" aria-label={t("Add column")} disabled={!name.trim()}>
          <Plus size={14} strokeWidth={1.75} />
        </button>
      </form>
      {error && <p className="rz-pop-note">{error}</p>}
    </div>
  );
}
