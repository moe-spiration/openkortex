import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_PLUGINS, pluginSkills } from "./catalog";
import {
  DECLARATIVE_FORMAT,
  DECLARATIVE_MAX_BYTES,
  declaredConnectors,
  declaredProvider,
  declaredSkillId,
  declaredSkillInstructions,
  declaredSkills,
  declaredTemplates,
  isDeclaredProvider,
  isDeclaredSkillId,
  isSafeServerUrl,
  looksExecutable,
  offeredTools,
  parseDeclarativeManifest,
  parseDeclarativeStore,
  sameDeclarative,
  textOf,
  withDeclared,
  withDeclaredEnabled,
  withoutDeclared,
  withVaultPlugins,
  type DeclarativeManifest,
} from "./declarative";

const example = readFileSync(join(__dirname, "..", "examples", "meal-planner.json"), "utf8");
const base = (): Record<string, unknown> => JSON.parse(example) as Record<string, unknown>;
const minimal = (contributes: unknown = { templates: [{ id: "memo", label: "Memo", body: "## Notes\n" }] }) => ({
  format: DECLARATIVE_FORMAT,
  id: "my-plugin",
  name: "Mine",
  version: "1.0.0",
  contributes,
});
const ok = (input: unknown): DeclarativeManifest => {
  const r = parseDeclarativeManifest(input);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
};
const NOW = new Date("2026-11-28T10:00:00Z");

describe("declarative manifest", () => {
  it("accepts the documented example (text and parsed)", () => {
    const m = ok(example);
    expect(m.id).toBe("meal-planner");
    expect(ok(base()).contributes.connectors?.[0]?.readOnly).toBe(true);
    // every tool is external unless declared read
    expect(m.contributes.connectors![0]!.tools.map((x) => x.risk)).toEqual(["read", "external"]);
  });

  it("refuses fields it does not know, so nothing executable can ride along", () => {
    for (const extra of [{ main: "index.js" }, { script: "rm -rf /" }, { hooks: { onItemProcessed: {} } }, { code: "alert(1)" }]) {
      const r = parseDeclarativeManifest({ ...minimal(), ...extra });
      expect(r.ok).toBe(false);
    }
    const r = parseDeclarativeManifest(minimal({ templates: [{ id: "memo", label: "Memo", body: "x", run: "node x.js" }] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toContain("contributes.templates.0.run");
    // only skills, templates and connectors may be contributed (no tools, types, adapters)
    expect(parseDeclarativeManifest(minimal({ tools: [{ name: "x", risk: "read" }] })).ok).toBe(false);
    expect(parseDeclarativeManifest(minimal({ types: [{ type: "x" }] })).ok).toBe(false);
  });

  it("refuses text a browser could run", () => {
    for (const body of [
      "<script>alert(1)</script>",
      "[click](javascript:alert(1))",
      '<img src=x onerror="alert(1)">',
      "<iframe src=https://evil.example.com>",
      "![x](data:text/html;base64,PHNjcmlwdD4=)",
      "<svg><a href='vbscript:x'>",
    ]) {
      expect(looksExecutable(body)).toBe(true);
      const r = parseDeclarativeManifest(minimal({ templates: [{ id: "memo", label: "Memo", body }] }));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors[0]).toMatch(/Ausführbarer Inhalt/);
    }
    // plain Markdown with code fences and HTML-ish words is fine
    expect(looksExecutable("Use `onClick` in React. A <b>bold</b> word and 2 < 3 > 1.")).toBe(false);
    expect(parseDeclarativeManifest(minimal({ skills: [{ id: "s1", label: "S", instructions: "Explain what an onload handler is." }] })).ok).toBe(true);
  });

  it("allows only safe https server addresses", () => {
    expect(isSafeServerUrl("https://mcp.example.com/mcp")).toBe(true);
    for (const url of ["http://mcp.example.com", "https://user:pw@mcp.example.com", "https://localhost/mcp", "https://10.0.0.1/mcp", "https://[::1]/mcp", "https://nas.local/mcp", "https://intranet/mcp", "file:///etc/passwd", "https://mcp.example.com/#x"])
      expect(isSafeServerUrl(url), url).toBe(false);
    const r = parseDeclarativeManifest(minimal({ connectors: [{ id: "c1", label: "C", url: "http://mcp.example.com", tools: [{ name: "a" }] }] }));
    expect(r.ok).toBe(false);
  });

  it("checks format, ids, sizes and duplicates", () => {
    expect(parseDeclarativeManifest("{not json").ok).toBe(false);
    expect(parseDeclarativeManifest("[]").ok).toBe(false);
    const fmt = parseDeclarativeManifest({ ...minimal(), format: "kortex-plugin/2" });
    expect(fmt.ok).toBe(false);
    if (!fmt.ok) expect(fmt.errors[0]).toContain(DECLARATIVE_FORMAT);
    expect(parseDeclarativeManifest({ ...minimal(), id: "Bad_Id" }).ok).toBe(false);
    expect(parseDeclarativeManifest({ ...minimal(), id: "a--b" }).ok).toBe(false);
    expect(parseDeclarativeManifest(minimal({})).ok).toBe(false);
    expect(parseDeclarativeManifest(" ".repeat(DECLARATIVE_MAX_BYTES + 1)).ok).toBe(false);
    const dup = parseDeclarativeManifest(minimal({ templates: [{ id: "memo", label: "A", body: "a" }, { id: "memo", label: "B", body: "b" }] }));
    expect(dup.ok).toBe(false);
    // a bundled plugin's id is taken
    const taken = parseDeclarativeManifest({ ...minimal(), id: "radar" });
    expect(taken.ok).toBe(false);
    if (!taken.ok) expect(taken.errors[0]).toContain("radar");
  });

  it("picks the text of the language", () => {
    expect(textOf({ en: "Recipe", de: "Rezept" }, "de")).toBe("Rezept");
    expect(textOf({ en: "Recipe" }, "de")).toBe("Recipe");
    expect(textOf({ de: "Rezept" }, "en")).toBe("Rezept");
    expect(textOf("Same", "en")).toBe("Same");
  });
});

describe("declarative ids never meet bundled ones", () => {
  it("skill and provider ids", () => {
    expect(isDeclaredSkillId(declaredSkillId("meal-planner", "plan-week"))).toBe(true);
    for (const { skill } of pluginSkills()) expect(isDeclaredSkillId(skill.id), skill.id).toBe(false);
    expect(declaredSkillId("a".repeat(24), "b".repeat(15)).length).toBeLessThanOrEqual(41);
    expect(isDeclaredProvider(declaredProvider("meal-planner", "pantry"))).toBe(true);
    for (const p of ALL_PLUGINS) {
      if (p.connection) expect(isDeclaredProvider(p.connection.provider)).toBe(false);
      expect(isDeclaredProvider(p.id)).toBe(false);
    }
    expect(declaredProvider("a".repeat(24), "b".repeat(12))).toMatch(/^[a-z][a-z0-9-]{1,40}$/);
  });
});

describe("stored state", () => {
  const m = ok(example);

  it("parses tolerantly and drops what no longer validates", () => {
    const raw = {
      "meal-planner": { manifest: m, source: "vault", file: "meal-planner.json", enabled: false, installed_at: "2026-11-01T00:00:00Z" },
      broken: { manifest: { format: "x" }, source: "upload", enabled: true },
      "my-plugin": { manifest: { ...minimal(), id: "other" }, source: "upload" },
      "bad-file": { manifest: { ...minimal(), id: "bad-file" }, source: "vault", file: "../../etc/passwd" },
    };
    const s = parseDeclarativeStore(raw);
    expect(Object.keys(s).sort()).toEqual(["bad-file", "meal-planner"]);
    expect(s["meal-planner"]!.enabled).toBe(false);
    expect(s["bad-file"]!.file).toBeUndefined();
    expect(parseDeclarativeStore(null)).toEqual({});
    expect(parseDeclarativeStore("x")).toEqual({});
  });

  it("adds, switches and removes", () => {
    let s = withDeclared({}, m, "upload", NOW);
    expect(s["meal-planner"]).toMatchObject({ source: "upload", enabled: true, installed_at: NOW.toISOString() });
    s = withDeclaredEnabled(s, "meal-planner", false);
    // a new version keeps the switch and the install date
    s = withDeclared(s, { ...m, version: "1.1.0" }, "upload", new Date("2026-12-01T00:00:00Z"));
    expect(s["meal-planner"]).toMatchObject({ enabled: false, installed_at: NOW.toISOString() });
    expect(withoutDeclared(s, "meal-planner")).toEqual({});
  });

  it("vault files replace vault plugins, keep switches and win over uploads with the same id", () => {
    const other = ok({ ...minimal(), id: "other-upload" });
    let s = withDeclared(withDeclared({}, m, "upload", NOW), other, "upload", NOW);
    s = withDeclaredEnabled(s, "meal-planner", false);
    const gone = ok({ ...minimal(), id: "old-vault" });
    s = withDeclared(s, gone, "vault", NOW, "old-vault.json");
    const next = withVaultPlugins(s, [{ file: "meal-planner.json", manifest: m }], NOW);
    expect(Object.keys(next).sort()).toEqual(["meal-planner", "other-upload"]);
    expect(next["meal-planner"]).toMatchObject({ source: "vault", file: "meal-planner.json", enabled: false });
    expect(sameDeclarative(next, withVaultPlugins(next, [{ file: "meal-planner.json", manifest: m }], new Date()))).toBe(true);
    expect(sameDeclarative(next, s)).toBe(false);
  });

  it("brings skills, templates and connectors only while on", () => {
    const s = withDeclared({}, m, "upload", NOW);
    expect(declaredSkills(s).map((x) => x.id)).toEqual(["meal-planner_plan-week"]);
    expect(declaredSkillInstructions(s, "meal-planner_plan-week")?.de).toContain("Essensplaner");
    expect(declaredTemplates(s).map((x) => x.id)).toEqual(["meal-planner_recipe"]);
    const [c] = declaredConnectors(s);
    expect(c!.provider).toBe("meal-planner--pantry");
    // read only by default: only the read tool is offered
    expect(offeredTools(c!.connector).map((x) => x.name)).toEqual(["list_items"]);
    expect(offeredTools({ ...c!.connector, readOnly: false }).map((x) => x.name)).toEqual(["list_items", "add_to_shopping_list"]);
    const off = withDeclaredEnabled(s, "meal-planner", false);
    expect(declaredSkills(off)).toEqual([]);
    expect(declaredTemplates(off)).toEqual([]);
    expect(declaredConnectors(off)).toEqual([]);
    expect(declaredSkillInstructions(off, "meal-planner_plan-week")).toBeNull();
    expect(declaredConnectors(off, { all: true })).toHaveLength(1);
  });
});
