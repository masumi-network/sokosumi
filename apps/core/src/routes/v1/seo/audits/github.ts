import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { requireSeoRouteActor } from "@/helpers/project-seo-access";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireInteractiveUserAuthContext } from "@/middleware/auth";
import { seoProjectParamsSchema } from "@/schemas/project-seo.schema";
import {
  seoGithubChange,
  seoGithubSettings,
} from "@/schemas/seo-github.schema";
import { changeSeoGithub, getSeoGithub } from "@/services/seo-github.service";

const common = {
  path: "/{id}/github",
  tags: ["SEO"],
  responses: {
    200: jsonSuccessResponse(seoGithubSettings, "GitHub access for this audit"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not found"),
    409: jsonErrorResponse("GitHub access changed"),
    422: jsonErrorResponse("Invalid repository"),
  },
};
export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        ...common,
        method: "get",
        operationId: "getSeoAuditGithub",
        request: { params: seoProjectParamsSchema },
      }),
    ),
    async (c) => {
      requireInteractiveUserAuthContext(c.var.authContext);
      c.header("Cache-Control", "private, no-store");
      return ok(
        c,
        await getSeoGithub(
          requireSeoRouteActor(c.var, {
            kind: "audit",
            id: c.req.valid("param").id,
          }),
        ),
      );
    },
  );
  app.openapi(
    withOrganizationSlugHeaderParameter(
      createRoute({
        ...common,
        method: "post",
        operationId: "changeSeoAuditGithub",
        request: {
          params: seoProjectParamsSchema,
          body: {
            required: true,
            content: { "application/json": { schema: seoGithubChange } },
          },
        },
      }),
    ),
    async (c) => {
      requireInteractiveUserAuthContext(c.var.authContext);
      c.header("Cache-Control", "private, no-store");
      const actor = requireSeoRouteActor(c.var, {
        kind: "audit",
        id: c.req.valid("param").id,
      });
      await changeSeoGithub(actor, c.req.valid("json"));
      return ok(c, await getSeoGithub(actor));
    },
  );
}
