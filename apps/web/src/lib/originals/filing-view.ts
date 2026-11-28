import { t } from "@/i18n";
import { filingOf, originalOf, type FilingProposal, type FilingRecord } from "@kortex/db/filing";
import { refFileName } from "@kortex/db/source-ref";

/* The filing assistant as the UI shows it (note sheet, "Abgelegt" on Home). Pure, client-safe. */

export interface FilingView {
  state: FilingRecord["state"] | null;
  by: FilingRecord["by"] | null;
  fromName: string | null;
  toName: string | null;
  /** Folder the file was filed into (vault path, no file name). */
  toFolder: string | null;
  requested: "undo" | "place" | null;
  /** Name of the original in the folder (metadata.original.ref). */
  originalName: string | null;
  /** md-sync has the original in the folder. */
  confirmed: boolean;
  /** File memory: the source folder next to related files that "Wohin?" offers (`onedrive:Dokumente/Versicherungen`). */
  proposal: string | null;
}

/** Folder of a reference: the vault path for `vault:`, `onedrive:Dokumente` for a source folder of the PC. */
export function folderOfRef(ref: string | null | undefined): string | null {
  if (typeof ref !== "string") return null;
  const colon = ref.indexOf(":");
  if (colon < 1) return null;
  const source = ref.slice(0, colon);
  const rel = ref.slice(colon + 1);
  const i = rel.lastIndexOf("/");
  const folder = i > 0 ? rel.slice(0, i) : "";
  return source === "vault" ? folder : `${source}:${folder}`;
}

/** Display reference of a proposed source folder. */
export const proposalRef = (p: FilingProposal | null | undefined): string | null => (p ? `${p.source}:${p.folder}` : null);

/** metadata.filing + metadata.original -> the view; null when the entry has neither. */
export function filingViewOf(metadata: unknown): FilingView | null {
  const filing = filingOf(metadata);
  const original = originalOf(metadata);
  if (!filing && !original) return null;
  return {
    state: filing?.state ?? null,
    by: filing?.by ?? null,
    fromName: refFileName(filing?.from),
    toName: refFileName(filing?.to),
    toFolder: folderOfRef(filing?.to ?? original?.ref),
    requested: filing?.request?.action ?? null,
    originalName: refFileName(original?.ref),
    confirmed: !!original?.confirmed_at,
    proposal: proposalRef(filing?.proposal),
  };
}

/** Second line of a filing row: "abgelegt von scan.pdf nach 60_Documents/Steuern", "Wohin?", ... */
export function filingLine(
  f: { state: FilingRecord["state"] | null; by: FilingRecord["by"] | null; fromName: string | null; toFolder: string | null; requested: "undo" | "place" | null; proposal?: string | null },
  folderPath = "",
): string {
  if (f.requested === "undo") return t("Undo requested");
  if (f.requested === "place") return t("Filing requested");
  const folder = f.toFolder || folderPath;
  switch (f.state) {
    case "filed":
      if (f.by === "dropzone" && f.fromName) return t("Filed from {from} to {folder}", { from: f.fromName, folder });
      if (f.by === "cleanup") return t("Copied into {folder} by the cleanup helper", { folder });
      return t("Fetched into {folder}", { folder });
    case "ask":
      if (f.proposal) return t("Where to? {name} waits in the dropzone; related files are in {folder}", { name: f.fromName ?? "", folder: f.proposal });
      return t("Where to? {name} waits in the dropzone", { name: f.fromName ?? "" });
    case "undone":
      return t("Undone: {name} is back in the dropzone", { name: f.fromName ?? "" });
    case "duplicate":
      return t("Kept aside as a copy");
    default:
      return folder ? t("Original in {folder}", { folder }) : "";
  }
}
