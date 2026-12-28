import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  cmoSiteBuilderSchema,
  cmoSiteBuilderUpdateSchema,
} from "@/schemas/cmo-seo-builder.schema";
import { setCmoSiteBuilder } from "@/services/cmo-seo-builder.service";

const route = createRoute({
  method: "put",
  path: "/projects/{projectId}/seo/builder",
  operationId: "setCmoSiteBuilderForProject",
  tags: ["CMO"],
  description:
    "Saves who puts approved SEO changes on the site. A null email means the owner does it. A new email replaces the link to the changes, so the old one stops opening.",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: cmoSiteBuilderUpdateSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoSiteBuilderSchema, "Site builder saved"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const saved = await setCmoSiteBuilder(
      { userId, projectId },
      c.req.valid("json"),
    ).catch(rethrow);
    return ok(c, cmoSiteBuilderSchema.parse(saved));
  });
}
