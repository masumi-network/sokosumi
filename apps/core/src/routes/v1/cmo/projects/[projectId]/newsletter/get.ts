import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import { cmoNewsletterStateSchema } from "@/schemas/cmo-newsletter.schema";
import { getCmoNewsletter } from "@/services/cmo-newsletter.service";

const route = createRoute({
  method: "get",
  path: "/projects/{projectId}/newsletter",
  operationId: "getCmoNewsletterForProject",
  tags: ["CMO"],
  description:
    "Read this CMO Project's newsletter settings, subscribers, sending-domain status, drafted and sent issues, and 30-day open/click summary.",
  request: { params: cmoProjectParamsSchema },
  responses: {
    200: jsonSuccessResponse(cmoNewsletterStateSchema, "CMO newsletter state"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    return ok(
      c,
      cmoNewsletterStateSchema.parse(
        await getCmoNewsletter({ userId, projectId }).catch(rethrow),
      ),
    );
  });
}
