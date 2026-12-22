import { OpenAPIHonoWithAuth } from "@/lib/hono";

import mountCheck from "./check/post.js";
import { requireMailboxOperator } from "./context.js";
import mountInboxes from "./inboxes/get.js";
import mountConnect from "./post.js";

const app = new OpenAPIHonoWithAuth();

app.use("*", requireMailboxOperator);
mountInboxes(app);
mountCheck(app);
mountConnect(app);

export default app;
