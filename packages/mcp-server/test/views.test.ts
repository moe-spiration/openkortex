import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { TWIN_FOLDER, isoWeekKey, twinPageMarkdown, withTwinPageState } from "@kortex/plugins";
import { InMemoryBrainRepository } from "../src/memory-repository";
import { ScopeGuard, type McpScope } from "../src/scopes";
import { endOfLocalDay, localDay, renderView } from "../src/views";
import { createMcpServer } from "../src/server";
import { FIXED_NOW, callTool } from "./helpers";

async function connectWith(scopes: McpScope[] | undefined, repo = new InMemoryBrainRepository(() => FIXED_NOW)) {
  const server = createMcpServer({ repo, now: () => FIXED_NOW, ...(scopes ? { scopes: new Set(scopes) } : {}) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "views-test", version: "1.0.0" });
  await Promise.all([server.connect(b), client.connect(a)]);
  return { repo, client, call: (name: string, args: Record<string, unknown>) => callTool(client, name, args), close: () => client.close() };
}

const view = async (s: Awaited<ReturnType<typeof connectWith>>, id: string) => s.call("brain_get_item", { id });
const DAY = FIXED_NOW.toISOString().slice(0, 10);

async function seedTwin(repo: InMemoryBrainRepository) {
  repo.plugins = { twin: { enabled: true } };
  const md = twinPageMarkdown("profile", "en").replace(
    /(## What the twin sees\n)/,
    "$1\n- Prefers short written plans (Sources: [[Plan A]] · Confidence: high)\n",
  );
  const page = await repo.createItem({ type: "note", title: "Twin profile", slug: "twin-profile", content_md: md, folder_path: TWIN_FOLDER, tags: ["ai/twin"] });
  await repo.updateItem(page.id, { metadata: withTwinPageState({}, { page: "profile", written: [], rejected: [] }) });
  repo.insights.set(`twin_hints:${isoWeekKey(DAY)}`, {
    week: isoWeekKey(DAY),
    hints: [{ id: "w-1", kind: "connection", text: "Plan A and the offsite note touch the same question.", sources: [], created_at: FIXED_NOW.toISOString() }],
  });
}

describe("virtual views over brain_get_item", () => {
  it("today.md shows due tasks, inbox and recently filed with read", async () => {
    const s = await connectWith(["read"]);
    await s.repo.createTask({ title: "Pay rent", priority: "medium", due_date: DAY });
    await s.repo.createItem({ type: "note", title: "Loose idea", slug: "loose-idea", content_md: "x", folder_path: "00_Inbox", tags: [] });
    await s.repo.createItem({ type: "note", title: "Filed note", slug: "filed-note", content_md: "x", folder_path: "10_Notes", tags: [] });
    const r = await view(s, "today.md");
    expect(r.isError).toBe(false);
    const md = r.json.item.content_md as string;
    expect(md).toContain(`# Today, ${DAY}`);
    expect(md).toContain("Task: Pay rent (due today");
    expect(md).toContain("Inbox: [[Loose idea]]");
    expect(md).toContain("[[Filed note]] in `10_Notes`");
    await s.close();
  });

  it("today.md needs read; sections or receipts alone are refused", async () => {
    for (const scopes of [["sections"], ["receipts"], ["write"]] as McpScope[][]) {
      const s = await connectWith(scopes);
      const r = await view(s, "today.md");
      expect(r.isError).toBe(true);
      expect(r.text).toContain('"read"');
      await s.close();
    }
  });

  it("topics.md lists concepts only while the topics plugin is on", async () => {
    const s = await connectWith(["read", "sections"]);
    await s.repo.createItem({ type: "concept", title: "Sleep", slug: "sleep", content_md: "# Sleep\n", folder_path: "70_Objects/Concepts", tags: [] });
    const on = await view(s, "topics.md");
    expect(on.json.item.content_md).toContain("[[Sleep]]");
    s.repo.plugins = { topics: { enabled: false } };
    const off = await view(s, "topics.md");
    expect(off.isError).toBe(true);
    expect(off.text).toContain("not found");
    await s.close();
  });

  it("twin.md needs the twin scope and the twin plugin; hints on today.md only with twin", async () => {
    const legacy = await connectWith(undefined);
    await seedTwin(legacy.repo);
    expect((await view(legacy, "twin.md")).text).toContain("not found");
    expect((await view(legacy, "today.md")).json.item.content_md).not.toContain("Hints this week");
    await legacy.close();

    const withTwin = await connectWith(["read", "twin"]);
    expect((await view(withTwin, "twin.md")).text).toContain("not found"); // plugin off (default)
    await seedTwin(withTwin.repo);
    const twin = (await view(withTwin, "twin.md")).json.item.content_md as string;
    expect(twin).toContain("# Digital twin");
    expect(twin).toContain("Prefers short written plans");
    expect(twin).toContain("Plan A and the offsite note");
    expect((await view(withTwin, "today.md")).json.item.content_md).toContain("## Hints this week");
    await withTwin.close();

    const twinOnly = await connectWith(["twin"]);
    await seedTwin(twinOnly.repo);
    expect((await view(twinOnly, "twin.md")).text).toContain('"read"');
    await twinOnly.close();
  });

  it("today and the hints' ISO week follow the configured zone, not UTC", async () => {
    expect(localDay(new Date("2026-11-29T23:30:00Z"), "Europe/Berlin")).toBe("2026-11-30");
    expect(localDay(new Date("2026-11-29T23:30:00Z"), "UTC")).toBe("2026-11-29");
    expect(endOfLocalDay("2026-11-30", "Europe/Berlin")).toBe("2026-11-30T22:59:59.999Z");
    expect(endOfLocalDay("2026-07-01", "Europe/Berlin")).toBe("2026-07-01T21:59:59.999Z");
    // Sunday 23:30 UTC is Monday in Berlin: the new week's hints, not last week's.
    const repo = new InMemoryBrainRepository(() => FIXED_NOW);
    repo.plugins = { twin: { enabled: true } };
    const at = new Date("2026-11-29T23:30:00Z");
    repo.insights.set(`twin_hints:${isoWeekKey("2026-11-30")}`, { week: isoWeekKey("2026-11-30"), hints: [{ id: "n-1", kind: "blind_spot", text: "New week hint.", sources: [], created_at: at.toISOString() }] });
    const md = await renderView("today.md", repo, new ScopeGuard(new Set(["read", "twin"])), at, "Europe/Berlin");
    expect(md).toContain("# Today, 2026-11-30");
    expect(md).toContain("New week hint.");
  });

  it("topics.md leaves out what the token may not see", async () => {
    const repo = new InMemoryBrainRepository(() => FIXED_NOW);
    await repo.createItem({ type: "concept", title: "Sleep", slug: "sleep", content_md: "# Sleep\n", folder_path: "70_Objects/Concepts", tags: [] });
    await repo.createItem({ type: "concept", title: "Twin concept", slug: "twin-concept", content_md: "x", folder_path: TWIN_FOLDER, tags: [] });
    const md = await renderView("topics.md", repo, new ScopeGuard(new Set(["read"])), FIXED_NOW);
    expect(md).toContain("[[Sleep]]");
    expect(md).not.toContain("Twin concept");
  });

  it("the agents guide lists the views of the plugins that are on; tools stay six", async () => {
    const s = await connectWith(undefined);
    const guide = async () => (await view(s, "agents.md")).json.item.content_md as string;
    let md = await guide();
    expect(md).toContain("## Views (read with brain_get_item)");
    expect(md).toContain("`today.md`");
    expect(md).toContain("`topics.md`");
    expect(md).not.toContain("`twin.md`");
    s.repo.plugins = { twin: { enabled: true }, topics: { enabled: false } };
    md = await guide();
    expect(md).toContain("`twin.md`");
    expect(md).not.toContain("`topics.md`");
    expect((await s.client.listTools()).tools).toHaveLength(6);
    await s.close();
  });
});
