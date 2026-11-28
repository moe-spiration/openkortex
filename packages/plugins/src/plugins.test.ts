import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TYPE_REGISTRY } from "@kortex/db/type-registry";
import { FEATURES } from "@kortex/i18n";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ALL_PLUGINS,
  BUDGET_SHARE_KEY,
  OSS_PLUGINS,
  budgetShare,
  catalog,
  definePlugin,
  enabledPluginIds,
  isPluginEnabled,
  nextNumber,
  parsePluginsState,
  pluginFeatures,
  pluginOfJob,
  pluginOfSkill,
  pluginOfTool,
  resolveAll,
  resolveOne,
  resolvePlugin,
  riskDecision,
  settingsFields,
  stricter,
  withEnabled,
  withSettings,
} from "./index";
import { PRIVATE_PLUGINS } from "./private";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

describe("catalog", () => {
  it("has unique, well-formed ids and versions", () => {
    const ids = ALL_PLUGINS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of ALL_PLUGINS) {
      expect(p.id).toMatch(/^[a-z][a-z0-9-]{0,40}$/);
      expect(p.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(p.label().length).toBeGreaterThan(0);
      expect(p.help().length).toBeGreaterThan(0);
    }
  });

  it("contributes only registered types (they stay registered when a plugin is off)", () => {
    for (const p of ALL_PLUGINS) for (const type of p.contributes.types ?? []) expect(Object.hasOwn(TYPE_REGISTRY, type)).toBe(true);
  });

  it("names skills, tools and cron jobs once across all plugins", () => {
    const skills = ALL_PLUGINS.flatMap((p) => (p.contributes.skills ?? []).map((s) => s.id));
    const tools = ALL_PLUGINS.flatMap((p) => (p.contributes.tools ?? []).map((s) => s.name));
    const jobs = ALL_PLUGINS.flatMap((p) => p.contributes.hooks?.onSchedule?.jobs ?? []);
    for (const list of [skills, tools, jobs]) expect(new Set(list).size).toBe(list.length);
    for (const id of skills) expect(id).toMatch(/^[a-z][a-z0-9_-]{0,40}$/);
    expect(pluginOfSkill("dossier")).toBe("dossiers");
    expect(pluginOfTool("dossier_update")).toBe("dossiers");
    expect(pluginOfJob("radar")).toBe("radar");
    expect(pluginOfJob("weekly_digest")).toBe("digest");
    expect(pluginOfSkill("research")).toBeNull();
  });

  // The oss/ folder is only in the private repository; the public export checks its own invariant.
  const ossFile = join(root, "oss", "export.json");
  const oss = existsSync(ossFile) ? (JSON.parse(readFileSync(ossFile, "utf8")) as { exclude: string[]; features: Record<string, boolean> }) : null;

  it("keeps generic plugins public and the rest in src/private (left out of the open-source export)", () => {
    expect(OSS_PLUGINS.every((p) => p.edition === "oss")).toBe(true);
    expect(PRIVATE_PLUGINS.every((p) => p.edition === "private")).toBe(true);
    if (!oss) {
      expect(PRIVATE_PLUGINS).toEqual([]);
      return;
    }
    expect(oss.exclude).toContain("packages/plugins/src/private/**");
    expect(oss.exclude).toContain("packages/plugins/src/i18n/de/private.json");
    const overlay = join(root, "oss", "overlay", "packages", "plugins", "src", "private", "index.ts");
    expect(existsSync(overlay)).toBe(true);
    expect(readFileSync(overlay, "utf8")).toMatch(/PRIVATE_PLUGINS: readonly KortexPlugin\[\] = \[\]/);
  });

  it("derives the build switches of product.json from the plugins that need one", () => {
    const product = JSON.parse(readFileSync(join(root, "packages", "i18n", "product.json"), "utf8")) as { features: Record<string, boolean> };
    for (const f of pluginFeatures()) expect(Object.keys(product.features)).toContain(f);
    if (!oss) return;
    expect(Object.keys(product.features).sort()).toEqual(pluginFeatures().sort());
    expect(Object.keys(oss.features).sort()).toEqual(pluginFeatures().sort());
    for (const f of pluginFeatures()) expect(oss.features[f]).toBe(false);
  });

  it("hides a plugin whose build switch is off", () => {
    // Plugins behind a build switch are private; the open-source edition has none, so every plugin of
    // its catalog exists whatever the switches say.
    const gated = ALL_PLUGINS.filter((p) => p.feature);
    if (!gated.length) {
      expect(pluginFeatures()).toEqual([]);
      expect(catalog()).toEqual(ALL_PLUGINS);
      return;
    }
    for (const p of gated) {
      const name = p.feature!;
      const before = FEATURES[name];
      try {
        FEATURES[name] = false;
        expect(catalog().some((x) => x.id === p.id)).toBe(false);
        expect(isPluginEnabled(p.id, {})).toBe(false);
        FEATURES[name] = true;
        expect(catalog().some((x) => x.id === p.id)).toBe(true);
      } finally {
        FEATURES[name] = before;
      }
    }
  });
});

describe("state", () => {
  it("parses the stored column and drops what it cannot read", () => {
    expect(parsePluginsState(null)).toEqual({});
    expect(parsePluginsState("x")).toEqual({});
    expect(parsePluginsState({ radar: { enabled: false, settings: { a: 1 } }, "Bad Id": { enabled: true }, briefing: { enabled: "yes" }, x: 3 })).toEqual({
      radar: { enabled: false, settings: { a: 1 } },
      briefing: {},
    });
  });

  it("keeps every bundled plugin on by default (no change for current accounts), except the opt-in ones", () => {
    // Opt-in: the twin; local folders (it reads the PC's folders) and the file memory that waits for it.
    const optIn = new Set(["twin", "local-folders", "file-memory"]);
    expect([...enabledPluginIds({})].sort()).toEqual(catalog().map((p) => p.id).filter((id) => !optIn.has(id)).sort());
    expect(isPluginEnabled("twin", {})).toBe(false);
    expect(isPluginEnabled("file-memory", { "local-folders": { enabled: true } })).toBe(true);
    expect(resolveOne("file-memory", {})?.missing).toEqual(["local-folders"]);
  });

  it("the digests are a plugin of their own, apart from the morning sentence", () => {
    expect(pluginOfJob("weekly_digest")).toBe("digest");
    expect(pluginOfJob("monthly_digest")).toBe("digest");
    expect(isPluginEnabled("digest", { briefing: { enabled: false } })).toBe(true);
  });

  it("switching off keeps the settings", () => {
    let s = withSettings({}, "radar", { [BUDGET_SHARE_KEY]: 50 });
    s = withEnabled(s, "radar", false);
    expect(s).toEqual({ radar: { enabled: false, settings: { [BUDGET_SHARE_KEY]: 50 } } });
    expect(isPluginEnabled("radar", s)).toBe(false);
    expect(resolveOne("radar", s)?.settings[BUDGET_SHARE_KEY]).toBe(50);
  });

  it("applies setting defaults and ignores invalid values", () => {
    const r = resolveOne("radar", { radar: { settings: { [BUDGET_SHARE_KEY]: 250, unknown: 1 } } })!;
    expect(r.settings).toEqual({ [BUDGET_SHARE_KEY]: 100 });
    expect(budgetShare(r)).toBe(1);
    expect(budgetShare(resolveOne("radar", { radar: { settings: { [BUDGET_SHARE_KEY]: 25 } } })!)).toBe(0.25);
  });

  it("a plugin whose requirement is off does not run", () => {
    const base = definePlugin({ id: "base", kind: "connector", label: () => "Base", help: () => "b", icon: "x", version: "1.0.0", edition: "oss", platforms: {}, contributes: {} });
    const topic = definePlugin({ id: "topic", kind: "feature", label: () => "T", help: () => "t", icon: "x", version: "1.0.0", edition: "oss", platforms: {}, requires: ["base", "missing"], contributes: {} });
    const all = [base, topic];
    expect(resolvePlugin(topic, {}, {}, all).missing).toEqual(["missing"]);
    const ok = definePlugin({ ...topic, requires: ["base"] });
    expect(resolvePlugin(ok, {}, {}, [base, ok]).enabled).toBe(true);
    expect(resolvePlugin(ok, { base: { enabled: false } }, {}, [base, ok])).toMatchObject({ on: true, enabled: false, missing: ["base"] });
  });

  it("resolves every plugin of the build", () => {
    expect(resolveAll({}).map((r) => r.plugin.id)).toEqual(catalog().map((p) => p.id));
  });
});

describe("risk classes", () => {
  it("external, money and deadline are always a proposal", () => {
    for (const r of ["external", "money", "deadline"] as const) {
      expect(riskDecision(r, "self")).toBe("propose");
      expect(riskDecision(r, "ask")).toBe("propose");
      expect(riskDecision(r, "read")).toBe("deny");
    }
    expect(riskDecision("write", "self")).toBe("run");
    expect(riskDecision("write", "ask")).toBe("propose");
    expect(riskDecision("write", "read")).toBe("deny");
    expect(riskDecision("read", "read")).toBe("run");
    expect(stricter("write", "deadline")).toBe("deadline");
    expect(stricter("money", "write")).toBe("money");
  });
});

describe("settings form", () => {
  it("offers the budget share of a plugin that spends AI money", () => {
    const fields = settingsFields(resolveOne("radar", {})!.plugin);
    expect(fields).toEqual([expect.objectContaining({ key: BUDGET_SHARE_KEY, kind: "number", min: 0, max: 100, step: 25, default: 100, label: "Anteil am KI-Tagesbudget" })]);
    const f = fields[0] as Extract<(typeof fields)[number], { kind: "number" }>;
    expect(nextNumber(f, 100)).toBe(0);
    expect(nextNumber(f, 25)).toBe(50);
  });

  it("reads switches and choices from the schema", () => {
    const p = definePlugin({
      id: "demo",
      kind: "feature",
      label: () => "Demo",
      help: () => "d",
      icon: "x",
      version: "1.0.0",
      edition: "oss",
      platforms: {},
      settings: z.object({ daily: z.boolean().default(true), mode: z.enum(["calm", "busy"]).default("calm") }),
      settingsLabels: { daily: { label: () => "Daily" }, mode: { label: () => "Mode", options: { calm: () => "Calm" } } },
      contributes: {},
    });
    expect(settingsFields(p)).toEqual([
      { key: "daily", kind: "boolean", label: "Daily", help: "", default: true },
      { key: "mode", kind: "choice", label: "Mode", help: "", default: "calm", options: [{ value: "calm", label: "Calm" }, { value: "busy", label: "busy" }] },
    ]);
  });
});
