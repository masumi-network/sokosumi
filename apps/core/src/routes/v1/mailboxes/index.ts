import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountMemberDelete from "./[id]/members/[userId]/delete.js";
import mountMemberPut from "./[id]/members/[userId]/put.js";
import mountMembersGet from "./[id]/members/get.js";
import mountPatch from "./[id]/patch.js";
import mountThreadGet from "./[id]/threads/[threadId]/get.js";
import mountThreadsGet from "./[id]/threads/get.js";
import mountAvailability from "./availability/get.js";
import mountGet from "./get.js";

const app = new OpenAPIHonoWithAuth({ includeWorkspaceContext: true });

mountAvailability(app);
mountGet(app);
mountThreadsGet(app);
mountThreadGet(app);
mountPatch(app);
mountMembersGet(app);
mountMemberPut(app);
mountMemberDelete(app);

export default app;
