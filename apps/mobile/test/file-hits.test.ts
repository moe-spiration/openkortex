import { describe, expect, it } from "vitest";
import { fileHitSub, filesOf } from "../src/lib/fileHits";

describe("file memory hits on the phone", () => {
  it("shows the source folder, kind and date under the name", () => {
    expect(fileHitSub({ ref: "onedrive:Dokumente/Versicherungen/Police.pdf", path: "Dokumente/Versicherungen/Police.pdf", ext: "pdf", kind: "policy", mtime: "2024-03-01T10:00:00Z" })).toBe(
      "onedrive:Dokumente/Versicherungen · policy · 2024-03-01",
    );
    // A file at the source root, not yet evaluated: the extension stands in for the kind.
    expect(fileHitSub({ ref: "nas:IMG_1.jpg", path: "IMG_1.jpg", ext: "jpg", kind: null, mtime: null })).toBe("nas · JPG");
  });

  it("reads the files of a search answer and tolerates a server without them", () => {
    expect(filesOf({ ok: true, results: [] })).toEqual([]);
    expect(filesOf(null)).toEqual([]);
    const hit = { file_id: "f1", ref: "onedrive:a.pdf", path: "a.pdf", name: "a.pdf", ext: "pdf", kind: null, mtime: null, online_only: false, sensitive: false, item_id: null, snippet: "" };
    expect(filesOf({ files: [hit, { nope: 1 }] })).toEqual([hit]);
  });
});
