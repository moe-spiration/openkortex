import { originalOf } from "@kortex/db/filing";
import { refFileName } from "@kortex/db/source-ref";

/*
 * The original of an entry on the phone ("Ein Ordner, eine Wahrheit"): the phone has no folder, it shows the
 * original from the display cache in Storage (GET /api/mobile/original). Pruned ones are asked for from the PC.
 */

export type OriginalLink =
  | { state: "ready"; url: string; name: string; mimeType: string | null; expiresAt: string }
  | { state: "requested"; name: string }
  | { state: "none" };

/** File name of the entry's original (metadata.original.ref, else the name it arrived with); null = none. */
export function originalNameOf(meta: Record<string, unknown> | null | undefined): string | null {
  const ref = refFileName(originalOf(meta)?.ref);
  if (ref) return ref;
  const arrived = meta?.original_file_name;
  return typeof arrived === "string" && arrived.trim() ? arrived.trim() : null;
}
