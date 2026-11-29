import { NextResponse } from "next/server";
import { getSession, isAllowed } from "@/lib/supabase/server";
import { connectionIo } from "@/server/connections/io";
import { connectionPlugin, connectionPluginFor, finishConnection, type ConnectionPlugin } from "@/server/connections/service";

// A remote-MCP connector sends the user back here after the sign-in (?code=&state=). Griply has its own
// route next to this one (a static segment wins). The connector must exist in this build or be an
// enabled declarative connector of the signed-in user; the session says who it is and the state must
// match the one saved at the start. Then back to the settings.
export const dynamic = "force-dynamic";

export async function GET(request: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const session = await getSession().catch(() => null);
  let plugin: ConnectionPlugin | null = connectionPlugin(provider);
  if (!plugin && session) plugin = await connectionPluginFor(session.client, session.user.id, provider).catch(() => null);
  if (!plugin) return new NextResponse(null, { status: 404 });
  const p = plugin;
  const url = new URL(request.url);
  const back = (result: "connected" | "failed") => {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host;
    const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
    return NextResponse.redirect(`${proto}://${host}/settings?section=connectors&connection=${p.connection.provider}&result=${result}`, {
      headers: { "cache-control": "no-store" },
    });
  };
  try {
    if (!session || !(await isAllowed(session))) return back("failed");
    await finishConnection(connectionIo(p.connection.provider), p, session.user.id, url.searchParams.get("code") ?? "", url.searchParams.get("state") ?? "");
    return back("connected");
  } catch (err) {
    console.error(`[kortex] ${p.connection.provider} callback failed:`, err instanceof Error ? err.message : String(err));
    return back("failed");
  }
}
