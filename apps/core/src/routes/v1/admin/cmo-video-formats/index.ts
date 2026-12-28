import { createNestedOpenAPIHono } from "@/lib/hono";

import mountDeleteAdminCmoVideoFormat from "./[id]/delete.js";
import mountUpdateAdminCmoVideoFormat from "./[id]/patch.js";
import mountRetryAdminCmoVideoFormat from "./[id]/retry/post.js";
import mountListAdminCmoVideoFormats from "./get.js";
import mountCreateAdminCmoVideoFormat from "./post.js";

const app = createNestedOpenAPIHono();

mountListAdminCmoVideoFormats(app);
mountCreateAdminCmoVideoFormat(app);
mountUpdateAdminCmoVideoFormat(app);
mountRetryAdminCmoVideoFormat(app);
mountDeleteAdminCmoVideoFormat(app);

export default app;
