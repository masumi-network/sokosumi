import { OpenAPIHonoWithAuth } from "@/lib/hono";

import mountClose from "./[id]/close/post.js";
import mountDisconnect from "./[id]/disconnect/post.js";
import mountCheck from "./check/post.js";
import { requireMailboxOperator } from "./context.js";
import mountCreate from "./create/post.js";
import mountList from "./get.js";
import mountInboxes from "./inboxes/get.js";
import mountConnect from "./post.js";

const app = new OpenAPIHonoWithAuth();

app.use("*", requireMailboxOperator);
mountInboxes(app);
mountCheck(app);
mountConnect(app);
mountCreate(app);
mountList(app);
mountDisconnect(app);
mountClose(app);

export default app;
