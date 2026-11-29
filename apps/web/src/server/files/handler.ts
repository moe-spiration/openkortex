import { t } from "@/i18n";
import { embedSourceFileChunks, evaluateSourceFile, saveFileEvaluation } from "@kortex/ai-core";
import { isMissingFileMemory } from "@kortex/db";
import { budgetShare } from "@kortex/plugins";
import { z } from "zod";
import { ApiError, badRequest, forbidden, json, notFound } from "../api-error";
import type { AuthContext } from "../auth";
import type { ServerDeps } from "../deps";
import { enforceLimits } from "../limits";
import { pluginBudgetExceeded, withUsageContext } from "../limits/usage";
import { pluginsFor } from "../plugins/state";
import { preflight, readJson, route, type DepsProvider } from "../route";
import { FILE_MEMORY_PLUGIN, promoteSourceFile, requestFileEvaluation } from "./service";

/*
 * POST /api/files — a file of the file memory was touched in the app (web palette, citation,
 * Android search): `promote` makes it an entry and returns its id (the caller opens it), `evaluate`
 * asks md-sync for tier 3 (OCR, kind, description) on its next pass.
 *
 * POST /api/sync/files — md-sync in token mode (scope `sync`) hands over the AI part, metered as
 * the plugin's spend: `embed` vectors for the chunks it stored, `evaluate` one file (text it read,
 * or an image for OCR). A used-up daily budget or plugin share answers 402; md-sync waits.
 */

const uuid = z.string().uuid();

export const FilesBodySchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("promote"), file_id: uuid, reason: z.enum(["opened", "pinned", "referenced"]).default("opened") }),
  z.object({ op: z.literal("evaluate"), file_id: uuid }),
]);

export const SyncFilesBodySchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("embed"), file_ids: z.array(uuid).min(1).max(200) }),
  z.object({
    op: z.literal("evaluate"),
    file_id: uuid,
    text: z.string().max(60_000).nullable().optional(),
    image: z
      .object({ base64: z.string().max(12_000_000), mime_type: z.string().regex(/^image\/[a-z0-9.+-]+$/) })
      .nullable()
      .optional(),
  }),
]);

async function requirePlugin(ctx: AuthContext, deps: ServerDeps) {
  const plugins = await pluginsFor(ctx, deps.now());
  const r = plugins.get(FILE_MEMORY_PLUGIN);
  if (!r?.enabled) throw forbidden(t("The file memory is off (plugins File memory and Local folders)"));
  return r;
}

export function createFilesHandlers(getDeps: DepsProvider) {
  return {
    POST: route(getDeps, async ({ request, auth, deps }) => {
      const body = FilesBodySchema.safeParse(await readJson(request));
      if (!body.success) throw badRequest(t("Invalid request"), body.error.issues);
      await requirePlugin(auth, deps);
      if (body.data.op === "promote") {
        const out = await promoteSourceFile(deps, auth, body.data.file_id, body.data.reason);
        return json({ ok: true, ...out });
      }
      // Tier 3 costs AI money: only a signed-in user asks for it (no API token), within the limits.
      if (auth.mode === "api_token") throw forbidden(t("Only with a Kortex sign-in"));
      await enforceLimits({ auth, deps }, "ingest");
      const ok = await requestFileEvaluation(auth, body.data.file_id, deps.now());
      if (!ok) throw notFound(t("File not found"));
      return json({ ok: true, requested: true });
    }),
    OPTIONS: preflight(getDeps),
  };
}

export function createSyncFilesHandlers(getDeps: DepsProvider) {
  return {
    POST: route(getDeps, async ({ request, auth, deps }) => {
      const body = SyncFilesBodySchema.safeParse(await readJson(request));
      if (!body.success) throw badRequest(t("Invalid request"), body.error.issues);
      const plugin = await requirePlugin(auth, deps);
      await enforceLimits({ auth, deps }, "ingest");
      if (await pluginBudgetExceeded(deps, auth.userId, FILE_MEMORY_PLUGIN, budgetShare(plugin)))
        throw new ApiError("budget_exceeded", t("The file memory has used its share of today's AI budget"));
      const models = (await deps.resolveModels(auth)).models;
      return withUsageContext({ userId: auth.userId, plugin: FILE_MEMORY_PLUGIN }, async () => {
        if (body.data.op === "embed") {
          const embedded = await embedSourceFileChunks(auth.client, auth.userId, models, body.data.file_ids, { maxChunks: 256 });
          return json({ ok: true, embedded, budget: false });
        }
        const { file_id, text, image } = body.data;
        const { data: file, error } = await auth.client
          .from("source_files")
          .select("id,name,sensitive")
          .eq("user_id", auth.userId)
          .eq("id", file_id)
          .maybeSingle();
        if (error && !isMissingFileMemory(error)) throw new Error(error.message);
        if (!file) throw notFound(t("File not found"));
        const f = file as { id: string; name: string; sensitive: boolean };
        // Sensitive folders: only name and date ever reach Kortex.
        if (f.sensitive) throw forbidden(t("This file lies in a sensitive folder"));
        const ev = await evaluateSourceFile(models, {
          name: f.name,
          text: text ?? null,
          image: image ? { bytes: new Uint8Array(Buffer.from(image.base64, "base64")), mimeType: image.mime_type } : null,
        });
        await saveFileEvaluation(auth.client, auth.userId, f.id, f.name, ev, deps.now());
        if (ev.ocr_text) await embedSourceFileChunks(auth.client, auth.userId, models, [f.id]).catch(() => 0);
        return json({ ok: true, kind: ev.kind, description: ev.description });
      });
    }),
    OPTIONS: preflight(getDeps),
  };
}
