import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import { cmoSiteBuilderSchema } from "@/schemas/cmo-seo-builder.schema";
import { sendCmoSeoChangesToBuilder } from "@/services/cmo-seo-builder.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/seo/builder/send",
  operationId: "sendCmoSeoChangesToBuilderForProject",
  tags: ["CMO"],
  description:
    "Emails the saved site builder a short note and the link to the approved SEO changes. Replies go to the member who sent it. At most one email an hour.",
  request: { params: cmoProjectParamsSchema },
  responses: {
    200: jsonSuccessResponse(cmoSiteBuilderSchema, "Sent to the site builder"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
    409: jsonErrorResponse(
      "No builder email, no approved change, or sent in the last hour",
    ),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const sent = await sendCmoSeoChangesToBuilder({ userId, projectId }).catch(
      rethrow,
    );
    return ok(c, cmoSiteBuilderSchema.parse(sent));
  });
}
