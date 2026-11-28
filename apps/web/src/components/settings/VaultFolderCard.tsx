"use client";

import { t, tn } from "@/i18n";
import { useEffect, useState } from "react";
import { renderFilingStem, validateFilingTemplate } from "@kortex/db/filing";
import { DEFAULT_VAULT_OPTIONS, type VaultOptions } from "@kortex/db/vault-options";
import { RowsCard, TextEditRow, ToggleRow, ValueRow } from "@/app/(workspace)/settings/rows";
import { getVaultOptions, saveVaultOptions } from "@/lib/api/vault-options-actions";
import { useShell } from "@/lib/shell/store";
import { isLiveData } from "@/lib/workspace-data";

/** File name the template gives an example invoice (the settings preview). */
export function filingPreview(template: string): string {
  const facts = { date: "2026-11-14", dateSource: "document" as const, kind: t("Invoice"), counterparty: "MediaMarkt", subject: "Fernseher LG OLED" };
  return `${renderFilingStem(template, facts, "pdf")}.pdf`;
}

const DAYS = [7, 30, 90, 365];
const SIZES = [512, 2048, 10240, 51200];
const sizeLabel = (mb: number) => (mb >= 1024 ? `${Math.round(mb / 1024)} GB` : `${mb} MB`);

/**
 * "Ein Ordner, eine Wahrheit" in the vault settings: the filing template of the dropzone (with a preview),
 * the display cache of originals in Storage, and "Als Ordner exportieren" (zip of .md files + originals).
 */
export function VaultFolderCard() {
  const { showToast } = useShell();
  const live = isLiveData();
  const [state, setState] = useState<{ options: VaultOptions; available: boolean }>({ options: DEFAULT_VAULT_OPTIONS, available: false });
  useEffect(() => {
    if (!live) return;
    void getVaultOptions().then((r) => r.ok && setState(r.data));
  }, [live]);
  const o = state.options;
  const save = async (patch: Parameters<typeof saveVaultOptions>[0]): Promise<string | null> => {
    const r = await saveVaultOptions(patch);
    if (!r.ok) {
      showToast(t("Not saved: {error}", { error: r.error }));
      return r.error;
    }
    setState({ options: r.data, available: true });
    return null;
  };
  const locked = !live || !state.available;
  const cache = o.display_cache;
  return (
    <RowsCard>
      <TextEditRow
        label={t("File names in the folder")}
        help={t("Example: {name}", { name: filingPreview(o.filing_template) })}
        value={o.filing_template}
        placeholder={DEFAULT_VAULT_OPTIONS.filing_template}
        onSave={(v) => {
          const check = validateFilingTemplate(v);
          if (!check.ok) return check.error;
          if (locked) return t("Only with a connected account");
          return save({ filing_template: v });
        }}
      />
      <ToggleRow
        label={t("Display cache for originals")}
        help={
          cache.enabled
            ? t("Kortex keeps originals of the last {days} days and the recently opened ones online, up to {size}. Older ones come from your PC when you open them.", {
                days: cache.days,
                size: sizeLabel(cache.max_mb),
              })
            : t("Off: every original stays online, as before")
        }
        on={cache.enabled}
        onChange={(v) => (locked ? showToast(t("Only with a connected account")) : void save({ display_cache: { enabled: v } }))}
      />
      {cache.enabled && (
        <>
          <ValueRow
            label={t("Keep recent originals")}
            value={tn(cache.days, "{n} day", "{n} days")}
            options={DAYS.map((d) => ({ value: String(d), label: tn(d, "{n} day", "{n} days") }))}
            selected={String(cache.days)}
            onSelect={(v) => (locked ? showToast(t("Only with a connected account")) : void save({ display_cache: { days: Number(v) } }))}
          />
          <ValueRow
            label={t("Online space for originals")}
            value={sizeLabel(cache.max_mb)}
            options={SIZES.map((s) => ({ value: String(s), label: sizeLabel(s) }))}
            selected={String(cache.max_mb)}
            onSelect={(v) => (locked ? showToast(t("Only with a connected account")) : void save({ display_cache: { max_mb: Number(v) } }))}
          />
        </>
      )}
      <ValueRow
        label={t("Export as folder")}
        help={t("A zip with every entry as Markdown and the originals next to them, the same as your vault folder")}
        value={t("Download")}
        onClick={() => {
          if (!live) return showToast(t("Only with a connected account"));
          // A form POST: the browser streams the zip straight into a download.
          const form = document.createElement("form");
          form.method = "post";
          form.action = "/api/export/vault";
          document.body.appendChild(form);
          form.submit();
          form.remove();
        }}
      />
    </RowsCard>
  );
}
