import { createNestedOpenAPIHono } from "@/lib/hono";

import mountDeleteAdminCmoWaitlistEntry from "./[id]/delete.js";
import mountUpdateAdminCmoWaitlistEntry from "./[id]/patch.js";
import mountListAdminCmoWaitlist from "./get.js";
import mountCreateAdminCmoWaitlistEntry from "./post.js";

const app = createNestedOpenAPIHono();

mountListAdminCmoWaitlist(app);
mountCreateAdminCmoWaitlistEntry(app);
mountUpdateAdminCmoWaitlistEntry(app);
mountDeleteAdminCmoWaitlistEntry(app);

export default app;
