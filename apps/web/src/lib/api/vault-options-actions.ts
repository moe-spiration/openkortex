"use server";

import { t } from "@/i18n";
import { z } from "zod";
import { validateFilingTemplate, vaultOptionsOf, type VaultOptions } from "@kortex/db";
import { runAction, type ActionResult } from "@/server/settings/run";

/*
 * Folder settings (user_settings.vault_options, migration 20261128100000): the filing template of the
 * dropzone and the display cache of originals. Own actions, not the generic settings patch, so the
 * settings page keeps loading on a database without the column (then `available: false`).
 */

export interface VaultOptionsState {
  options: VaultOptions;
  /** The column exists (migration applied). */
  available: boolean;
}

const Patch = z.strictObject({
  filing_template: z.string().trim().max(200).optional(),
  display_cache: z
    .strictObject({
      enabled: z.boolean(),
      days: z.number().int().min(1).max(3650),
      max_mb: z.number().int().min(50).max(1_000_000),
    })
    .partial()
    .optional(),
});

export async function getVaultOptions(): Promise<ActionResult<VaultOptionsState>> {
  return runAction("getVaultOptions", async ({ client, userId }) => {
    const { data, error } = await client.from("user_settings").select("vault_options").eq("user_id", userId).maybeSingle();
    if (error) return { options: vaultOptionsOf(null), available: false };
    return { options: vaultOptionsOf(data?.vault_options), available: true };
  });
}

/** Merges `patch` into the stored options (keys of a newer client survive) and returns the result. */
export async function saveVaultOptions(patch: unknown): Promise<ActionResult<VaultOptions>> {
  return runAction("saveVaultOptions", async ({ client, userId }) => {
    const r = Patch.safeParse(patch);
    if (!r.success) throw new Error(t("Invalid value"));
    if (r.data.filing_template !== undefined) {
      const v = validateFilingTemplate(r.data.filing_template);
      if (!v.ok) throw new Error(v.error);
    }
    const { data, error } = await client.from("user_settings").select("vault_options").eq("user_id", userId).maybeSingle();
    if (error) throw new Error(t("The database is not updated yet (vault_options is missing)."));
    const stored = data?.vault_options && typeof data.vault_options === "object" && !Array.isArray(data.vault_options) ? (data.vault_options as Record<string, unknown>) : {};
    const storedCache = stored.display_cache && typeof stored.display_cache === "object" ? (stored.display_cache as Record<string, unknown>) : {};
    const next = {
      ...stored,
      ...(r.data.filing_template !== undefined ? { filing_template: r.data.filing_template } : {}),
      ...(r.data.display_cache ? { display_cache: { ...storedCache, ...r.data.display_cache } } : {}),
    };
    const { error: saveError } = await client.from("user_settings").update({ vault_options: next }).eq("user_id", userId);
    if (saveError) throw new Error(saveError.message);
    return vaultOptionsOf(next);
  });
}
