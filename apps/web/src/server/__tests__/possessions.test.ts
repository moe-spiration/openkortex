import { describe, expect, it } from "vitest";
import type { AuthContext } from "../auth";
import { afterItemProcessed } from "../plugins/hooks";
import { clearSensitiveCache } from "../sensitive";
import { FakeSupabase } from "./fake-supabase";
import { setup, USER_ID } from "./helpers";

/* Possessions plugin: a purchase photo, once read as a receipt, becomes an asset linked with the receipt. */

const RECEIPT_ID = "55555555-5555-4555-8555-555555555555";

function make(metadata: Record<string, unknown>, plugins: Record<string, unknown> = {}) {
  clearSensitiveCache();
  const db = new FakeSupabase({
    knowledge_items: [
      {
        id: RECEIPT_ID,
        user_id: USER_ID,
        title: "MediaMarkt 2026-11-14",
        type: "receipt",
        status: "processed",
        content_md: "| Position | Preis |\n| LG OLED 55 | 1294 |",
        folder_path: "60_Documents/Receipts",
        tags: [],
        metadata: { issuer: "MediaMarkt", date: "2026-11-14", amount: 1299, items: [{ name: "LG OLED 55", price: 1294 }], ...metadata },
      },
    ],
    folders: [{ id: "f-assets", user_id: USER_ID, folder_path: "70_Objects/Assets", name: "Assets" }],
    user_settings: [{ user_id: USER_ID, locale: "de", plugins }],
    agent_standing_orders: [],
    tags: [],
  });
  db.authUser = { id: USER_ID };
  const s = setup({ db });
  s.deps.now = () => new Date("2026-11-28T10:00:00Z");
  const auth: AuthContext = { userId: USER_ID, mode: "session", client: db.client };
  return { ...s, db, auth };
}

const items = (db: FakeSupabase) => db.tables.knowledge_items as Array<{ id: string; type: string; title: string; metadata: Record<string, unknown>; content_md: string; remind_at?: string; folder_path: string }>;

describe("possessions: purchase photo", () => {
  it("creates the asset with purchase date, merchant, warranty and reminder, and links both ways", async () => {
    const { deps, db, auth } = make({ possession: { create_asset: true } });
    const ran = await afterItemProcessed(deps, auth, RECEIPT_ID);
    expect(ran.hooks).toContain("possessions");
    const asset = items(db).find((x) => x.type === "asset")!;
    expect(asset).toMatchObject({
      title: "LG OLED 55",
      folder_path: "70_Objects/Assets",
      metadata: { purchase_date: "2026-11-14", merchant: "MediaMarkt", warranty_until: "2028-11-14", receipt_ids: [RECEIPT_ID] },
      remind_at: "2028-10-15T09:00:00.000Z",
    });
    expect(asset.content_md).toContain("[[MediaMarkt 2026-11-14]]");
    const receipt = items(db).find((x) => x.id === RECEIPT_ID)!;
    expect(receipt.metadata.asset_id).toBe(asset.id);
    expect(receipt.metadata.possession).toBeUndefined();
    expect(receipt.content_md).toContain("[[LG OLED 55]]");

    // A second run changes nothing (the receipt has its asset).
    await afterItemProcessed(deps, auth, RECEIPT_ID);
    expect(items(db).filter((x) => x.type === "asset")).toHaveLength(1);
  });

  it("does nothing for a plain receipt or with the plugin off", async () => {
    const plain = make({});
    await afterItemProcessed(plain.deps, plain.auth, RECEIPT_ID);
    expect(items(plain.db).filter((x) => x.type === "asset")).toHaveLength(0);

    const off = make({ possession: { create_asset: true } }, { possessions: { enabled: false } });
    const ran = await afterItemProcessed(off.deps, off.auth, RECEIPT_ID);
    expect(ran.hooks).not.toContain("possessions");
    expect(items(off.db).filter((x) => x.type === "asset")).toHaveLength(0);
  });
});
