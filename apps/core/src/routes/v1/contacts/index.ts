import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountActivity from "./[id]/activity.js";
import mountArchive from "./[id]/archive.js";
import mountChannels from "./[id]/channels.js";
import mountDocuments from "./[id]/documents.js";
import mountEnrich from "./[id]/enrich.js";
import mountGetContact from "./[id]/get.js";
import mountImportance from "./[id]/importance.js";
import mountInteractions from "./[id]/interactions.js";
import mountPatch from "./[id]/patch.js";
import mountUser from "./[id]/user.js";
import mountBreakdown from "./breakdown.js";
import mountCompanies from "./companies.js";
import mountCompanyLists from "./company-lists.js";
import mountExport from "./export.js";
import mountGet from "./get.js";
import mountImport from "./import.js";
import mountLinkedInConnections from "./linkedin-connections.js";
import mountMap from "./map.js";
import mountMerge from "./merge.js";
import mountOrganizations from "./organizations.js";
import mountPost from "./post.js";
import mountStage from "./stage.js";

const app = new OpenAPIHonoWithAuth({
  includeWorkspaceContext: true,
  requireOrganizationProductSeat: true,
  mainnetOnly: [{ path: "/:id/enrich", methods: ["POST"] }],
});

// Static paths before `/{id}`.
mountGet(app);
mountPost(app);
mountExport(app);
mountMap(app);
mountMerge(app);
mountStage(app);
mountImport(app);
mountLinkedInConnections(app);
mountOrganizations(app);
mountCompanies(app);
mountCompanyLists(app);
mountBreakdown(app);
mountGetContact(app);
mountPatch(app);
mountArchive(app);
mountChannels(app);
mountInteractions(app);
mountImportance(app);
mountUser(app);
mountEnrich(app);
mountActivity(app);
mountDocuments(app);

export default app;
