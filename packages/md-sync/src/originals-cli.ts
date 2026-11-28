#!/usr/bin/env node
/**
 * Cleanup helper for originals that only live in Storage (older than KORTEX_SYNC_ORIGINALS_DAYS, or gone
 * missing from the folder): copies them into the vault next to their entry, named after the entry's `.md`.
 * The entry is never renamed or moved.
 *
 *   pnpm --filter @kortex/md-sync originals              # dry run: lists what would be copied
 *   pnpm --filter @kortex/md-sync originals -- --apply   # copies them (additive)
 *
 * Additive only: it writes new files and never deletes, overwrites or moves an existing one (Storage
 * keeps its copy too). The daemon must be stopped (one process per vault, the vault lock refuses a
 * second one). Same env as the daemon (service or token mode, see cli.ts).
 * Do not point it at a production account to try it: run it on a copy first.
 */
import { applyUserLocale } from "./i18n";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createKortexClient, type KortexClient } from "@kortex/db";
import { loadEnvFiles, readConfig } from "./config";
import { SyncEngine } from "./engine";
import { createConsoleLogger } from "./logger";
import { OriginalKeeper, type KeeperStep } from "./originals";
import { SupabaseRemoteStore } from "./remote/supabase";
import { createTokenClient, TokenSession } from "./remote/token-session";
import { acquireVaultLock } from "./vault-lock";

export function formatSteps(steps: readonly KeeperStep[]): string[] {
  return steps.map((s) => `${s.action.padEnd(16)} ${s.from ?? ""}${s.to ? ` -> ${s.to}` : ""}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const apply = args.includes("--apply");
  if (!process.env.KORTEX_SYNC_TOKEN?.trim()) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    loadEnvFiles([path.resolve(here, "../.env.local"), path.resolve(here, "../.env"), path.resolve(here, "../../../.env.local"), path.resolve(here, "../../../.env")]);
  }
  const config = readConfig();
  const log = createConsoleLogger(config.logLevel);
  let client: KortexClient;
  let userId: string;
  if (config.auth.mode === "token") {
    ({ client, userId } = await createTokenClient(new TokenSession({ apiUrl: config.auth.apiUrl, token: config.auth.token })));
  } else {
    userId = config.auth.userId;
    client = createKortexClient(config.auth.supabaseUrl, config.auth.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }
  await applyUserLocale(client, userId);
  const lock = acquireVaultLock(config.vaultPath, os.hostname());
  const remote = new SupabaseRemoteStore(client, null, userId, { userScoped: config.auth.mode === "token" });
  const engine = new SyncEngine({ vaultPath: config.vaultPath, remote, watch: false, reconcileIntervalMs: 0, logger: log });
  try {
    // Apply: one full sync first, so the entries' .md files are where the originals go next to.
    if (apply) await engine.start();
    const keeper = await new OriginalKeeper({ vaultPath: config.vaultPath, remote, engine, autoFetchDays: config.originals.autoFetchDays, pollMs: 0, logger: log }).load();
    const steps = await keeper.sweep({ backfill: true, dryRun: !apply });
    for (const line of formatSteps(steps)) console.log(line);
    const copies = steps.filter((s) => s.action === "fetch").length;
    if (!apply) console.log(`dry run: ${copies} original(s) would be copied into the folder. Add --apply to copy them.`);
    else {
      await engine.reconcile(); // the entries take the new names
      console.log(`done: ${copies} original(s) copied into the folder; nothing was deleted.`);
    }
    if (apply) await keeper.stop(); // dry run: not even the local index is written
  } finally {
    await engine.stop();
    lock.release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
