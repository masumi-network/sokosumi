import { OpenAPIHonoWithAuth } from "@/lib/hono";

import mountCheck from "./check/post.js";
import mountInboxes from "./inboxes/get.js";
import mountConnect from "./post.js";

const app = new OpenAPIHonoWithAuth();

mountInboxes(app);
mountCheck(app);
mountConnect(app);

export default app;
