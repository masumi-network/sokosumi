import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { requireSeoRouteActor } from "@/helpers/project-seo-access";
import { ok } from "@/helpers/response";
import {
  OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import {
  addSeoPageSchema,
  createSeoActionTaskSchema,
  createSeoMonitorSchema,
  createSeoScopeSchema,
  importSeoAuditSchema,
  projectSeoWorkspaceSchema,
  requestSeoAnalysisSchema,
  saveSeoCompetitorSchema,
  saveSeoKeywordSchema,
  seoProjectParamsSchema,
  seoScopeParamsSchema,
  seoWorkspaceQuerySchema,
  setSeoActionDismissedSchema,
  updateSeoScopeSchema,
} from "@/schemas/project-seo.schema";
import {
  acknowledgeSeoReviewSchema,
  setSeoReviewDismissedSchema,
} from "@/schemas/seo-review-request.schema";
import {
  addProjectSeoPage,
  createProjectSeoScope,
  getProjectSeoWorkspace,
  saveProjectSeoCompetitor,
  saveProjectSeoKeyword,
  updateProjectSeoScope,
} from "@/services/project-seo.service";
import { importProjectSeoAudit } from "@/services/project-seo-import.service";
import { createProjectSeoMonitor } from "@/services/project-seo-monitor.service";
import {
  createProjectSeoActionTask,
  requestProjectSeoAnalysis,
} from "@/services/project-seo-operations.service";
import {
  acknowledgeSeoReview,
  setSeoActionDismissed,
} from "@/services/seo-action-reviews";
import { latestSeoSearchConsoleProperty } from "@/services/seo-connections.service";
import {
  readSeoReviewDismissals,
  setSeoReviewDismissed,
} from "@/services/seo-review-dismissals";
import { createSeoBrandTermsRouter } from "./brand-terms";
import { createSeoBriefRouter } from "./brief";
import { createSeoConsoleExportsRouter } from "./console-exports";
import { createSeoCrawlContinuationsRouter } from "./crawl-continuations";
import { createSeoPageChangesRouter } from "./page-changes";
import { createSeoStatisticsPropertiesRouter } from "./statistics/properties";
import { createSeoStatisticsSyncRouter } from "./statistics/sync";
import { createSeoSiteTrafficRouter } from "./statistics/traffic";

export function createSeoWorkspaceRouter(ownerKind: "project" | "audit") {
  const app = new OpenAPIHonoWithAuth({
    includeWorkspaceContext: true,
    mainnetOnly: true,
  });
  app.route("/console-exports", createSeoConsoleExportsRouter(ownerKind));
  const responses = {
    200: jsonSuccessResponse(
      projectSeoWorkspaceSchema,
      "Project SEO workspace",
    ),
    400: jsonErrorResponse("Invalid SEO request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not found"),
    409: jsonErrorResponse("Concurrent edit or conflicting request"),
    422: jsonErrorResponse("Invalid report or request"),
  };
  const tags = ownerKind === "audit" ? ["SEO"] : ["Projects"];
  const operation = (project: string, audit: string) =>
    ownerKind === "audit" ? audit : project;

  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "get",
        path: "/",
        operationId: operation(
          "getProjectSeoWorkspace",
          "getSeoAuditWorkspace",
        ),
        tags,
        request: {
          params: seoProjectParamsSchema,
          query: seoWorkspaceQuerySchema,
        },
        responses,
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      const workspace = await getProjectSeoWorkspace(
        actor,
        c.req.valid("query"),
        {
          includePrivateReviews: true,
          includeAuditPerformance: true,
          includeTaskPlans: true,
        },
      );
      // A shared statistics snapshot can belong to another member. Only this user's selected property guides setup.
      return ok(c, {
        ...workspace,
        ...(await readSeoReviewDismissals(actor, workspace)),
        searchConsolePropertyId: workspace.scope.pageIds.length
          ? await latestSeoSearchConsoleProperty(actor, workspace.scope.pageIds)
          : null,
      });
    },
  );

  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "post",
        path: "/pages",
        operationId: operation("addProjectSeoPage", "addSeoAuditPage"),
        tags,
        request: {
          params: seoProjectParamsSchema,
          body: {
            content: { "application/json": { schema: addSeoPageSchema } },
            required: true,
          },
        },
        responses,
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      await addProjectSeoPage(actor, c.req.valid("json"));
      return ok(c, await getProjectSeoWorkspace(actor));
    },
  );

  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "post",
        path: "/scopes",
        operationId: operation("createProjectSeoScope", "createSeoAuditScope"),
        tags,
        request: {
          params: seoProjectParamsSchema,
          body: {
            content: { "application/json": { schema: createSeoScopeSchema } },
            required: true,
          },
        },
        responses,
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      await createProjectSeoScope(actor, c.req.valid("json"));
      return ok(c, await getProjectSeoWorkspace(actor));
    },
  );

  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "put",
        path: "/scopes/{scopeId}",
        operationId: operation("updateProjectSeoScope", "updateSeoAuditScope"),
        tags,
        request: {
          params: seoScopeParamsSchema,
          body: {
            content: { "application/json": { schema: updateSeoScopeSchema } },
            required: true,
          },
        },
        responses,
      }),
    ),
    async (c) => {
      const { id, scopeId } = c.req.valid("param");
      const actor = requireSeoRouteActor(c.var, { kind: ownerKind, id });
      await updateProjectSeoScope(actor, scopeId, c.req.valid("json"));
      return ok(c, await getProjectSeoWorkspace(actor));
    },
  );

  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "post",
        path: "/imports",
        operationId: operation("importProjectSeoAudit", "importSeoAuditReport"),
        tags,
        request: {
          params: seoProjectParamsSchema,
          body: {
            content: { "application/json": { schema: importSeoAuditSchema } },
            required: true,
          },
        },
        responses,
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      await importProjectSeoAudit(actor, c.req.valid("json"));
      return ok(c, await getProjectSeoWorkspace(actor));
    },
  );

  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "post",
        path: "/analyses",
        operationId: operation(
          "requestProjectSeoAnalysis",
          "requestSeoAuditAnalysis",
        ),
        tags,
        request: {
          params: seoProjectParamsSchema,
          body: {
            content: {
              "application/json": { schema: requestSeoAnalysisSchema },
            },
            required: true,
          },
        },
        responses,
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      await requestProjectSeoAnalysis(actor, c.req.valid("json"));
      return ok(c, await getProjectSeoWorkspace(actor));
    },
  );

  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "post",
        path: "/keywords",
        operationId: operation("saveProjectSeoKeyword", "saveSeoAuditKeyword"),
        tags,
        request: {
          params: seoProjectParamsSchema,
          body: {
            content: { "application/json": { schema: saveSeoKeywordSchema } },
            required: true,
          },
        },
        responses,
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      await saveProjectSeoKeyword(actor, c.req.valid("json"));
      return ok(c, await getProjectSeoWorkspace(actor));
    },
  );

  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "post",
        path: "/competitors",
        operationId: operation(
          "saveProjectSeoCompetitor",
          "saveSeoAuditCompetitor",
        ),
        tags,
        request: {
          params: seoProjectParamsSchema,
          body: {
            content: {
              "application/json": { schema: saveSeoCompetitorSchema },
            },
            required: true,
          },
        },
        responses,
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      await saveProjectSeoCompetitor(actor, c.req.valid("json"));
      return ok(c, await getProjectSeoWorkspace(actor));
    },
  );

  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "post",
        path: "/actions",
        operationId: operation(
          "createProjectSeoActionTask",
          "createSeoAuditActionTask",
        ),
        tags,
        request: {
          params: seoProjectParamsSchema,
          body: {
            content: {
              "application/json": { schema: createSeoActionTaskSchema },
            },
            required: true,
          },
        },
        responses,
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      await createProjectSeoActionTask(actor, c.req.valid("json"));
      return ok(c, await getProjectSeoWorkspace(actor));
    },
  );

  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "post",
        path: "/monitors",
        operationId: operation(
          "createProjectSeoMonitor",
          "createSeoAuditMonitor",
        ),
        tags,
        request: {
          params: seoProjectParamsSchema,
          body: {
            content: { "application/json": { schema: createSeoMonitorSchema } },
            required: true,
          },
        },
        responses,
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      await createProjectSeoMonitor(c.var, actor, c.req.valid("json"));
      return ok(c, await getProjectSeoWorkspace(actor));
    },
  );

  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "post",
        path: "/actions/reviews",
        operationId: operation(
          "acknowledgeProjectSeoReview",
          "acknowledgeSeoAuditReview",
        ),
        tags,
        request: {
          params: seoProjectParamsSchema,
          body: {
            required: true,
            content: {
              "application/json": { schema: acknowledgeSeoReviewSchema },
            },
          },
        },
        responses: {
          204: { description: "Recommendation review recorded" },
          400: responses[400],
          401: responses[401],
          403: responses[403],
          404: responses[404],
          409: responses[409],
        },
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      await acknowledgeSeoReview(actor, c.req.valid("json"));
      return c.body(null, 204);
    },
  );
  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "put",
        path: "/actions/dismissal",
        operationId: operation(
          "setProjectSeoActionDismissed",
          "setSeoAuditActionDismissed",
        ),
        tags,
        request: {
          params: seoProjectParamsSchema,
          body: {
            required: true,
            content: {
              "application/json": { schema: setSeoActionDismissedSchema },
            },
          },
        },
        responses: {
          204: { description: "Action dismissal updated" },
          400: responses[400],
          401: responses[401],
          403: responses[403],
          404: responses[404],
          409: responses[409],
        },
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      await setSeoActionDismissed(actor, c.req.valid("json"));
      return c.body(null, 204);
    },
  );
  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "put",
        path: "/review-dismissals",
        operationId: operation(
          "setProjectSeoReviewDismissed",
          "setSeoAuditReviewDismissed",
        ),
        tags,
        request: {
          params: seoProjectParamsSchema,
          body: {
            required: true,
            content: {
              "application/json": { schema: setSeoReviewDismissedSchema },
            },
          },
        },
        responses: {
          204: { description: "Review dismissal updated" },
          400: responses[400],
          401: responses[401],
          403: responses[403],
          404: responses[404],
          409: responses[409],
        },
      }),
    ),
    async (c) => {
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      await setSeoReviewDismissed(actor, c.req.valid("json"));
      return c.body(null, 204);
    },
  );
  app.route("/statistics", createSeoStatisticsPropertiesRouter(ownerKind));
  app.route("/statistics", createSeoStatisticsSyncRouter(ownerKind));
  app.route("/statistics", createSeoSiteTrafficRouter(ownerKind));
  app.route("/", createSeoPageChangesRouter(ownerKind));
  app.route("/", createSeoBrandTermsRouter(ownerKind));
  app.route("/", createSeoBriefRouter(ownerKind));
  app.route("/", createSeoCrawlContinuationsRouter(ownerKind));
  return app;
}
export default createSeoWorkspaceRouter("project");
