import { t } from "@/i18n";
import { forbidden } from "@/server/api-error";
import { getServerDeps } from "@/server/deps";
import { buildVaultExport } from "@/server/originals/export";
import { route } from "@/server/route";

// POST /api/export/vault — "Als Ordner exportieren": a zip of the folder (.md files + originals), signed-in user
// only. POST (a form submit from the settings), never a link a page could load on its own. The zip is streamed.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export const POST = route(getServerDeps, async ({ auth, deps }) => {
  if (auth.mode === "api_token") throw forbidden(t("Only with a Kortex sign-in"));
  const now = deps.now();
  const out = await buildVaultExport({ client: auth.client, userId: auth.userId }, now);
  out.done.catch((e: unknown) => deps.log.error("vault export stopped", e));
  const name = `Kortex-${now.toISOString().slice(0, 10)}.zip`;
  return new Response(out.stream, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
      "x-kortex-export-entries": String(out.entries),
    },
  });
});
