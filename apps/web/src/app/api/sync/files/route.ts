import { getServerDeps } from "@/server/deps";
import { createSyncFilesHandlers } from "@/server/files/handler";

// POST /api/sync/files — md-sync (token mode, scope sync): embeddings and tier-3 evaluation of the file memory.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createSyncFilesHandlers(getServerDeps);
export const POST = handlers.POST;
export const OPTIONS = handlers.OPTIONS;
