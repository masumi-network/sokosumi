import { OpenAPIHonoWithAuth } from "@/lib/hono";

import mountGetWorkspaceAdDataConsent from "./[id]/ad-data-consent/get.js";
import mountPutWorkspaceAdDataConsent from "./[id]/ad-data-consent/put.js";
import mountPostCalendarIdentityLabels from "./[id]/calendar/identity-labels/post.js";
import mountWorkspaceCoworkerGrantRoutes from "./[id]/coworker-grants/routes.js";
import mountGetWorkspaceById from "./[id]/get.js";
import mountExportWorkspaceSocialAccountStatistics from "./[id]/social-connections/statistics/export/get.js";
import mountListWorkspaceSocialAccountStatistics from "./[id]/social-connections/statistics/get.js";
import mountWorkspaceThirdPartyCoworkerPolicyRoutes from "./[id]/third-party-coworker-policy/routes.js";
import mountHideCalendarConnectionEvent from "./calendar/connections/[id]/hide/post.js";
import mountPatchCalendarConnection from "./calendar/connections/[id]/patch.js";
import mountRefreshCalendarConnection from "./calendar/connections/[id]/refresh/post.js";
import mountGetCalendarConnections from "./calendar/connections/get.js";
import mountDeleteCalendarEvent from "./calendar/events/[id]/delete.js";
import mountPatchCalendarEvent from "./calendar/events/[id]/patch.js";
import mountSearchCalendarEvents from "./calendar/events/get.js";
import mountPostCalendarEvent from "./calendar/events/post.js";
import mountGetActiveWorkspaceCalendar from "./calendar/get.js";
import mountGetWorkspaceCalendarSources from "./calendar/sources/get.js";
import mountPostWorkspaceDesignMdAdHoc from "./design-md/adhoc/post.js";
import mountGetWorkspaceDesignMd from "./design-md/get.js";
import mountListWorkspaceSocialPosts from "./social-posts/get.js";

const app = new OpenAPIHonoWithAuth({
  includeWorkspaceContext: true,
  coworkerRouteGroup: "workspaces",
});

mountGetWorkspaceAdDataConsent(app);
mountPutWorkspaceAdDataConsent(app);
mountWorkspaceCoworkerGrantRoutes(app);
mountWorkspaceThirdPartyCoworkerPolicyRoutes(app);
mountPostWorkspaceDesignMdAdHoc(app);
mountGetWorkspaceDesignMd(app);
mountGetActiveWorkspaceCalendar(app);
mountGetWorkspaceCalendarSources(app);
mountGetCalendarConnections(app);
mountPatchCalendarConnection(app);
mountHideCalendarConnectionEvent(app);
mountRefreshCalendarConnection(app);
mountSearchCalendarEvents(app);
mountPostCalendarEvent(app);
mountPatchCalendarEvent(app);
mountDeleteCalendarEvent(app);
mountListWorkspaceSocialPosts(app);
mountPostCalendarIdentityLabels(app);
mountGetWorkspaceById(app);
mountListWorkspaceSocialAccountStatistics(app);
mountExportWorkspaceSocialAccountStatistics(app);

export default app;
