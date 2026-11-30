import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountDocumentDelete from "./documents/[id]/delete.js";
import mountDocumentPatch from "./documents/[id]/patch.js";
import mountDocumentsPost from "./documents/post.js";
import mountGet from "./get.js";
import mountLeaveDelete from "./leave/[id]/delete.js";
import mountLeaveExport from "./leave/export.js";
import mountLeavePost from "./leave/post.js";
import mountPersonDelete from "./people/[id]/delete.js";
import mountPersonGet from "./people/[id]/get.js";
import mountPersonPatch from "./people/[id]/patch.js";
import mountPeoplePost from "./people/post.js";
import mountProfilePut from "./profile/put.js";
import mountRoundDelete from "./rounds/[id]/delete.js";
import mountRoundPatch from "./rounds/[id]/patch.js";
import mountRoundsPost from "./rounds/post.js";

const app = new OpenAPIHonoWithAuth({
  includeWorkspaceContext: true,
  requireOrganizationProductSeat: true,
});

mountGet(app);
mountProfilePut(app);
mountPeoplePost(app);
mountPersonGet(app);
mountPersonPatch(app);
mountPersonDelete(app);
mountLeaveExport(app);
mountLeavePost(app);
mountLeaveDelete(app);
mountRoundsPost(app);
mountRoundPatch(app);
mountRoundDelete(app);
mountDocumentsPost(app);
mountDocumentPatch(app);
mountDocumentDelete(app);

export default app;
