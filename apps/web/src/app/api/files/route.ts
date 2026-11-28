import { getServerDeps } from "@/server/deps";
import { createFilesHandlers } from "@/server/files/handler";

// POST /api/files — file memory: promote a touched file to an entry, or request its evaluation.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createFilesHandlers(getServerDeps);
export const POST = handlers.POST;
export const OPTIONS = handlers.OPTIONS;
