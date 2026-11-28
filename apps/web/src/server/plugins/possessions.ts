import { slugify } from "@kortex/ai-core";
import { assetFromReceipt, insertOrMerge, POSSESSION_KEY, receiptAssetLine, wantsAsset, type Json } from "@kortex/db";
import { DEFAULT_WARRANTY_MONTHS, WARRANTY_REMIND_DAYS } from "@kortex/plugins";
import { mergeJson } from "../repo";
import type { ItemHook } from "./hooks";

/*
 * Possessions plugin, hook "after a receipt was processed" (plan 2026-11-25, section 5): a purchase
 * capture (photo of a receipt or of the device, metadata.possession.create_asset) becomes an asset in
 * 70_Objects/Assets with purchase date, merchant and warranty, linked both ways with the receipt. The
 * warranty end sets the asset's reminder. Cheap and without a model: the receipt extraction already
 * read the photo. Through dedup.ts, so a second run (or an existing asset of the same name) merges.
 */

const ASSET_FOLDER = "70_Objects/Assets";

export const possessionsReceiptHook: ItemHook = async ({ deps, auth, item, plugin }) => {
  const { client, userId } = auth;
  const { data: receipt, error } = await client
    .from("knowledge_items")
    .select("id,title,metadata,content_md")
    .eq("user_id", userId)
    .eq("id", item.id)
    .maybeSingle();
  if (error || !receipt || !wantsAsset(receipt.metadata)) return;
  const settings = (plugin.settings ?? {}) as { warranty_months?: number; remind_days?: number };
  const draft = assetFromReceipt(
    { id: receipt.id, title: receipt.title, metadata: (receipt.metadata ?? {}) as Record<string, unknown> },
    { warrantyMonths: settings.warranty_months ?? DEFAULT_WARRANTY_MONTHS, remindDays: settings.remind_days ?? WARRANTY_REMIND_DAYS, now: deps.now() },
  );
  const { data: folder } = await client.from("folders").select("id").eq("user_id", userId).eq("folder_path", ASSET_FOLDER).maybeSingle();
  const id = deps.uuid();
  const res = await insertOrMerge(
    client,
    userId,
    {
      id,
      user_id: userId,
      type: "asset",
      title: draft.title,
      slug: slugify(draft.title) || id,
      content_md: draft.content_md,
      folder_path: ASSET_FOLDER,
      folder_id: (folder as { id: string } | null)?.id ?? null,
      is_manual_placement: true,
      tags: [],
      status: "processed",
      source_platform: "web",
      metadata: draft.metadata as Json,
      ...(draft.remind_at ? { remind_at: draft.remind_at } : {}),
    },
    { type: "asset", title: draft.title, metadata: draft.metadata, platform: "web" },
  );
  const assetId = res.id;
  // The receipt points to its asset; the purchase flag is done.
  const meta = { ...((receipt.metadata ?? {}) as Record<string, unknown>) };
  delete meta[POSSESSION_KEY];
  const body = receipt.content_md ?? "";
  const { error: saveError } = await client
    .from("knowledge_items")
    .update({
      metadata: mergeJson(meta as Json, { asset_id: assetId }),
      content_md: body.includes(`[[${draft.title}]]`) ? body : body.replace(/\s*$/, "") + "\n" + receiptAssetLine(draft.title),
    })
    .eq("user_id", userId)
    .eq("id", receipt.id);
  if (saveError) deps.log.error(`possessions: link receipt ${receipt.id}`, saveError);
};
