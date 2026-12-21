import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountThreadGet from "./[id]/threads/[threadId]/get.js";
import mountThreadsGet from "./[id]/threads/get.js";
import mountAvailability from "./availability/get.js";
import mountGet from "./get.js";

const app = new OpenAPIHonoWithAuth({ includeWorkspaceContext: true });

mountAvailability(app);
mountGet(app);
mountThreadsGet(app);
mountThreadGet(app);

export default app;
