import { createRoute } from "@hono/zod-openapi";

import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { requireSeoRouteActor } from "@/helpers/project-seo-access";
import { ok } from "@/helpers/response";
import {
  OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireFirstPartyUserAuthContext } from "@/middleware/auth";
import { seoProjectParamsSchema } from "@/schemas/project-seo.schema";
import {
  readSeoWebAnalyticsSchema,
  savedSeoWebAnalyticsSchema,
  seoWebAnalyticsParamsSchema,
  seoWebAnalyticsReportSchema,
  seoWebAnalyticsSitesSchema,
} from "@/schemas/seo-web-analytics.schema";
import {
  getSavedSeoWebAnalytics,
  listSeoWebAnalyticsSites,
  readSeoWebAnalytics,
} from "@/services/seo-web-analytics.service";

const errors = {
  401: jsonErrorResponse("Unauthorized"),
  403: jsonErrorResponse("Forbidden"),
  404: jsonErrorResponse("Website or analytics site unavailable"),
  409: jsonErrorResponse("Not connected, or the connection changed"),
  422: jsonErrorResponse("The saved key cannot read this data"),
  429: jsonErrorResponse("The analytics provider is rate limited"),
  503: jsonErrorResponse("Web analytics could not be read"),
};

/** Plausible, Vercel and Cloudflare web analytics of the signed-in person. */
export function createSeoWebAnalyticsRouter(ownerKind: "project" | "audit") {
  const app = new OpenAPIHonoWithAuth({ includeWorkspaceContext: true });
  const owner = ownerKind === "audit" ? "Audit" : "Project";
  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "get",
        path: "/",
        operationId: `get${owner}WebAnalytics`,
        tags: ["SEO"],
        request: { params: seoProjectParamsSchema },
        responses: {
          200: jsonSuccessResponse(
            savedSeoWebAnalyticsSchema,
            "This person's last report from each connected source",
          ),
          ...errors,
        },
      }),
    ),
    async (c) => {
      requireFirstPartyUserAuthContext(c.var.authContext);
      const actor = requireSeoRouteActor(c.var, {
        kind: ownerKind,
        id: c.req.valid("param").id,
      });
      c.header("Cache-Control", "private, no-store");
      return ok(c, await getSavedSeoWebAnalytics(actor));
    },
  );
  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "get",
        path: "/{provider}/sites",
        operationId: `list${owner}WebAnalyticsSites`,
        tags: ["SEO"],
        request: { params: seoWebAnalyticsParamsSchema },
        responses: {
          200: jsonSuccessResponse(
            seoWebAnalyticsSitesSchema,
            "Sites the saved key can read",
          ),
          ...errors,
        },
      }),
    ),
    async (c) => {
      requireFirstPartyUserAuthContext(c.var.authContext);
      const { id, provider } = c.req.valid("param");
      const actor = requireSeoRouteActor(c.var, { kind: ownerKind, id });
      c.header("Cache-Control", "private, no-store");
      return ok(c, await listSeoWebAnalyticsSites(actor, provider));
    },
  );
  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        method: "post",
        path: "/{provider}",
        operationId: `read${owner}WebAnalytics`,
        tags: ["SEO"],
        description:
          "Read one site, save the choice and its report for this person. New full audits of this website may read the chosen site for their pages.",
        request: {
          params: seoWebAnalyticsParamsSchema,
          body: {
            required: true,
            content: {
              "application/json": { schema: readSeoWebAnalyticsSchema },
            },
          },
        },
        responses: {
          200: jsonSuccessResponse(
            seoWebAnalyticsReportSchema,
            "The chosen site's traffic",
          ),
          ...errors,
        },
      }),
    ),
    async (c) => {
      requireFirstPartyUserAuthContext(c.var.authContext);
      const { id, provider } = c.req.valid("param");
      const actor = requireSeoRouteActor(c.var, { kind: ownerKind, id });
      c.header("Cache-Control", "private, no-store");
      return ok(
        c,
        await readSeoWebAnalytics(actor, provider, c.req.valid("json")),
      );
    },
  );
  return app;
}
