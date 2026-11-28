import { afterEach, describe, expect, it } from "vitest";
import { resetMissingColumns } from "@kortex/db";
import { loadPluginsState, loadPluginsStates } from "../plugins/state";
import { FakeSupabase } from "./fake-supabase";
import { USER_ID } from "./helpers";

/* Plugin state on the server: chunked user lists and the negative cache (the private connector probe: plugins-private.test.ts). */

afterEach(() => resetMissingColumns());

describe("plugin state on the server", () => {
  it("loads many users in slices of 200", async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `u${String(i).padStart(3, "0")}`);
    const db = new FakeSupabase({ user_settings: ids.map((user_id) => ({ user_id, plugins: { radar: { enabled: false } } })) });
    const states = await loadPluginsStates(db.client, ids);
    expect(states.size).toBe(450);
    expect(states.get("u449")).toEqual({ radar: { enabled: false } });
    expect(db.log.filter((q) => q.table === "user_settings")).toHaveLength(3);
  });

  it("remembers a database without the column instead of asking every time", async () => {
    const db = new FakeSupabase({ user_settings: [{ user_id: USER_ID }] });
    db.missingColumns.add("plugins");
    expect(await loadPluginsState(db.client, USER_ID)).toEqual({});
    expect(await loadPluginsState(db.client, USER_ID)).toEqual({});
    expect(await loadPluginsStates(db.client, [USER_ID])).toEqual(new Map());
    expect(db.log.filter((q) => q.table === "user_settings")).toHaveLength(1);
  });

  it("a cron fails on any other error rather than run plugins a user switched off", async () => {
    const db = new FakeSupabase({ user_settings: [{ user_id: USER_ID, plugins: { radar: { enabled: false } } }] });
    db.failNext("user_settings", "select", "statement timeout");
    await expect(loadPluginsStates(db.client, [USER_ID])).rejects.toThrow(/timeout/);
  });
});
