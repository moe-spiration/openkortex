import { mkdir, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { moveToTrash } from "../src/fs-utils";

describe("moveToTrash", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("counts up before the extension for any file type, never loops", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "kortex-trash-"));
    const now = new Date("2026-11-28T10:00:00Z");
    for (const name of ["a.pdf", "a.pdf", "a.pdf", "notiz.md", "notiz.md", "README", "README"]) {
      await mkdir(path.join(dir, "src"), { recursive: true });
      await writeFile(path.join(dir, "src", name), name);
      await moveToTrash(dir, path.join(dir, "src", name), now);
    }
    const names = (await readdir(path.join(dir, ".kortex", "trash"))).map((n) => n.replace(/^[^-]+-/, "")).sort();
    expect(names).toEqual(["README", "README-1", "a-1.pdf", "a-2.pdf", "a.pdf", "notiz-1.md", "notiz.md"]);
  });
});
