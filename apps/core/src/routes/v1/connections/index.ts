import { OpenAPIHonoWithAuth } from "@/lib/hono";

import mountGetConnections from "./get.js";

const app = new OpenAPIHonoWithAuth({ includeWorkspaceContext: true });

mountGetConnections(app);

export default app;
