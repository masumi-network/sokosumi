import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import { cmoNewsletterStateSchema } from "@/schemas/cmo-newsletter.schema";
import { verifyCmoNewsletterSendingDomain } from "@/services/cmo-newsletter.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/newsletter/sending-domain/verify",
  operationId: "verifyCmoNewsletterSendingDomainForProject",
  tags: ["CMO"],
  description:
    "Ask Resend to verify this CMO Project's custom newsletter sending domain DNS records.",
  request: { params: cmoProjectParamsSchema },
  responses: {
    200: jsonSuccessResponse(
      cmoNewsletterStateSchema,
      "Sending domain checked",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("No sending domain configured"),
    409: jsonErrorResponse("Conflict"),
    502: jsonErrorResponse("Bad Gateway"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    return ok(
      c,
      cmoNewsletterStateSchema.parse(
        await verifyCmoNewsletterSendingDomain({ userId, projectId }).catch(
          rethrow,
        ),
      ),
    );
  });
}
