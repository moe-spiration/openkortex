import { getServerDeps } from "@/server/deps";
import { createMobileHandlers } from "@/server/mobile/handler";

// GET /api/mobile/original?id= — the phone opens an entry's original (display cache, or requested from the PC).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createMobileHandlers(getServerDeps).original;
export const GET = handlers.GET;
export const OPTIONS = handlers.OPTIONS;
