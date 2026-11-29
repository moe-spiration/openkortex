import { describe, expect, it } from "vitest";
import type { AuthContext } from "../auth";
import { retryIngest } from "../ingest/retry";
import { sweepStuckItems } from "../ingest/sweep";
import { FakeSupabase } from "./fake-supabase";
import { mockModel, mockRouter, NOW, seedFolders, setup, USER_ID } from "./helpers";

const enrichment = {
  title: "USP-Idee",
  summary: "Vertrauen und Geschmack als USP.",
  cluster_name: "Karriere",
  suggested_folder_path: "10_Notes",
  tags: ["karriere/strategie"],
  entities: [],
  action_items: [],
};

const old = new Date(NOW.getTime() - 5 * 3_600_000).toISOString();
const ID = "44444444-4444-4444-8444-000000000001";

function make() {
  const db = new FakeSupabase();
  seedFolders(db);
  const s = setup({ db, models: mockRouter({ fast: mockModel([enrichment, enrichment]) }) });
  const ctx: AuthContext = { userId: USER_ID, mode: "session", client: db.client };
  return { ...s, ctx };
}

const item = (over: Record<string, unknown> = {}) => ({
  id: ID,
  user_id: USER_ID,
  type: "note",
  title: "USP-Idee",
  slug: "usp-idee",
  content_md: "# USP-Idee\n\nVertrauen, Empathie und Geschmack.",
  source_platform: "web",
  folder_path: "00_Inbox",
  folder_id: null,
  is_manual_placement: false,
  tags: [],
  metadata: { ingest: { state: "error", error: "vision-ocr: vision model failed" } },
  status: "error",
  created_at: old,
  updated_at: old,
  ...over,
});

describe("retry processing", () => {
  it("queues a failed entry without a job again and finishes it", async () => {
    const s = make();
    s.db.rows("knowledge_items").push(item());
    const r = await retryIngest(s.deps, s.ctx, ID);
    expect(r).toEqual({ item_id: ID, status: "inbox", queued: true });
    await s.drain();
    const it = s.db.rows("knowledge_items")[0]!;
    expect(it.status).toBe("processed");
    expect(it.summary).toBe("Vertrauen und Geschmack als USP.");
    expect(((it.metadata as { ingest: { state: string } }).ingest).state).toBe("done");
  });

  it("reuses the input of the last failed job", async () => {
    const s = make();
    s.db.rows("knowledge_items").push(item({ content_md: "" }));
    s.db.rows("ingest_jobs").push({
      id: "j1",
      user_id: USER_ID,
      item_id: ID,
      kind: "note",
      status: "error",
      payload: { input: { rawText: "# USP-Idee\n\nAus dem Job." }, options: {} },
      locked_at: null,
      created_at: old,
    });
    await retryIngest(s.deps, s.ctx, ID);
    await s.drain();
    expect(s.db.rows("knowledge_items")[0]!.status).toBe("processed");
  });

  it("refuses processed entries and does not double-queue a queued one", async () => {
    const s = make();
    s.db.rows("knowledge_items").push(item({ status: "processed" }));
    await expect(retryIngest(s.deps, s.ctx, ID)).rejects.toThrow();

    const t = make();
    t.db.rows("knowledge_items").push(item({ status: "inbox" }));
    t.db.rows("ingest_jobs").push({ id: "j2", user_id: USER_ID, item_id: ID, kind: "note", status: "queued", payload: {}, locked_at: null, created_at: old });
    await retryIngest(t.deps, t.ctx, ID);
    await t.drain();
    expect(t.db.rows("knowledge_items")[0]!.status).toBe("inbox");
  });
});

describe("stuck sweep", () => {
  it("marks hanging entries as failed and leaves live jobs, finished entries and meetings alone", async () => {
    const s = make();
    s.db.rows("knowledge_items").push(
      item({ id: "a", status: "processing", metadata: { ingest: { state: "processing" } } }),
      item({ id: "b", status: "processing", metadata: { ingest: { state: "retrying" } } }),
      item({ id: "c", status: "inbox", metadata: { ingest: { state: "done" } } }),
      item({ id: "d", status: "processing", type: "meeting", metadata: { ingest: { state: "processing" } } }),
      item({ id: "e", status: "processing", metadata: { ingest: { state: "processing" } }, updated_at: NOW.toISOString() }),
    );
    s.db.rows("ingest_jobs").push({ id: "jb", user_id: USER_ID, item_id: "b", kind: "note", status: "queued", payload: {}, created_at: old });
    expect(await sweepStuckItems(s.deps)).toBe(1);
    const by = (id: string) => s.db.rows("knowledge_items").find((r) => r.id === id)!;
    expect(by("a").status).toBe("error");
    expect(by("b").status).toBe("processing");
    expect(by("c").status).toBe("inbox");
    expect(by("d").status).toBe("processing");
    expect(by("e").status).toBe("processing");
  });
});
