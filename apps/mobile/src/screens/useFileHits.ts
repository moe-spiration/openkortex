import { useCallback, useEffect, useState } from "react";
import { promoteFile, searchFiles } from "../api/kortex";
import { t } from "../i18n";
import { FILE_QUERY_MIN, type FileHit } from "../lib/fileHits";
import { useApp } from "../state/AppState";
import { useData } from "../state/Data";

/*
 * File memory hits of the search (plugin file-memory): the server's file hits for the typed query, a
 * beat after typing stops, signed in only. open() makes a file an entry and opens it; the file stays
 * on the PC.
 */
export function useFileHits(q: string) {
  const a = useApp();
  const d = useData();
  const live = d.auth === "live";
  const [files, setFiles] = useState<FileHit[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const query = q.trim();

  useEffect(() => {
    if (!live || query.length < FILE_QUERY_MIN) {
      setFiles([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      searchFiles(query, ctrl.signal)
        .then(setFiles)
        .catch(() => {
          if (!ctrl.signal.aborted) setFiles([]);
        });
    }, 350);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [live, query]);

  const open = useCallback(
    async (f: FileHit) => {
      if (busy) return;
      setBusy(f.file_id);
      try {
        const id = f.item_id ?? (await promoteFile(f.file_id));
        await d.refreshItems();
        setFiles((list) => list.filter((x) => x.file_id !== f.file_id));
        a.openEntry(id);
      } catch (e) {
        a.say(e instanceof Error ? e.message : t("The file could not be opened"));
      } finally {
        setBusy(null);
      }
    },
    [a, d, busy],
  );

  return { files, open, busy };
}
