import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";
import {
  cmoNewsletterStateSchema,
  putCmoNewsletterSendingDomainRequestSchema,
} from "@/schemas/cmo-newsletter.schema";
import { setCmoNewsletterSendingDomain } from "@/services/cmo-newsletter.service";

const route = createRoute({
  method: "put",
  path: "/projects/{projectId}/newsletter/sending-domain",
  operationId: "putCmoNewsletterSendingDomainForProject",
  tags: ["CMO"],
  description:
    "Set or replace this CMO Project's custom newsletter sending address (returns DNS records to add before verifying).",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: putCmoNewsletterSendingDomainRequestSchema,
        },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(cmoNewsletterStateSchema, "Sending domain saved"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
    409: jsonErrorResponse("Conflict"),
    422: jsonErrorResponse("Unprocessable Entity"),
    502: jsonErrorResponse("Bad Gateway"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const { fromAddress } = c.req.valid("json");
    return ok(
      c,
      cmoNewsletterStateSchema.parse(
        await setCmoNewsletterSendingDomain(
          { userId, projectId },
          fromAddress,
        ).catch(rethrow),
      ),
    );
  });
}
