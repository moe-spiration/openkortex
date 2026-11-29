#!/usr/bin/env node
/**
 * Umzugsprobe (move test): builds a fresh Kortex from a COPY of a vault folder and compares entries,
 * originals, references, highlights and settings (move-test.ts).
 *
 *   pnpm --filter @kortex/md-sync move-test -- --vault <folder> [--json]
 *
 * Target: in memory by default. With KORTEX_MOVE_TEST_SUPABASE_URL, KORTEX_MOVE_TEST_SERVICE_KEY and
 * KORTEX_MOVE_TEST_USER_ID it is an EMPTY Kortex (a fresh selfhost stack: selfhost/README.md, migrations
 * applied). It refuses an account that has entries, and the URL of the configured production Supabase.
 * The given folder is never written to.
 *
 * Exit codes: 0 green · 1 problems found · 3 usage or refused target.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createKortexClient } from "@kortex/db";
import { runMoveTest, type MoveTestReport } from "./move-test";
import { isUuid } from "./paths";
import { InMemoryRemoteStore } from "./remote/memory";
import { SupabaseRemoteStore } from "./remote/supabase";

export interface MoveTestTarget {
  kind: "memory" | "database";
  url?: string;
}

/** Which target the env names; throws on a half or a forbidden configuration. */
export function moveTestTarget(env: NodeJS.ProcessEnv): MoveTestTarget {
  const url = env.KORTEX_MOVE_TEST_SUPABASE_URL?.trim().replace(/\/+$/, "");
  if (!url) return { kind: "memory" };
  if (!env.KORTEX_MOVE_TEST_SERVICE_KEY?.trim() || !isUuid(env.KORTEX_MOVE_TEST_USER_ID?.trim() ?? ""))
    throw new Error("KORTEX_MOVE_TEST_SUPABASE_URL needs KORTEX_MOVE_TEST_SERVICE_KEY and KORTEX_MOVE_TEST_USER_ID (uuid)");
  const production = [env.SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_URL].map((u) => u?.trim().replace(/\/+$/, "")).filter(Boolean);
  if (production.includes(url)) throw new Error("the move test never runs against the configured Supabase: use a fresh, empty instance");
  return { kind: "database", url };
}

export function formatReport(r: MoveTestReport, target: MoveTestTarget): string[] {
  return [
    `move test (${target.kind === "memory" ? "in memory" : target.url}): ${r.entries} entries, ${r.originals} originals, ${r.references} references, ${r.highlights} highlights, settings ${r.settings === null ? "missing" : `${r.settings} keys`}`,
    ...r.problems.map((p) => `  problem: ${p}`),
    r.problems.length ? "move test: RED" : "move test: green",
  ];
}

async function main(): Promise<number> {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const at = args.indexOf("--vault");
  const vault = at >= 0 ? args[at + 1] : undefined;
  if (!vault) {
    console.error("move-test: --vault <folder> is required (a copy is made; the folder is never written to)");
    return 3;
  }
  let target: MoveTestTarget;
  try {
    target = moveTestTarget(process.env);
  } catch (e) {
    console.error(`move-test: ${e instanceof Error ? e.message : String(e)}`);
    return 3;
  }
  const userId = process.env.KORTEX_MOVE_TEST_USER_ID?.trim().toLowerCase() || "00000000-0000-4000-8000-00000000c0de";
  const remote =
    target.kind === "memory"
      ? new InMemoryRemoteStore(userId)
      : new SupabaseRemoteStore(
          createKortexClient(target.url!, process.env.KORTEX_MOVE_TEST_SERVICE_KEY!.trim(), { auth: { persistSession: false, autoRefreshToken: false } }),
          null,
          userId,
        );
  if (target.kind === "database") {
    // Refuse a used account BEFORE anything is written to it (bootstrapUser creates folders and settings).
    if ((await remote.listItemVersions()).length) {
      console.error("move-test: the target Kortex is not empty: the move test needs an empty one");
      return 3;
    }
    await remote.bootstrapUser();
  }
  const report = await runMoveTest({ sourceVault: path.resolve(vault), remote });
  if (args.includes("--json")) console.log(JSON.stringify({ target, ...report }, null, 2));
  else for (const line of formatReport(report, target)) console.log(line);
  return report.problems.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(`move-test: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(3);
    },
  );
}
