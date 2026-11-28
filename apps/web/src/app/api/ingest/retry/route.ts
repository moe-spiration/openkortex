import { getServerDeps } from "@/server/deps";
import { createRetryHandlers } from "@/server/ingest/handler";

// POST /api/ingest/retry { item_id } — "Retry processing" for an entry that failed or hangs. See src/server/ingest/retry.ts.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createRetryHandlers(getServerDeps);
export const POST = handlers.POST;
export const OPTIONS = handlers.OPTIONS;
